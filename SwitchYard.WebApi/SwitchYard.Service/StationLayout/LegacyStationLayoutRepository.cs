using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using SwitchYard.Capacity;
using SwitchYard.Service.Services;
using SwitchYard.StationLayout;

namespace SwitchYard.Service.StationLayout;

/// <summary>
/// SwitchYard-hosted persistence adapter for the legacy capacity database.
/// SQL and transaction handling intentionally remain outside SwitchYard.StationLayout.
/// No schema is created from request paths; DatabaseSchemaInitializer owns that task.
/// </summary>
public sealed class LegacyStationLayoutRepository : IStationLayoutRepository
{
    private const string DefaultSchemeId = "station_layout_scheme";
    private const string DefaultSchemeName = "车站布置图";
    private const string DefaultGridSettings =
        "{\"showGrid\":true,\"spacing\":20,\"originX\":0,\"originY\":0}";

    private static readonly string[] LayoutTables =
    [
        "switchbranchvector",
        "switch",
        "bufferstop",
        "insulationjoint",
        "signal",
        "platform",
        "cell",
        "annotation",
        "curve",
        "link",
        "node"
    ];

    private static readonly string[] SchemeDataTables =
    [
        "node",
        "link",
        "curve",
        "signal",
        "insulationjoint",
        "bufferstop",
        "platform",
        "switch",
        "switchbranchvector",
        "stationroute",
        "stationrouteend",
        "stationroutetime",
        "calculationparameterset",
        "cell",
        "annotation"
    ];

    private readonly IStationLayoutIdGenerator _idGenerator;

    public LegacyStationLayoutRepository(IStationLayoutIdGenerator idGenerator)
    {
        _idGenerator = idGenerator;
    }

    public Task<IReadOnlyList<StationSchemeRecord>> ListSchemesAsync(
        string scopeId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var database = OpenDatabase();
        var schemes = new Dictionary<string, MutableScheme>(StringComparer.OrdinalIgnoreCase);
        foreach (var row in database.Query<SchemeRow>(
                     $"SELECT ID, Name FROM {Q("stationscheme")} WHERE InstanceID = @scopeId",
                     new { scopeId }) ?? [])
        {
            AddScheme(schemes, row.ID, row.Name);
        }

        foreach (var table in SchemeDataTables.Where(table => table != "stationroutetime"))
        {
            foreach (var row in database.Query<SchemeRow>(
                         $"SELECT StationSchemeID AS ID FROM {Q(table)} " +
                         "WHERE InstanceID = @scopeId AND StationSchemeID IS NOT NULL " +
                         "AND TRIM(StationSchemeID) <> '' GROUP BY StationSchemeID",
                         new { scopeId }) ?? [])
            {
                AddScheme(schemes, row.ID, row.ID);
            }
        }

        var revisions = (database.Query<RevisionRow>(
                $"SELECT StationSchemeID, Revision FROM {Q("stationlayoutrevision")} " +
                "WHERE InstanceID = @scopeId",
                new { scopeId }) ?? [])
            .Where(row => !string.IsNullOrWhiteSpace(row.StationSchemeID))
            .ToDictionary(
                row => row.StationSchemeID!,
                row => Math.Max(0, row.Revision),
                StringComparer.OrdinalIgnoreCase);
        var defaultSchemeId = ResolveDefaultSchemeId(database, scopeId);

        return Task.FromResult<IReadOnlyList<StationSchemeRecord>>(
            schemes.Values
                .OrderBy(item => item.Name, StringComparer.OrdinalIgnoreCase)
                .ThenBy(item => item.Id, StringComparer.OrdinalIgnoreCase)
                .Select(item => new StationSchemeRecord(
                    scopeId,
                    item.Id,
                    item.Name,
                    revisions.GetValueOrDefault(item.Id),
                    string.Equals(item.Id, defaultSchemeId, StringComparison.OrdinalIgnoreCase)))
                .ToList());
    }

    public Task<StationLayoutRecord?> LoadAsync(
        string scopeId,
        string? requestedSchemeId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var database = OpenDatabase();
        // One read transaction keeps nodes, links, equipment and revision consistent.
        database.BeginTransaction();
        try
        {
            var schemeId = string.IsNullOrWhiteSpace(requestedSchemeId)
                ? ResolveDefaultSchemeId(database, scopeId)
                : requestedSchemeId.Trim();
            if (string.IsNullOrWhiteSpace(schemeId) || !SchemeExists(database, scopeId, schemeId))
            {
                return Task.FromResult<StationLayoutRecord?>(null);
            }

            var scheme = (database.Query<SchemeRow>(
                $"SELECT ID, Name FROM {Q("stationscheme")} WHERE InstanceID=@scopeId AND ID=@schemeId",
                new { scopeId, schemeId }) ?? []).FirstOrDefault();
            var revision = ReadRevision(database, scopeId, schemeId);
            var document = StationLayoutRelationalStore.Read(database, scopeId, schemeId, revision);
            return Task.FromResult<StationLayoutRecord?>(new StationLayoutRecord(
                new StationSchemeRecord(scopeId, schemeId, scheme?.Name ?? schemeId, revision,
                    string.Equals(schemeId, ResolveDefaultSchemeId(database, scopeId), StringComparison.Ordinal)), document));
        }
        finally { database.Rollback(); }
    }

    public Task<bool> SchemeExistsAsync(
        string scopeId,
        string schemeId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return Task.FromResult(SchemeExists(OpenDatabase(), scopeId, schemeId));
    }

    public Task<bool> TryCreateSchemeAsync(
        StationSchemeRecord scheme,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var database = OpenDatabase();
        database.BeginTransaction();
        try
        {
            if (SchemeExists(database, scheme.ScopeId, scheme.SchemeId))
            {
                database.Rollback();
                return Task.FromResult(false);
            }

            database.ExecuteNonQuery(
                $"INSERT INTO {Q("stationscheme")} " +
                "(InstanceID, ID, Name, GridSettings) VALUES (@ScopeId, @SchemeId, @Name, @GridSettings)",
                new
                {
                    scheme.ScopeId,
                    scheme.SchemeId,
                    scheme.Name,
                    GridSettings = DefaultGridSettings
                });
            CalculationParameterSets.EnsureDefault(database, scheme.ScopeId, scheme.SchemeId);
            database.Commit();
            return Task.FromResult(true);
        }
        catch
        {
            database.Rollback();
            throw;
        }
    }

    public Task<bool> TryCopySchemeAsync(
        string sourceSchemeId,
        StationSchemeRecord targetScheme,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var database = OpenDatabase();
        database.BeginTransaction();
        try
        {
            var scopeId = targetScheme.ScopeId;
            var targetSchemeId = targetScheme.SchemeId;
            if (!SchemeExists(database, scopeId, sourceSchemeId))
            {
                throw new StationLayoutNotFoundException($"Station scheme '{sourceSchemeId}' was not found.");
            }
            if (SchemeExists(database, scopeId, targetSchemeId))
            {
                database.Rollback();
                return Task.FromResult(false);
            }

            EnsureRevisionRowLocked(database, new StationLayoutWriteRequest(
                scopeId, sourceSchemeId, new StationLayoutDocument(), null, null));
            EnsureScheme(database, scopeId, sourceSchemeId);

            // Read the complete source snapshot before allocating identities so every SQL and JSON
            // reference in the copied scheme uses the same server-generated replacement.
            var snapshots = new List<(string Table, List<Dictionary<string, object?>> Rows)>();
            foreach (var table in CapacityDataLifecycle.SchemeTables.Reverse()
                         .Where(table => table != "stationlayoutrevision").Distinct(StringComparer.OrdinalIgnoreCase))
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (!CapacityDataLifecycle.TableExists(database, table)) continue;
                snapshots.Add((table, ReadCopyRows(database,
                    $"SELECT * FROM {Q(table)} WHERE InstanceID=@scopeId AND StationSchemeID=@sourceSchemeId",
                    new { scopeId, sourceSchemeId })));
            }
            var source = ReadCopyRows(database,
                $"SELECT * FROM {Q("stationscheme")} WHERE InstanceID=@scopeId AND ID=@sourceSchemeId",
                new { scopeId, sourceSchemeId }).Single();
            var mapper = new CapacityCopyIdentityMap(scopeId, scopeId, _idGenerator.NextId);
            mapper.MapScheme(sourceSchemeId, targetSchemeId);
            mapper.Reserve(snapshots.SelectMany(snapshot => snapshot.Rows).Append(source)
                .SelectMany(row => row.Values).OfType<string>());
            foreach (var snapshot in snapshots)
                foreach (var row in snapshot.Rows) mapper.Register(snapshot.Table, row);
            // Project-level presets are shared by schemes, not copied with one scheme.
            if (CapacityDataLifecycle.TableExists(database, "tractionprojecttrainpreset"))
                foreach (var row in ReadCopyRows(database,
                    "SELECT * FROM tractionprojecttrainpreset WHERE InstanceID=@scopeId", new { scopeId }))
                    mapper.PreserveProjectPreset(Convert.ToString(row.GetValueOrDefault("PresetID"), CultureInfo.InvariantCulture) ?? "");
            var target = mapper.CopyRow("stationscheme", source);
            target["Name"] = targetScheme.Name;
            InsertCopyRow(database, "stationscheme", target);
            foreach (var snapshot in snapshots)
                foreach (var row in snapshot.Rows)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    InsertCopyRow(database, snapshot.Table, mapper.CopyRow(snapshot.Table, row));
                }
            cancellationToken.ThrowIfCancellationRequested();
            CalculationParameterSets.EnsureDefault(database, scopeId, targetSchemeId);
            database.Commit();
            return Task.FromResult(true);
        }
        catch
        {
            database.Rollback();
            throw;
        }
    }

    private static List<Dictionary<string, object?>> ReadCopyRows(DBConnector database, string sql, object parameters) =>
        (database.Query<dynamic>(sql, parameters) ?? [])
        .Select(row => new Dictionary<string, object?>((IDictionary<string, object?>)row, StringComparer.OrdinalIgnoreCase)).ToList();

    private static void InsertCopyRow(DBConnector database, string table, Dictionary<string, object?> row)
    {
        var columns = row.Keys.ToArray();
        var parameters = new Dapper.DynamicParameters();
        for (var index = 0; index < columns.Length; index++) parameters.Add($"p{index}", row[columns[index]]);
        if (database.ExecuteNonQuery($"INSERT INTO {Q(table)} ({string.Join(",", columns.Select(Q))}) " +
            $"VALUES ({string.Join(",", columns.Select((_, index) => $"@p{index}"))})", parameters) != 1)
            throw new InvalidOperationException($"Incomplete station scheme copy in {table}.");
    }

    public Task<bool> RenameSchemeAsync(
        string scopeId,
        string schemeId,
        string name,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var database = OpenDatabase();
        database.BeginTransaction();
        try
        {
            if (!SchemeExists(database, scopeId, schemeId))
            {
                database.Rollback();
                return Task.FromResult(false);
            }

            var updated = database.ExecuteNonQuery(
                $"UPDATE {Q("stationscheme")} SET Name = @name " +
                "WHERE InstanceID = @scopeId AND ID = @schemeId",
                new { scopeId, schemeId, name });
            if (updated == 0)
            {
                database.ExecuteNonQuery(
                    $"INSERT INTO {Q("stationscheme")} " +
                    "(InstanceID, ID, Name, GridSettings) VALUES (@scopeId, @schemeId, @name, @gridSettings)",
                    new { scopeId, schemeId, name, gridSettings = DefaultGridSettings });
            }

            database.Commit();
            return Task.FromResult(true);
        }
        catch
        {
            database.Rollback();
            throw;
        }
    }

    public Task<bool> DeleteSchemeAsync(
        string scopeId,
        string schemeId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var database = OpenDatabase();
        database.BeginTransaction();
        try
        {
            if (!SchemeExists(database, scopeId, schemeId))
            {
                database.Rollback();
                return Task.FromResult(false);
            }

            CapacityDataLifecycle.DeleteSchemeChildren(database, scopeId, schemeId);

            var deleted = database.ExecuteNonQuery(
                $"DELETE FROM {Q("stationscheme")} WHERE InstanceID = @scopeId AND ID = @schemeId",
                new { scopeId, schemeId });
            if (deleted != 1) throw new InvalidOperationException("Station scheme deletion was not saved.");
            CapacityDataLifecycle.VerifySchemeDeleted(database, scopeId, schemeId);
            database.Commit();
            return Task.FromResult(true);
        }
        catch
        {
            database.Rollback();
            throw;
        }
    }

    public Task<StationLayoutWriteResult> ReplaceLayoutAsync(
        StationLayoutWriteRequest request,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var database = OpenDatabase();
        database.BeginTransaction();
        try
        {
            EnsureRevisionRowLocked(database, request);
            var currentRevision = ReadRevision(database, request.ScopeId, request.SchemeId);
            if (request.ExpectedRevision.HasValue && request.ExpectedRevision.Value != currentRevision)
            {
                throw new StationLayoutConflictException(
                    $"Station layout revision mismatch. Expected {request.ExpectedRevision.Value}, current {currentRevision}.");
            }

            EnsureScheme(database, request.ScopeId, request.SchemeId);
            // Allocate new identities while holding the same revision lock as the write.
            var identities = StationLayoutIdentity.Assign(request.Document,
                StationLayoutRelationalStore.ExistingIds(database, request.ScopeId, request.SchemeId), _idGenerator);
            var document = identities.Document;
            var nextRevision = checked(currentRevision + 1);
            document.SetArchiveScope(request.ScopeId, request.SchemeId, nextRevision);
            StationLayoutRelationalStore.Write(database, request.ScopeId, request.SchemeId, document);
            database.ExecuteNonQuery(
                $"UPDATE {Q("stationlayoutrevision")} " +
                "SET Revision = @nextRevision, UpdatedBy = @ActorName, UpdatedAtUtc = @updatedAtUtc " +
                "WHERE InstanceID = @ScopeId AND StationSchemeID = @SchemeId",
                new
                {
                    request.ScopeId,
                    request.SchemeId,
                    nextRevision,
                    request.ActorName,
                    updatedAtUtc = DateTime.UtcNow
                });
            database.Commit();
            return Task.FromResult(new StationLayoutWriteResult(request.SchemeId, nextRevision)
            { Document = document, IdMappings = identities.IdMappings });
        }
        catch
        {
            database.Rollback();
            throw;
        }
    }

    private static void EnsureRevisionRowLocked(
        DBConnector database,
        StationLayoutWriteRequest request)
    {
        var now = DateTime.UtcNow;
        if (DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName))
        {
            database.ExecuteNonQuery(
                $"INSERT INTO {Q("stationlayoutrevision")} " +
                "(InstanceID, StationSchemeID, Revision, UpdatedBy, UpdatedAtUtc) " +
                "VALUES (@ScopeId, @SchemeId, 0, @ActorName, @now) " +
                "ON DUPLICATE KEY UPDATE Revision = Revision",
                new { request.ScopeId, request.SchemeId, request.ActorName, now });
            return;
        }

        // INSERT OR IGNORE promotes SQLite's deferred transaction to a writer
        // before the revision is read, so competing writers serialize here.
        database.ExecuteNonQuery(
            $"INSERT OR IGNORE INTO {Q("stationlayoutrevision")} " +
            "(InstanceID, StationSchemeID, Revision, UpdatedBy, UpdatedAtUtc) " +
            "VALUES (@ScopeId, @SchemeId, 0, @ActorName, @now)",
            new { request.ScopeId, request.SchemeId, request.ActorName, now });
    }

    private static DBConnector OpenDatabase() =>
        DBConnector.GetDBConnector(DBConnector.CapacityDatabaseSectionName);

    private static string Q(string identifier)
    {
        if (DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName))
        {
            return $"`{identifier.Replace("`", "``", StringComparison.Ordinal)}`";
        }

        return $"\"{identifier.Replace("\"", "\"\"", StringComparison.Ordinal)}\"";
    }

    private static List<T> Query<T>(
        DBConnector database,
        string table,
        string scopeId,
        string schemeId) =>
        database.Query<T>(
            $"SELECT * FROM {Q(table)} " +
            "WHERE InstanceID = @scopeId AND StationSchemeID = @schemeId ORDER BY ID",
            new { scopeId, schemeId }) ?? [];

    private static void AddScheme(
        IDictionary<string, MutableScheme> schemes,
        string? id,
        string? name)
    {
        id = id?.Trim();
        if (string.IsNullOrWhiteSpace(id))
        {
            return;
        }

        var normalizedName = string.IsNullOrWhiteSpace(name) ? id : name.Trim();
        if (schemes.TryGetValue(id, out var existing))
        {
            if (string.Equals(existing.Name, existing.Id, StringComparison.OrdinalIgnoreCase))
            {
                existing.Name = normalizedName;
            }

            return;
        }

        schemes[id] = new MutableScheme(id, normalizedName);
    }

    private static string? ResolveDefaultSchemeId(DBConnector database, string scopeId)
    {
        var fromNodes = (database.Query<SchemeRow>(
                $"SELECT StationSchemeID AS ID FROM {Q("node")} " +
                "WHERE InstanceID = @scopeId AND StationSchemeID IS NOT NULL " +
                "GROUP BY StationSchemeID ORDER BY COUNT(1) DESC, StationSchemeID LIMIT 1",
                new { scopeId }) ?? [])
            .FirstOrDefault()?.ID;
        if (!string.IsNullOrWhiteSpace(fromNodes))
        {
            return fromNodes.Trim();
        }

        var fromLinks = (database.Query<SchemeRow>(
                $"SELECT StationSchemeID AS ID FROM {Q("link")} " +
                "WHERE InstanceID = @scopeId AND StationSchemeID IS NOT NULL " +
                "GROUP BY StationSchemeID ORDER BY COUNT(1) DESC, StationSchemeID LIMIT 1",
                new { scopeId }) ?? [])
            .FirstOrDefault()?.ID;
        if (!string.IsNullOrWhiteSpace(fromLinks))
        {
            return fromLinks.Trim();
        }

        return (database.Query<SchemeRow>(
                $"SELECT ID FROM {Q("stationscheme")} " +
                "WHERE InstanceID = @scopeId ORDER BY ID LIMIT 1",
                new { scopeId }) ?? [])
            .FirstOrDefault()?.ID?.Trim();
    }

    private static bool SchemeExists(
        DBConnector database,
        string scopeId,
        string schemeId)
    {
        if ((database.Query<ExistsRow>(
                $"SELECT 1 AS Value FROM {Q("stationscheme")} " +
                "WHERE InstanceID = @scopeId AND ID = @schemeId LIMIT 1",
                new { scopeId, schemeId }) ?? []).Count > 0)
        {
            return true;
        }

        foreach (var table in SchemeDataTables)
        {
            if ((database.Query<ExistsRow>(
                    $"SELECT 1 AS Value FROM {Q(table)} " +
                    "WHERE InstanceID = @scopeId AND StationSchemeID = @schemeId LIMIT 1",
                    new { scopeId, schemeId }) ?? []).Count > 0)
            {
                return true;
            }
        }

        return false;
    }

    private static long ReadRevision(
        DBConnector database,
        string scopeId,
        string schemeId) =>
        Math.Max(0, (database.Query<RevisionRow>(
                $"SELECT Revision FROM {Q("stationlayoutrevision")} " +
                "WHERE InstanceID = @scopeId AND StationSchemeID = @schemeId LIMIT 1",
                new { scopeId, schemeId }) ?? [])
            .FirstOrDefault()?.Revision ?? 0);

    private static void EnsureScheme(
        DBConnector database,
        string scopeId,
        string schemeId)
    {
        var exists = (database.Query<ExistsRow>(
                $"SELECT 1 AS Value FROM {Q("stationscheme")} " +
                "WHERE InstanceID = @scopeId AND ID = @schemeId LIMIT 1",
                new { scopeId, schemeId }) ?? []).Count > 0;
        if (exists)
        {
            CalculationParameterSets.EnsureDefault(database, scopeId, schemeId);
            return;
        }

        database.ExecuteNonQuery(
            $"INSERT INTO {Q("stationscheme")} " +
            "(InstanceID, ID, Name, GridSettings) VALUES (@scopeId, @schemeId, @name, @gridSettings)",
            new
            {
                scopeId,
                schemeId,
                name = string.Equals(schemeId, DefaultSchemeId, StringComparison.Ordinal)
                    ? DefaultSchemeName
                    : schemeId,
                gridSettings = DefaultGridSettings
            });
        CalculationParameterSets.EnsureDefault(database, scopeId, schemeId);
    }

    private sealed class MutableScheme
    {
        public MutableScheme(string id, string name)
        {
            Id = id;
            Name = name;
        }

        public string Id { get; }

        public string Name { get; set; }
    }

    private sealed class SchemeRow
    {
        public string? ID { get; set; }

        public string? Name { get; set; }

        public string? DisplayStyles { get; set; }

        public string? GridSettings { get; set; }

        public string? LayoutMetadata { get; set; }
        public string? LayoutExtensions { get; set; }
    }

    private sealed class RevisionRow
    {
        public string? StationSchemeID { get; set; }

        public long Revision { get; set; }
    }

    private sealed class ExistsRow
    {
        public int Value { get; set; }
    }
}
