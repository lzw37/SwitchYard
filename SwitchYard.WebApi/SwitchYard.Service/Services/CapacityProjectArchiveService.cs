using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using SwitchYard.Capacity;
using SwitchYard.Service.Utils;
using static SwitchYard.Service.Services.CapacityInstanceCopyService;

namespace SwitchYard.Service.Services;

/// <summary>A versioned, portable snapshot. Imported projects always receive new identities.</summary>
public sealed class CapacityProjectArchiveService(DBConnector db, SnowflakeIdGenerator ids)
{
    public const int MaxFileSizeBytes = 100 * 1024 * 1024;
    public const int MaxUncompressedSizeBytes = 512 * 1024 * 1024;
    public const string FormatName = "switchyard-capacity-project";
    public const int CurrentVersion = 1;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };
    private readonly CapacityInstanceCopyService persistence = new(db, ids);

    public CapacityProjectArchive Export(string sourceID, string? expectedOwner, Action<DBConnector>? authorize = null)
    {
        db.BeginTransaction();
        try
        {
            var suffix = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? " FOR UPDATE" : "";
            var project = db.Query<CapacityInstance>($"SELECT * FROM capacityinstance WHERE ID=@sourceID{suffix}", new { sourceID })?.SingleOrDefault()
                ?? throw new InvalidDataException("项目已不存在，请刷新后重试。");
            if (project.Owner != expectedOwner) throw new InvalidDataException("项目所有者已改变，请刷新后重试。");
            authorize?.Invoke(db);
            var tables = persistence.ReadTables();
            var snapshots = new List<CapacityProjectArchiveTable>();
            foreach (var table in tables.Order(StringComparer.Ordinal))
            {
                // Account permissions are managed on the destination, never granted by a migration file.
                if (table.Equals("capacityinstance", StringComparison.OrdinalIgnoreCase)
                    || table.Equals(CapacityProjectAccess.TableName, StringComparison.OrdinalIgnoreCase)) continue;
                var columns = persistence.Columns(table);
                if (!columns.Contains("InstanceID", StringComparer.OrdinalIgnoreCase)) continue;
                snapshots.Add(EncodeTable(table, columns,
                    persistence.ReadRows($"SELECT * FROM {Q(table)} WHERE InstanceID=@sourceID{suffix}", new { sourceID })));
            }
            var jobs = persistence.ReadJobs(sourceID, tables, suffix);
            foreach (var job in jobs) job.RunRequestedBy = null;
            CapacityProjectArchiveTable? logs = null;
            if (tables.Contains("capacitysolvejoblog"))
            {
                var rows = jobs.SelectMany(job => persistence.ReadRows(
                    $"SELECT * FROM capacitysolvejoblog WHERE JobID=@JobId ORDER BY LogSequence{suffix}", job.Job)).ToList();
                logs = EncodeTable("capacitysolvejoblog", persistence.Columns("capacitysolvejoblog"), rows);
            }
            var archive = new CapacityProjectArchive
            {
                Format = FormatName, Version = CurrentVersion, ExportedAt = DateTimeOffset.UtcNow,
                Project = project, Tables = snapshots, Jobs = jobs, JobLogs = logs
            };
            ValidateEnvelope(archive);
            db.Commit();
            return archive;
        }
        catch { db.Rollback(); throw; }
    }

    public static byte[] Serialize(CapacityProjectArchive archive)
    {
        ValidateEnvelope(archive);
        if (archive.Tables.Count > 996) throw new InvalidDataException("项目数据表数量超过迁移文件支持的范围。");
        using var output = new MemoryStream();
        using (var zip = new ZipArchive(output, ZipArchiveMode.Create, true))
        {
            var files = new List<ArchiveFile>();
            long total = 0;
            void Write(string path, object? value)
            {
                var bytes = JsonSerializer.SerializeToUtf8Bytes(value, JsonOptions);
                total += bytes.Length;
                if (total > MaxUncompressedSizeBytes) throw new InvalidDataException("项目解压后的数据超过 512 MiB，无法导出。");
                files.Add(new() { Path = path, Size = bytes.Length, Sha256 = Convert.ToHexString(SHA256.HashData(bytes)) });
                using var stream = zip.CreateEntry(path, CompressionLevel.Optimal).Open();
                stream.Write(bytes);
            }
            Write("project.json", archive.Project);
            foreach (var table in archive.Tables) Write($"tables/{table.Name.ToLowerInvariant()}.json", table);
            Write("jobs.json", archive.Jobs);
            Write("job-logs.json", archive.JobLogs);
            var manifestBytes = JsonSerializer.SerializeToUtf8Bytes(new ArchiveManifest
            {
                Format = archive.Format, Version = archive.Version, ExportedAt = archive.ExportedAt, Files = files
            }, JsonOptions);
            if (manifestBytes.Length > 1024 * 1024 || total + manifestBytes.Length > MaxUncompressedSizeBytes)
                throw new InvalidDataException("项目数据清单或解压后的数据超过支持的大小。");
            using var manifest = zip.CreateEntry("manifest.json", CompressionLevel.Optimal).Open();
            manifest.Write(manifestBytes);
        }
        if (output.Length > MaxFileSizeBytes) throw new InvalidDataException("项目文件超过 100 MiB，无法导出为受支持的迁移文件。");
        return output.ToArray();
    }

    public static CapacityProjectArchive Deserialize(ReadOnlySpan<byte> data)
    {
        if (data.Length == 0 || data.Length > MaxFileSizeBytes) throw new InvalidDataException("请选择非空且不超过 100 MiB 的项目文件。");
        try
        {
            using var input = new MemoryStream(data.ToArray(), false);
            using var zip = new ZipArchive(input, ZipArchiveMode.Read);
            if (zip.Entries.Count is < 4 or > 1000) throw new InvalidDataException("项目压缩包的文件数量无效。");
            var entries = new Dictionary<string, ZipArchiveEntry>(StringComparer.Ordinal);
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long total = 0;
            foreach (var entry in zip.Entries)
            {
                if (!IsEntryPath(entry.FullName) || !names.Add(entry.FullName))
                    throw new InvalidDataException("项目压缩包包含重复或不支持的文件路径。");
                total += entry.Length;
                if (entry.Length < 0 || total > MaxUncompressedSizeBytes) throw new InvalidDataException("项目解压后的数据超过 512 MiB。");
                entries.Add(entry.FullName, entry);
            }
            if (!entries.TryGetValue("manifest.json", out var manifestEntry) || manifestEntry.Length > 1024 * 1024)
                throw new InvalidDataException("项目压缩包缺少有效的数据清单。");
            var manifest = ReadJson<ArchiveManifest>(ReadEntry(manifestEntry));
            if (manifest is null || manifest.Format != FormatName || manifest.Version != CurrentVersion || manifest.Files is null)
                throw new InvalidDataException("项目文件格式或版本不受支持，请使用兼容版本导出的 Capacity 项目文件。");
            var files = new Dictionary<string, ArchiveFile>(StringComparer.Ordinal);
            foreach (var file in manifest.Files)
            {
                if (file is null || string.IsNullOrEmpty(file.Path) || file.Path == "manifest.json" || !entries.ContainsKey(file.Path)
                    || !files.TryAdd(file.Path, file) || file.Size < 0 || file.Size > MaxUncompressedSizeBytes
                    || file.Sha256 is null || !Regex.IsMatch(file.Sha256, "^[A-Fa-f0-9]{64}$"))
                    throw new InvalidDataException("项目压缩包的数据清单无效或缺少文件。");
            }
            if (files.Count != entries.Count - 1 || !files.ContainsKey("project.json") || !files.ContainsKey("jobs.json") || !files.ContainsKey("job-logs.json"))
                throw new InvalidDataException("项目压缩包包含未列入清单的文件或缺少必需文件。");
            T? Read<T>(string path)
            {
                var bytes = ReadEntry(entries[path]);
                var file = files[path];
                if (bytes.Length != file.Size || !Convert.ToHexString(SHA256.HashData(bytes)).Equals(file.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException($"项目文件 {path} 校验失败，文件可能已损坏。");
                return ReadJson<T>(bytes);
            }
            var tables = new List<CapacityProjectArchiveTable>();
            foreach (var path in files.Keys.Where(path => path.StartsWith("tables/", StringComparison.Ordinal)).Order(StringComparer.Ordinal))
            {
                var table = Read<CapacityProjectArchiveTable>(path) ?? throw new InvalidDataException("项目数据表文件为空。");
                if (path != $"tables/{table.Name?.ToLowerInvariant()}.json") throw new InvalidDataException("项目数据表名称与文件路径不一致。");
                tables.Add(table);
            }
            var archive = new CapacityProjectArchive
            {
                Format = manifest.Format, Version = manifest.Version, ExportedAt = manifest.ExportedAt,
                Project = Read<CapacityInstance>("project.json")!, Tables = tables,
                Jobs = Read<List<StoredCapacitySolveJob>>("jobs.json")!, JobLogs = Read<CapacityProjectArchiveTable>("job-logs.json")
            };
            ValidateEnvelope(archive);
            return archive;
        }
        catch (JsonException ex) { throw new InvalidDataException("项目文件不是有效的 Capacity 项目文件，或包含不受支持的数据字段。", ex); }
        catch (IOException ex) { throw new InvalidDataException("无法读取项目压缩包，文件可能已损坏。", ex); }
    }

    private static bool IsEntryPath(string path) => path is "manifest.json" or "project.json" or "jobs.json" or "job-logs.json"
        || Regex.IsMatch(path, "^tables/[a-z0-9_]+\\.json$");

    private static byte[] ReadEntry(ZipArchiveEntry entry)
    {
        if (entry.Length > MaxUncompressedSizeBytes) throw new InvalidDataException("项目压缩包中的文件过大。");
        using var output = new MemoryStream();
        using var input = entry.Open();
        var buffer = new byte[81920];
        int read;
        while ((read = input.Read(buffer)) > 0)
        {
            if (output.Length + read > entry.Length) throw new InvalidDataException("项目压缩包中的文件大小与清单不一致。");
            output.Write(buffer, 0, read);
        }
        if (output.Length != entry.Length) throw new InvalidDataException("项目压缩包中的文件不完整。");
        return output.ToArray();
    }

    private static T? ReadJson<T>(byte[] bytes)
    {
        using var document = JsonDocument.Parse(bytes);
        RejectDuplicateProperties(document.RootElement);
        return document.Deserialize<T>(JsonOptions);
    }

    public IReadOnlyList<StoredCapacitySolveJob> Import(CapacityProjectArchive archive, CapacityInstance target)
    {
        ValidateEnvelope(archive);
        if (string.IsNullOrWhiteSpace(target.ID) || target.ID == archive.Project.ID || string.IsNullOrWhiteSpace(target.Name) || string.IsNullOrWhiteSpace(target.Owner))
            throw new InvalidDataException("导入必须创建具有新 ID、名称和所有者的项目。");
        db.BeginTransaction();
        try
        {
            if ((db.Query<long>("SELECT COUNT(*) FROM capacityinstance WHERE ID=@ID", target)?.Single() ?? 0) != 0)
                throw new InvalidDataException("目标项目 ID 已存在，请重新导入。");
            var tables = persistence.ReadTables();
            var snapshots = archive.Tables.Select(table => DecodeTable(table, tables, archive.Project.ID, false)).Where(table => table is not null).Cast<TableSnapshot>().ToList();
            var logs = archive.JobLogs is null ? null : DecodeTable(archive.JobLogs, tables, archive.Project.ID, true);
            if (archive.Jobs.Count > 0 && !tables.Contains("capacitysolvejob"))
                throw new InvalidDataException("当前服务器缺少求解任务表，请先完成数据库初始化。");

            var mapper = new CapacityCopyIdentityMap(archive.Project.ID, target.ID, ids.NextIdString);
            mapper.Reserve(snapshots.SelectMany(table => table.Rows).SelectMany(row => row.Values).OfType<string>());
            mapper.Reserve(archive.Jobs.Select(job => job.Job.JobId));
            List<TableSnapshot> mapped;
            List<StoredCapacitySolveJob> jobs;
            try
            {
                foreach (var snapshot in snapshots) foreach (var row in snapshot.Rows) mapper.Register(snapshot.Name, row);
                mapped = persistence.DependencyOrder(snapshots).Select(table => table with { Rows = table.Rows.Select(row => mapper.CopyRow(table.Name, row)).ToList() }).ToList();
                jobs = archive.Jobs.Select(job => mapper.CopyJob(job, target.Owner)).ToList();
            }
            catch (Exception ex) when (ex is JsonException or FormatException or InvalidOperationException or ArgumentException)
            { throw new InvalidDataException("项目文件中的数据或引用格式不受支持。", ex); }

            // No writes happen before the complete package and all mapped JSON have been checked.
            Require(db.ExecuteNonQuery("INSERT INTO capacityinstance(ID,Name,Owner,CreatedDate,IsActive) VALUES(@ID,@Name,@Owner,@CreatedDate,@IsActive)", target), 1);
            foreach (var snapshot in mapped)
            {
                persistence.InsertRows(snapshot.Name, snapshot.Columns, snapshot.Rows);
                var count = db.Query<long>($"SELECT COUNT(*) FROM {Q(snapshot.Name)} WHERE InstanceID=@ID", target)!.Single();
                if (count != snapshot.Rows.Count) throw new InvalidOperationException($"Incomplete project import in {snapshot.Name}.");
            }
            var jobIDs = archive.Jobs.Select((job, index) => (job.Job.JobId, ID: jobs[index].Job.JobId)).ToDictionary(item => item.JobId, item => item.ID, StringComparer.Ordinal);
            foreach (var job in jobs)
                Require(db.ExecuteNonQuery("INSERT INTO capacitysolvejob(JobID,RecordJSON) VALUES(@id,@json)",
                    new { id = job.Job.JobId, json = JsonSerializer.Serialize(job, TrainProcessSnapshotStore.JsonOptions) }), 1);
            if (logs is not null)
            {
                foreach (var row in logs.Rows) row["JobID"] = jobIDs[(string)row["JobID"]!];
                persistence.InsertRows(logs.Name, logs.Columns, logs.Rows);
            }
            db.Commit();
            return jobs;
        }
        catch { db.Rollback(); throw; }
    }

    private TableSnapshot? DecodeTable(CapacityProjectArchiveTable table, HashSet<string> existingTables, string sourceID, bool logs)
    {
        var name = existingTables.FirstOrDefault(name => name.Equals(table.Name, StringComparison.OrdinalIgnoreCase));
        if (name is null)
        {
            if (table.Rows.Count == 0) return null;
            throw new InvalidDataException($"当前服务器不支持数据表 {table.Name}，请使用兼容版本后重新导入。");
        }
        var columns = persistence.Columns(name);
        if (logs ? !name.Equals("capacitysolvejoblog", StringComparison.OrdinalIgnoreCase)
            : name.Equals("capacityinstance", StringComparison.OrdinalIgnoreCase) || !columns.Contains("InstanceID", StringComparer.OrdinalIgnoreCase))
            throw new InvalidDataException($"数据表 {table.Name} 不属于可导入的项目数据。");
        if (table.Rows.Count == 0) return null;
        // These nullable columns appeared in some v1 exports. During rollout either side may still have them.
        string[] retiredColumns = name.ToLowerInvariant() switch
        {
            "annotation" => ["Shape", "Width", "Height", "FillColor", "FillOpacity", "StrokeColor"],
            "train" => ["TrainOperationSchemeID"],
            _ => []
        };
        var comparer = StringComparer.OrdinalIgnoreCase;
        var archiveOnly = table.Columns.Except(columns, comparer).ToHashSet(comparer);
        var destinationOnly = columns.Except(table.Columns, comparer);
        if (archiveOnly.Concat(destinationOnly).Except(retiredColumns, comparer).Any())
            throw new InvalidDataException($"数据表 {table.Name} 的字段与当前服务器不兼容，请使用相同数据结构版本后重新导入。");
        var insertColumns = table.Columns.Except(archiveOnly, comparer).ToArray();
        var mysql = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName);
        var columnTypes = (mysql
            ? db.Query<DatabaseColumn>("SELECT COLUMN_NAME AS Name, DATA_TYPE AS Type FROM information_schema.columns WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=@name", new { name })
            : db.Query<DatabaseColumn>($"PRAGMA table_info({Q(name)})"))!.ToDictionary(column => column.Name, column => column.Type.ToLowerInvariant(), StringComparer.OrdinalIgnoreCase);
        var dateColumns = mysql
            ? columnTypes.Where(column => column.Value is "date" or "datetime" or "timestamp").Select(column => column.Key).ToHashSet(StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string? FloatingPointType(string column)
        {
            var type = columnTypes[column];
            if (mysql) return type == "float" ? "single" : type == "double" ? "double" : null;
            // SQLite FLOAT, DOUBLE and REAL declarations all use 64-bit floating-point storage.
            return type.Contains("real", StringComparison.Ordinal) || type.Contains("floa", StringComparison.Ordinal) || type.Contains("doub", StringComparison.Ordinal) ? "double" : null;
        }
        var rows = new List<Dictionary<string, object?>>(table.RowCount);
        foreach (var sourceRow in table.Rows)
        {
            var row = new Dictionary<string, object?>(comparer);
            foreach (var (column, value) in sourceRow)
            {
                if (archiveOnly.Contains(column))
                {
                    if (value.ValueKind != JsonValueKind.Null)
                        throw new InvalidDataException($"旧项目字段 {name}.{column} 含有数据，当前数据库缺少该字段，无法无损导入。");
                    continue;
                }
                row.Add(column, DecodeValue(value, FloatingPointType(column)));
            }
            if (!logs && (!row.TryGetValue("InstanceID", out var instance) || instance is not string id || id != sourceID))
                throw new InvalidDataException($"数据表 {table.Name} 包含不属于源项目的记录。");
            foreach (var column in dateColumns)
                if (row.GetValueOrDefault(column) is string value)
                {
                    if (!DateTime.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var date))
                        throw new InvalidDataException($"数据表 {table.Name} 的日期格式无效。");
                    row[column] = date;
                }
            rows.Add(row);
        }
        return new(name.ToLowerInvariant(), insertColumns, rows);
    }

    private static CapacityProjectArchiveTable EncodeTable(string name, string[] columns, List<Dictionary<string, object?>> rows) => new()
    {
        Name = name, Columns = columns, RowCount = rows.Count,
        Rows = rows.Select(row => row.ToDictionary(pair => pair.Key, pair => EncodeValue(pair.Value), StringComparer.OrdinalIgnoreCase)).ToList()
    };

    private static JsonElement EncodeValue(object? value) => value switch
    {
        // Keep the database's floating-point type: parsing a tiny DOUBLE as decimal can silently round it to zero.
        double number => JsonSerializer.SerializeToElement(new { type = "double", value = number.ToString("R", CultureInfo.InvariantCulture) }),
        float number => JsonSerializer.SerializeToElement(new { type = "single", value = number.ToString("R", CultureInfo.InvariantCulture) }),
        DateTime date => JsonSerializer.SerializeToElement(new { type = "datetime", value = date.ToString("O", CultureInfo.InvariantCulture) }),
        DateTimeOffset date => JsonSerializer.SerializeToElement(new { type = "datetimeoffset", value = date.ToString("O", CultureInfo.InvariantCulture) }),
        byte[] bytes => JsonSerializer.SerializeToElement(new { type = "binary", value = Convert.ToBase64String(bytes) }),
        DBNull => JsonSerializer.SerializeToElement<object?>(null),
        _ => JsonSerializer.SerializeToElement(value)
    };

    private static object? DecodeValue(JsonElement value, string? floatingPointType = null)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.Null: return null;
            case JsonValueKind.String: return value.GetString();
            case JsonValueKind.True: return true;
            case JsonValueKind.False: return false;
            case JsonValueKind.Number:
                // Earlier v1 packages used plain JSON numbers. Read them using the destination's actual
                // floating-point column type, so they retain precision just like the tagged representation.
                if (floatingPointType == "double")
                {
                    if (value.TryGetDouble(out var legacyDouble) && double.IsFinite(legacyDouble)) return legacyDouble;
                    break;
                }
                if (floatingPointType == "single")
                {
                    if (value.TryGetSingle(out var legacySingle) && float.IsFinite(legacySingle)) return legacySingle;
                    break;
                }
                if (value.TryGetInt64(out var integer)) return integer;
                if (value.TryGetUInt64(out var unsigned)) return unsigned;
                if (value.TryGetDecimal(out var number)) return number;
                if (value.TryGetDouble(out var real) && double.IsFinite(real)) return real;
                break;
            case JsonValueKind.Object:
                if (value.EnumerateObject().Count() != 2 || !value.TryGetProperty("type", out var type) || !value.TryGetProperty("value", out var data)
                    || type.ValueKind != JsonValueKind.String || data.ValueKind != JsonValueKind.String) break;
                var text = data.GetString()!;
                if (type.GetString() == "double" && double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var floating) && double.IsFinite(floating)) return floating;
                if (type.GetString() == "single" && float.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var single) && float.IsFinite(single)) return single;
                if (type.GetString() == "datetime" && DateTime.TryParseExact(text, "O", CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var date)) return date;
                if (type.GetString() == "datetimeoffset" && DateTimeOffset.TryParseExact(text, "O", CultureInfo.InvariantCulture, DateTimeStyles.None, out var offset)) return offset;
                if (type.GetString() == "binary")
                {
                    try { return Convert.FromBase64String(text); }
                    catch (FormatException) { break; }
                }
                break;
        }
        throw new InvalidDataException("项目文件包含无效的数据单元格。");
    }

    private static void ValidateEnvelope(CapacityProjectArchive archive)
    {
        if (archive.Format != FormatName || archive.Version != CurrentVersion)
            throw new InvalidDataException("项目文件格式或版本不受支持，请使用兼容版本导出的 Capacity 项目文件。");
        if (archive.Project is null || string.IsNullOrWhiteSpace(archive.Project.ID) || string.IsNullOrWhiteSpace(archive.Project.Name)
            || archive.Project.IsActive is not (0 or 1) || archive.Tables is null || archive.Jobs is null)
            throw new InvalidDataException("项目文件缺少有效的项目资料或数据清单。");
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var table in archive.Tables)
        {
            ValidateTable(table);
            if (!names.Add(table.Name) || table.Name.Equals("capacityinstance", StringComparison.OrdinalIgnoreCase)
                || table.Name.Equals(CapacityProjectAccess.TableName, StringComparison.OrdinalIgnoreCase)
                || !table.Columns.Contains("InstanceID", StringComparer.OrdinalIgnoreCase))
                throw new InvalidDataException("项目文件包含重复或不属于项目的数据表。");
        }
        var jobs = new HashSet<string>(StringComparer.Ordinal);
        foreach (var job in archive.Jobs)
        {
            if (job?.Job is null || job.Request is null || string.IsNullOrWhiteSpace(job.Job.JobId) || !jobs.Add(job.Job.JobId)
                || job.Request.Input.ValueKind is not (JsonValueKind.Object or JsonValueKind.Null))
                throw new InvalidDataException("项目文件包含无效或重复的求解任务。");
            var scopes = new List<string?> { job.Job.InstanceId, job.Request.InstanceId, job.SaturatedPlanContext?.InstanceId };
            if (job.Request.Input.ValueKind == JsonValueKind.Object)
                scopes.AddRange(job.Request.Input.EnumerateObject().Where(property => property.Name.Equals("instanceId", StringComparison.OrdinalIgnoreCase))
                    .Select(property => property.Value.ValueKind == JsonValueKind.String ? property.Value.GetString() : "<invalid>"));
            if (!scopes.Contains(archive.Project.ID, StringComparer.Ordinal) || scopes.Any(id => !string.IsNullOrEmpty(id) && id != archive.Project.ID))
                throw new InvalidDataException("项目文件中的求解任务不属于源项目。");
        }
        if (archive.JobLogs is { } logs)
        {
            ValidateTable(logs);
            if (!logs.Name.Equals("capacitysolvejoblog", StringComparison.OrdinalIgnoreCase) || !logs.Columns.Contains("JobID", StringComparer.OrdinalIgnoreCase))
                throw new InvalidDataException("项目文件的求解日志数据表无效。");
            foreach (var row in logs.Rows)
            {
                var pair = row.FirstOrDefault(pair => pair.Key.Equals("JobID", StringComparison.OrdinalIgnoreCase));
                if (pair.Value.ValueKind != JsonValueKind.String || !jobs.Contains(pair.Value.GetString()!))
                    throw new InvalidDataException("项目文件的求解日志引用了不存在的任务。");
            }
        }
    }

    private static void ValidateTable(CapacityProjectArchiveTable? table)
    {
        if (table is null || string.IsNullOrWhiteSpace(table.Name) || table.Columns is null || table.Rows is null
            || !Regex.IsMatch(table.Name, "^[A-Za-z0-9_]+$")
            || table.Columns.Length == 0 || table.Columns.Any(string.IsNullOrWhiteSpace)
            || table.Columns.Distinct(StringComparer.OrdinalIgnoreCase).Count() != table.Columns.Length || table.RowCount != table.Rows.Count)
            throw new InvalidDataException("项目文件的数据表清单或记录数量无效。");
        var columns = table.Columns.ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var row in table.Rows)
        {
            if (row is null || row.Count != columns.Count || row.Keys.Distinct(StringComparer.OrdinalIgnoreCase).Count() != row.Count || row.Keys.Any(key => !columns.Contains(key)))
                throw new InvalidDataException($"数据表 {table.Name} 的记录与字段清单不一致。");
            foreach (var cell in row.Values) _ = DecodeValue(cell);
        }
    }

    private static void RejectDuplicateProperties(JsonElement element)
    {
        if (element.ValueKind == JsonValueKind.Object)
        {
            var names = new HashSet<string>(StringComparer.Ordinal);
            foreach (var property in element.EnumerateObject())
            {
                if (!names.Add(property.Name)) throw new InvalidDataException("项目文件包含重复的 JSON 字段。");
                RejectDuplicateProperties(property.Value);
            }
        }
        else if (element.ValueKind == JsonValueKind.Array)
            foreach (var value in element.EnumerateArray()) RejectDuplicateProperties(value);
    }

    private static void Require(int actual, int expected)
    { if (actual != expected) throw new InvalidOperationException("Project import inserted an unexpected row count."); }

    private sealed class DatabaseColumn
    {
        public string Name { get; set; } = "";
        public string Type { get; set; } = "";
    }

    private sealed class ArchiveManifest
    {
        public required string Format { get; init; }
        public required int Version { get; init; }
        public required DateTimeOffset ExportedAt { get; init; }
        public required List<ArchiveFile> Files { get; init; }
    }

    private sealed class ArchiveFile
    {
        public required string Path { get; init; }
        public required long Size { get; init; }
        public required string Sha256 { get; init; }
    }
}

public sealed class CapacityProjectArchive
{
    public required string Format { get; init; }
    public required int Version { get; init; }
    public required DateTimeOffset ExportedAt { get; init; }
    public required CapacityInstance Project { get; init; }
    public required List<CapacityProjectArchiveTable> Tables { get; init; }
    public required List<StoredCapacitySolveJob> Jobs { get; init; }
    public required CapacityProjectArchiveTable? JobLogs { get; init; }
}

public sealed class CapacityProjectArchiveTable
{
    public required string Name { get; init; }
    public required string[] Columns { get; init; }
    public required int RowCount { get; init; }
    public required List<Dictionary<string, JsonElement>> Rows { get; init; }
}
