using System.Text.Json;
using Dapper;
using SwitchYard.Capacity;
using SwitchYard.Service.Utils;

namespace SwitchYard.Service.Services;

/// <summary>Copies a project snapshot in one transaction, including optional relational tables and saved jobs.</summary>
public sealed class CapacityInstanceCopyService(DBConnector db, SnowflakeIdGenerator ids)
{
    public IReadOnlyList<StoredCapacitySolveJob> Copy(string sourceID, CapacityInstance target, string? expectedOwner, Action<DBConnector>? authorize = null)
    {
        db.BeginTransaction();
        try
        {
            var suffix = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? " FOR UPDATE" : "";
            var source = db.Query<CapacityInstance>($"SELECT * FROM capacityinstance WHERE ID=@sourceID{suffix}", new { sourceID })?.SingleOrDefault()
                ?? throw new InvalidOperationException("Source project no longer exists.");
            if (source.Owner != expectedOwner) throw new InvalidOperationException("Source project ownership changed. Reload before copying.");
            authorize?.Invoke(db);
            if (target.ID == sourceID || (db.Query<long>("SELECT COUNT(*) FROM capacityinstance WHERE ID=@ID", target)?.Single() ?? 0) != 0)
                throw new InvalidOperationException("Target project ID already exists.");

            // Acquire the SQLite writer lock before reading children. MySQL source rows are locked below.
            Require(db.ExecuteNonQuery("INSERT INTO capacityinstance(ID,Name,Owner,CreatedDate,IsActive) VALUES(@ID,@Name,@Owner,@CreatedDate,@IsActive)", target), 1);
            var tables = ReadTables();
            var snapshots = new List<TableSnapshot>();
            foreach (var table in tables.Where(name => !name.Equals("capacityinstance", StringComparison.OrdinalIgnoreCase)
                && !name.Equals(CapacityProjectAccess.TableName, StringComparison.OrdinalIgnoreCase)))
            {
                var columns = Columns(table);
                if (!columns.Contains("InstanceID", StringComparer.OrdinalIgnoreCase)) continue;
                var rows = ReadRows($"SELECT * FROM {Q(table)} WHERE InstanceID=@sourceID{suffix}", new { sourceID });
                snapshots.Add(new(table, columns, rows));
            }
            var mapper = new CapacityCopyIdentityMap(sourceID, target.ID!, ids.NextIdString);
            // Reserve source identifiers before allocating any replacement, including numeric legacy IDs.
            mapper.Reserve(snapshots.SelectMany(s => s.Rows).SelectMany(r => r.Values).OfType<string>());
            foreach (var snapshot in snapshots) foreach (var row in snapshot.Rows) mapper.Register(snapshot.Name, row);
            var jobs = ReadJobs(sourceID, tables, suffix);
            foreach (var job in jobs) mapper.Reserve([job.Job.JobId]);
            var copiedJobs = jobs.Select(job => mapper.CopyJob(job, target.Owner!)).ToList();

            // FK ordering is read from the actual SQLite/MySQL schema, including older traction tables.
            var ordered = DependencyOrder(snapshots);
            foreach (var snapshot in ordered)
            {
                var copied = snapshot.Rows.Select(row => mapper.CopyRow(snapshot.Name, row)).ToList();
                InsertRows(snapshot.Name, snapshot.Columns, copied);
                var count = db.Query<long>($"SELECT COUNT(*) FROM {Q(snapshot.Name)} WHERE InstanceID=@ID", target)!.Single();
                if (count != snapshot.Rows.Count) throw new InvalidOperationException($"Incomplete project copy in {snapshot.Name}.");
            }
            for (var index = 0; index < jobs.Count; index++)
            {
                var copy = copiedJobs[index];
                Require(db.ExecuteNonQuery("INSERT INTO capacitysolvejob(JobID,RecordJSON) VALUES(@id,@json)",
                    new { id = copy.Job.JobId, json = JsonSerializer.Serialize(copy, TrainProcessSnapshotStore.JsonOptions) }), 1);
                if (!tables.Contains("capacitysolvejoblog")) continue;
                var logs = ReadRows($"SELECT * FROM capacitysolvejoblog WHERE JobID=@JobId{suffix}", jobs[index].Job);
                foreach (var log in logs) log["JobID"] = copy.Job.JobId;
                InsertRows("capacitysolvejoblog", Columns("capacitysolvejoblog"), logs);
            }
            db.Commit();
            return copiedJobs;
        }
        catch { db.Rollback(); throw; }
    }

    internal List<StoredCapacitySolveJob> ReadJobs(string sourceID, HashSet<string> tables, string suffix)
    {
        if (!tables.Contains("capacitysolvejob")) return [];
        // Old job rows have no relational InstanceID: determine ownership from the saved envelope.
        var result = new List<StoredCapacitySolveJob>();
        foreach (var json in db.Query<string>($"SELECT RecordJSON FROM capacitysolvejob{suffix}") ?? [])
        {
            var record = JsonSerializer.Deserialize<StoredCapacitySolveJob>(json, TrainProcessSnapshotStore.JsonOptions)
                ?? throw new InvalidDataException("Invalid stored solve job.");
            var instance = new[] { record.Job.InstanceId, record.SaturatedPlanContext?.InstanceId, record.Request.InstanceId }.FirstOrDefault(id => !string.IsNullOrWhiteSpace(id));
            if (string.IsNullOrWhiteSpace(instance) && record.Request.Input.ValueKind == JsonValueKind.Object)
                instance = record.Request.Input.EnumerateObject().FirstOrDefault(p => p.Name.Equals("instanceId", StringComparison.OrdinalIgnoreCase)).Value is { ValueKind: JsonValueKind.String } value ? value.GetString() : null;
            if (instance == sourceID) result.Add(record);
        }
        return result;
    }

    internal HashSet<string> ReadTables() => (db.Query<string>(DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName)
        ? "SELECT TABLE_NAME FROM information_schema.tables WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'"
        : "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'") ?? []).ToHashSet(StringComparer.OrdinalIgnoreCase);

    internal string[] Columns(string table) => DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName)
        ? (db.Query<string>("SELECT COLUMN_NAME FROM information_schema.columns WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=@table ORDER BY ORDINAL_POSITION", new { table }) ?? []).ToArray()
        : (db.Query<Column>($"PRAGMA table_info({Q(table)})") ?? []).Select(c => c.Name).ToArray();

    internal List<TableSnapshot> DependencyOrder(List<TableSnapshot> snapshots)
    {
        var pending = snapshots.ToDictionary(s => s.Name, StringComparer.OrdinalIgnoreCase);
        var dependencies = snapshots.ToDictionary(s => s.Name, s => (DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName)
            ? db.Query<string>("SELECT DISTINCT REFERENCED_TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=@table AND REFERENCED_TABLE_NAME IS NOT NULL", new { table = s.Name }) ?? []
            : (db.Query<ForeignKey>($"PRAGMA foreign_key_list({Q(s.Name)})") ?? []).Select(f => f.Table).ToList()).ToHashSet(StringComparer.OrdinalIgnoreCase), StringComparer.OrdinalIgnoreCase);
        var result = new List<TableSnapshot>();
        while (pending.Count > 0)
        {
            var next = pending.Values.FirstOrDefault(s => !dependencies[s.Name].Any(pending.ContainsKey))
                ?? throw new InvalidOperationException("Cannot copy cyclic project table dependencies.");
            result.Add(next); pending.Remove(next.Name);
        }
        return result;
    }

    internal List<Dictionary<string, object?>> ReadRows(string sql, object? parameters) =>
        (db.Query<dynamic>(sql, parameters) ?? []).Select(row => new Dictionary<string, object?>((IDictionary<string, object?>)row, StringComparer.OrdinalIgnoreCase)).ToList();

    internal void InsertRows(string table, string[] columns, List<Dictionary<string, object?>> rows)
    {
        // Stay below SQLite's conservative parameter limit; large speed curves are copied in bounded batches.
        var batchSize = Math.Max(1, Math.Min(100, 900 / columns.Length));
        foreach (var batch in rows.Chunk(batchSize))
        {
            var values = new List<string>();
            var parameters = new DynamicParameters();
            for (var i = 0; i < batch.Length; i++)
            {
                var names = new List<string>();
                for (var j = 0; j < columns.Length; j++)
                {
                    var name = $"p{i}_{j}";
                    names.Add("@" + name); parameters.Add(name, batch[i][columns[j]]);
                }
                values.Add("(" + string.Join(",", names) + ")");
            }
            Require(db.ExecuteNonQuery($"INSERT INTO {Q(table)}({string.Join(",", columns.Select(Q))}) VALUES {string.Join(",", values)}", parameters), batch.Length);
        }
    }

    private static void Require(int actual, int expected) { if (actual != expected) throw new InvalidOperationException("Project copy inserted an unexpected row count."); }
    internal static string Q(string value) => DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? $"`{value.Replace("`", "``")}`" : $"\"{value.Replace("\"", "\"\"")}\"";
    internal sealed record TableSnapshot(string Name, string[] Columns, List<Dictionary<string, object?>> Rows);
    private sealed class Column { public string Name { get; set; } = ""; }
    private sealed class ForeignKey { public string Table { get; set; } = ""; }
}
