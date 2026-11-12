using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using SwitchYard.Capacity;

namespace SwitchYard.CapacityAgent;

// 日志先追加到本地再发送；重启后重放时，由服务端根据序号去重。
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
                catch (JsonException) { break; } // 进程崩溃可能导致最后一条追加记录写入不完整。
                if (record == null || string.IsNullOrWhiteSpace(record.JobId) || PathFor(record.JobId) != path) throw new InvalidDataException("本地求解日志任务标识无效。");
                if (!_jobs.TryGetValue(record.JobId, out var pending)) _jobs[record.JobId] = pending = new();
                if (record.Entry.Sequence != pending.Sequence + 1) throw new InvalidDataException("本地求解日志序号不连续。");
                pending.Sequence = record.Entry.Sequence; pending.Entries.Enqueue(record.Entry); valid.Add(line);
            }
            // 继续追加前补齐末尾换行符，最后一次写入中断时也执行此恢复步骤。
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
        lock (_gate)
        {
            var batch = new CapacitySolveLogBatch { JobId = jobId };
            if (!_jobs.TryGetValue(jobId, out var pending)) return batch;
            var length = 0;
            foreach (var entry in pending.Entries)
            {
                if (batch.Entries.Count >= CapacitySolveLogBatch.MaxEntries || length + entry.Text.Length > CapacitySolveLogBatch.MaxTextLength) break;
                batch.Entries.Add(entry);
                length += entry.Text.Length;
            }
            return batch;
        }
    }
    public long LastSequence(string jobId) { lock (_gate) return _jobs.TryGetValue(jobId, out var pending) ? pending.Sequence : 0; }
    public void Acknowledge(string jobId, long sequence)
    {
        lock (_gate) if (_jobs.TryGetValue(jobId, out var pending)) while (pending.Entries.TryPeek(out var entry) && entry.Sequence <= sequence) pending.Entries.Dequeue();
    }
    public bool HasPending(string jobId) { lock (_gate) return _jobs.TryGetValue(jobId, out var pending) && pending.Entries.Count > 0; }
    public void Forget(string jobId) { lock (_gate) { File.Delete(PathFor(jobId)); _jobs.Remove(jobId); } }
    private string PathFor(string jobId) => Path.Combine(DirectoryPath, Hash(jobId.ToLowerInvariant()) + ".jsonl");
    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
}
