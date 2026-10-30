using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using SwitchYard.Capacity;

namespace SwitchYard.CapacityAgent;

// Append locally before transmission. Replaying after restart is deduplicated by Service sequence.
internal sealed class CapacityAgentLogOutbox
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly object _gate = new();
    private readonly Dictionary<string, Pending> _jobs = new(StringComparer.OrdinalIgnoreCase);
    public string DirectoryPath { get; }
    private sealed class Pending { public long Sequence; public Queue<CapacitySolveLogEntry> Entries = new(); }
    private sealed class Record { public string JobId { get; set; } = ""; public CapacitySolveLogEntry Entry { get; set; } = new(); }

    public CapacityAgentLogOutbox(Uri server, string agentId, string? stateDirectory)
    {
        var root = string.IsNullOrWhiteSpace(stateDirectory) ? Path.Combine(AppContext.BaseDirectory, "data") : Path.GetFullPath(stateDirectory);
        DirectoryPath = Path.Combine(root, "pending-logs", Hash(server.AbsoluteUri.TrimEnd('/') + "\n" + agentId.ToLowerInvariant()));
        Directory.CreateDirectory(DirectoryPath);
        foreach (var path in Directory.EnumerateFiles(DirectoryPath, "*.jsonl"))
        {
            var valid = new List<string>();
            foreach (var line in File.ReadLines(path))
            {
                Record? record;
                try { record = JsonSerializer.Deserialize<Record>(line, JsonOptions); }
                catch (JsonException) { break; } // A crash may leave only the final append incomplete.
                if (record == null || string.IsNullOrWhiteSpace(record.JobId) || PathFor(record.JobId) != path) throw new InvalidDataException("本地求解日志任务标识无效。");
                if (!_jobs.TryGetValue(record.JobId, out var pending)) _jobs[record.JobId] = pending = new();
                if (record.Entry.Sequence != pending.Sequence + 1) throw new InvalidDataException("本地求解日志序号不连续。");
                pending.Sequence = record.Entry.Sequence; pending.Entries.Enqueue(record.Entry); valid.Add(line);
            }
            // Restore a newline before further appends, including after a torn final write.
            var recovered = path + ".tmp";
            File.WriteAllText(recovered, string.Join("\n", valid) + (valid.Count > 0 ? "\n" : ""), new UTF8Encoding(false));
            File.Move(recovered, path, overwrite: true);
        }
    }

    public string[] JobIds { get { lock (_gate) return _jobs.Keys.ToArray(); } }
    public void Append(string jobId, string text)
    {
        lock (_gate)
        {
            if (!_jobs.TryGetValue(jobId, out var pending)) _jobs[jobId] = pending = new();
            foreach (var line in text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n'))
            {
                var offset = 0;
                do
                {
                    var count = Math.Min(768, line.Length - offset);
                    if (count > 0 && offset + count < line.Length && char.IsHighSurrogate(line[offset + count - 1])) count--;
                    var entry = new CapacitySolveLogEntry { Sequence = pending.Sequence + 1, Timestamp = DateTimeOffset.UtcNow, Text = line.Substring(offset, count) };
                    File.AppendAllText(PathFor(jobId), JsonSerializer.Serialize(new Record { JobId = jobId, Entry = entry }, JsonOptions) + "\n", new UTF8Encoding(false));
                    pending.Sequence = entry.Sequence; pending.Entries.Enqueue(entry); offset += count;
                } while (offset < line.Length);
            }
        }
    }
    public CapacitySolveLogBatch ReadBatch(string jobId)
    {
        lock (_gate) return new() { JobId = jobId, Entries = _jobs.TryGetValue(jobId, out var pending) ? pending.Entries.Take(4).ToList() : new() };
    }
    public void Acknowledge(string jobId, long sequence)
    {
        lock (_gate) if (_jobs.TryGetValue(jobId, out var pending)) while (pending.Entries.TryPeek(out var entry) && entry.Sequence <= sequence) pending.Entries.Dequeue();
    }
    public bool HasPending(string jobId) { lock (_gate) return _jobs.TryGetValue(jobId, out var pending) && pending.Entries.Count > 0; }
    public void Forget(string jobId) { lock (_gate) { File.Delete(PathFor(jobId)); _jobs.Remove(jobId); } }
    private string PathFor(string jobId) => Path.Combine(DirectoryPath, Hash(jobId.ToLowerInvariant()) + ".jsonl");
    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
}
