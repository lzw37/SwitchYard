using System.Text.Json;
using System.Globalization;
using Dapper;
using SwitchYard.Capacity;

namespace SwitchYard.Service.Services;

// The API owns the durable job record; a browser session is never its lifetime owner.
public sealed class CapacitySolveJobStore
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public IReadOnlyList<StoredCapacitySolveJob> Load()
    {
        var db = Open();
        var jsonType = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? "LONGTEXT" : "TEXT";
        db.ExecuteNonQuery($@"CREATE TABLE IF NOT EXISTS capacitysolvejob (
            JobID VARCHAR(50) NOT NULL PRIMARY KEY,
            RecordJSON {jsonType} NOT NULL)");
        db.ExecuteNonQuery($@"CREATE TABLE IF NOT EXISTS capacitysolvejoblog (
            JobID VARCHAR(50) NOT NULL,
            LogSequence BIGINT NOT NULL,
            LoggedAt VARCHAR(50) NOT NULL,
            Message {jsonType} NOT NULL,
            PRIMARY KEY (JobID, LogSequence))");
        return (db.Query<string>("SELECT RecordJSON FROM capacitysolvejob") ?? new())
            .Select(json => JsonSerializer.Deserialize<StoredCapacitySolveJob>(json, JsonOptions)
                ?? throw new InvalidOperationException("求解任务记录无效。"))
            .ToList();
    }

    public void Save(StoredCapacitySolveJob record, DBConnector? db = null)
    {
        var sql = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName)
            ? "INSERT INTO capacitysolvejob (JobID, RecordJSON) VALUES (@id, @json) ON DUPLICATE KEY UPDATE RecordJSON = @json"
            : "INSERT INTO capacitysolvejob (JobID, RecordJSON) VALUES (@id, @json) ON CONFLICT(JobID) DO UPDATE SET RecordJSON = @json";
        (db ?? Open()).ExecuteNonQuery(sql, new { id = record.Job.JobId, json = JsonSerializer.Serialize(record, JsonOptions) });
    }

    public void StartRun(StoredCapacitySolveJob record)
    {
        var db = Open();
        db.BeginTransaction();
        try
        {
            db.ExecuteNonQuery("DELETE FROM capacitysolvejoblog WHERE JobID=@jobId", new { jobId = record.Job.JobId });
            Save(record, db);
            db.Commit();
        }
        catch { db.Rollback(); throw; }
    }

    public void Delete(string jobId)
    {
        var db = Open();
        db.BeginTransaction();
        try
        {
            db.ExecuteNonQuery("DELETE FROM capacitysolvejoblog WHERE JobID = @jobId", new { jobId });
            db.ExecuteNonQuery("DELETE FROM capacitysolvejob WHERE JobID = @jobId", new { jobId });
            db.Commit();
        }
        catch { db.Rollback(); throw; }
    }

    // The task lock serializes appends. Lost acknowledgements are safe to replay.
    public long AppendLogs(string jobId, IReadOnlyList<CapacitySolveLogEntry> entries)
    {
        var db = Open();
        db.BeginTransaction();
        try
        {
            var last = db.Query<long>("SELECT COALESCE(MAX(LogSequence), 0) FROM capacitysolvejoblog WHERE JobID=@jobId", new { jobId }).Single();
            var pending = entries.Where(entry => entry.Sequence > last).ToList();
            var expected = last;
            foreach (var entry in pending)
                if (entry.Sequence != ++expected) throw new InvalidOperationException("日志序号不连续，请从已确认的位置重传。");
            // 每条语句最多 601 个参数，兼容 SQLite 的旧参数上限及 MySQL。
            foreach (var chunk in pending.Chunk(200))
            {
                var parameters = new DynamicParameters(new { jobId });
                var values = new List<string>();
                for (var index = 0; index < chunk.Length; index++)
                {
                    var entry = chunk[index];
                    values.Add($"(@jobId, @sequence{index}, @timestamp{index}, @text{index})");
                    parameters.Add($"sequence{index}", entry.Sequence);
                    parameters.Add($"timestamp{index}", entry.Timestamp.ToString("O"));
                    parameters.Add($"text{index}", entry.Text);
                }
                db.ExecuteNonQuery("INSERT INTO capacitysolvejoblog (JobID, LogSequence, LoggedAt, Message) VALUES " + string.Join(",", values), parameters);
            }
            db.Commit();
            return expected;
        }
        catch { db.Rollback(); throw; }
    }

    public CapacitySolveLogPage GetLogs(string jobId, long after, int limit)
    {
        after = Math.Max(0, after);
        limit = Math.Clamp(limit, 1, 2000);
        var rows = Open().Query<LogRow>(@"SELECT LogSequence AS Sequence, LoggedAt AS Timestamp, Message AS Text FROM capacitysolvejoblog
            WHERE JobID=@jobId AND LogSequence>@after ORDER BY LogSequence LIMIT @count", new { jobId, after, count = limit + 1 }) ?? new();
        var entries = rows.Take(limit).Select(row => new CapacitySolveLogEntry { Sequence = row.Sequence, Timestamp = DateTimeOffset.Parse(row.Timestamp, CultureInfo.InvariantCulture), Text = row.Text }).ToList();
        return new CapacitySolveLogPage { Entries = entries, NextSequence = entries.LastOrDefault()?.Sequence ?? after, HasMore = rows.Count > limit };
    }

    private sealed class LogRow { public long Sequence { get; set; } public string Timestamp { get; set; } = ""; public string Text { get; set; } = ""; }

    private static DBConnector Open() => DBConnector.GetDBConnector(DBConnector.CapacityDatabaseSectionName);
}

public sealed class StoredCapacitySolveJob
{
    public CapacitySolveJob Job { get; set; } = new();
    public string? ResultPlanKey { get; set; }
    // A project collaborator can run another user's draft or retry an existing job.
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? RunRequestedBy { get; set; }
    // Legacy records and agents already in flight use the public task ID for the first run.
    public long RunNumber { get; set; } = 1;
    [System.Text.Json.Serialization.JsonIgnore]
    public string ExecutionId => RunNumber == 1 ? Job.JobId : FormattableString.Invariant($"{Job.JobId}.{RunNumber}");
    public CapacitySolveJobRequest Request { get; set; } = new();
    public SaturatedPlanJobContext? SaturatedPlanContext { get; set; }

    public StoredCapacitySolveJob WithJob(CapacitySolveJob job) => new()
    {
        Job = job, Request = Request, SaturatedPlanContext = SaturatedPlanContext,
        RunNumber = RunNumber, ResultPlanKey = ResultPlanKey, RunRequestedBy = RunRequestedBy
    };
}
