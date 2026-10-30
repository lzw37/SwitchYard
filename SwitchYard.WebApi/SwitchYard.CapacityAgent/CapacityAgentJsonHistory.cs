using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using SwitchYard.Capacity;

namespace SwitchYard.CapacityAgent;

/// <summary>Bounded diagnostic history; independent of the durable delivery outbox.</summary>
internal sealed class CapacityAgentJsonHistory
{
    public const int RetentionLimit = 100;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web) { WriteIndented = true };
    private readonly object _gate = new();
    private readonly TimeProvider _clock;
    private DateTimeOffset _lastUpdatedAt;
    public string DirectoryPath { get; }

    public CapacityAgentJsonHistory(Uri serverUri, string agentId, string? stateDirectory = null, TimeProvider? clock = null)
    {
        _clock = clock ?? TimeProvider.System;
        var scope = Hash(serverUri.AbsoluteUri.TrimEnd('/') + "\n" + agentId.ToLowerInvariant());
        var root = string.IsNullOrWhiteSpace(stateDirectory) ? Path.Combine(AppContext.BaseDirectory, "data") : Path.GetFullPath(stateDirectory);
        DirectoryPath = Path.Combine(root, "json-history", scope);
        Directory.CreateDirectory(DirectoryPath);
        var entries = Entries();
        _lastUpdatedAt = entries.Select(entry => entry.UpdatedAt).DefaultIfEmpty(DateTimeOffset.MinValue).Max();
        Prune(entries);
    }

    public void SaveInput(CapacitySolveCommand command)
    {
        lock (_gate)
        {
            var path = TaskPath(command.JobId);
            if (File.Exists(Path.Combine(path, "input.json"))) return;
            Directory.CreateDirectory(path);
            var now = NextTimestamp();
            Write(path, "input.json", command.Input);
            Write(path, "task.json", new Entry
            {
                JobId = command.JobId, ModelId = command.ModelId, SubmittedAt = command.SubmittedAt,
                ReceivedAt = now, UpdatedAt = now
            });
            Prune(Entries());
        }
    }

    public void SaveOutput(CapacitySolveCommand command, CapacitySolveJobCompletion completion)
    {
        lock (_gate)
        {
            var path = TaskPath(command.JobId);
            // Replayed terminal commands must not overwrite the original result.
            if (File.Exists(Path.Combine(path, "output.json"))) return;
            Directory.CreateDirectory(path);
            var now = NextTimestamp();
            var entry = ReadEntry(path) ?? new Entry
            {
                JobId = command.JobId, ModelId = command.ModelId, SubmittedAt = command.SubmittedAt, ReceivedAt = now
            };
            // An older active task may have aged out; restore its input together
            // with the output so the newest completed record is still a pair.
            if (!File.Exists(Path.Combine(path, "input.json"))) Write(path, "input.json", command.Input);
            entry.UpdatedAt = now; entry.CompletedAt = now;
            entry.Success = completion.Success; entry.Cancelled = completion.Cancelled; entry.Error = completion.Error;
            if (completion.Result.HasValue) Write(path, "output.json", completion.Result.Value);
            else Write(path, "output.json", completion);
            Write(path, "task.json", entry);
            Prune(Entries());
        }
    }

    private DateTimeOffset NextTimestamp()
    {
        var now = _clock.GetUtcNow();
        _lastUpdatedAt = now > _lastUpdatedAt ? now : _lastUpdatedAt.AddTicks(1);
        return _lastUpdatedAt;
    }

    private List<(string Path, DateTimeOffset UpdatedAt)> Entries() => Directory.EnumerateDirectories(DirectoryPath)
        .Where(path => Path.GetFileName(path) is var name && name.Length == 64 && name.All(Uri.IsHexDigit))
        .Select(path => (path, ReadEntry(path)?.UpdatedAt ?? new DateTimeOffset(Directory.GetCreationTimeUtc(path)))).ToList();

    private static Entry? ReadEntry(string path)
    {
        var file = Path.Combine(path, "task.json");
        if (!File.Exists(file)) return null;
        try { return JsonSerializer.Deserialize<Entry>(File.ReadAllBytes(file), JsonOptions); }
        catch (JsonException) { return null; }
    }

    private void Prune(List<(string Path, DateTimeOffset UpdatedAt)> entries)
    {
        foreach (var entry in entries.OrderByDescending(entry => entry.UpdatedAt).ThenBy(entry => entry.Path, StringComparer.Ordinal).Skip(RetentionLimit))
        {
            var target = Path.GetFullPath(entry.Path);
            var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(DirectoryPath)) + Path.DirectorySeparatorChar;
            if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase) || (File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("归档清理路径无效：" + target);
            Directory.Delete(target, recursive: true);
        }
    }

    private static void Write<T>(string directory, string name, T value)
    {
        var path = Path.Combine(directory, name);
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, value, JsonOptions);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temporary, path, overwrite: true);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    private string TaskPath(string jobId)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(jobId);
        return Path.Combine(DirectoryPath, Hash(jobId.ToLowerInvariant()));
    }
    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();

    private sealed class Entry
    {
        public string JobId { get; set; } = "";
        public string ModelId { get; set; } = "";
        public DateTimeOffset SubmittedAt { get; set; }
        public DateTimeOffset ReceivedAt { get; set; }
        public DateTimeOffset UpdatedAt { get; set; }
        public DateTimeOffset? CompletedAt { get; set; }
        public bool? Success { get; set; }
        public bool? Cancelled { get; set; }
        public string? Error { get; set; }
    }
}
