using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using SwitchYard.Capacity;

namespace SwitchYard.CapacityAgent;

/// <summary>持久化保存待回传结果，按服务端地址和代理身份隔离。</summary>
internal sealed class CapacityAgentResultStore
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly object _gate = new();
    public string DirectoryPath { get; }

    public CapacityAgentResultStore(Uri serverUri, string agentId, string? stateDirectory = null)
    {
        var scope = Hash(serverUri.AbsoluteUri.TrimEnd('/') + "\n" + agentId.ToLowerInvariant());
        var root = string.IsNullOrWhiteSpace(stateDirectory) ? Path.Combine(AppContext.BaseDirectory, "data") : Path.GetFullPath(stateDirectory);
        DirectoryPath = Path.Combine(root, "pending-results", scope);
        Directory.CreateDirectory(DirectoryPath);
    }

    public IReadOnlyList<CapacitySolveJobCompletion> Load()
    {
        lock (_gate)
        {
            return LoadJobIds().Select(Load).ToList();
        }
    }

    /// <summary>启动时只恢复任务索引，跳过完整结果，避免所有待回传结果同时驻留内存。</summary>
    public IReadOnlyList<string> LoadJobIds()
    {
        lock (_gate)
            return Directory.EnumerateFiles(DirectoryPath, "*.json").Select(path =>
            {
                using var stream = File.OpenRead(path);
                var metadata = JsonSerializer.Deserialize<ResultMetadata>(stream, JsonOptions)
                    ?? throw new InvalidDataException($"待回传结果为空：{path}");
                ValidateJobId(path, metadata.JobId);
                return metadata.JobId;
            }).ToList();
    }

    public CapacitySolveJobCompletion Load(string jobId)
    {
        lock (_gate)
        {
            var path = PathFor(jobId);
            using var stream = File.OpenRead(path);
            var completion = JsonSerializer.Deserialize<CapacitySolveJobCompletion>(stream, JsonOptions)
                ?? throw new InvalidDataException($"待回传结果为空：{path}");
            ValidateJobId(path, completion.JobId);
            return completion;
        }
    }

    private static void ValidateJobId(string path, string jobId)
    {
        if (string.IsNullOrWhiteSpace(jobId) || Path.GetFileName(path) != Hash(jobId.ToLowerInvariant()) + ".json")
            throw new InvalidDataException($"待回传结果的任务标识无效：{path}");
    }

    private sealed class ResultMetadata { public string JobId { get; set; } = string.Empty; }

    public void Save(CapacitySolveJobCompletion completion)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(completion.JobId);
        lock (_gate)
        {
            var path = PathFor(completion.JobId);
            var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    JsonSerializer.Serialize(stream, completion, JsonOptions);
                    stream.Flush(flushToDisk: true);
                }
                File.Move(temporary, path, overwrite: true);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }
    }

    public void Delete(string jobId) { lock (_gate) File.Delete(PathFor(jobId)); }
    private string PathFor(string jobId) => Path.Combine(DirectoryPath, Hash(jobId.ToLowerInvariant()) + ".json");
    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
}

/// <summary>正常情况下只持有落盘任务 ID；写盘失败时保留内存副本，重试成功后立即放开引用。</summary>
internal sealed class CapacityAgentPendingResult(string jobId, CapacitySolveJobCompletion? unpersisted = null)
{
    public string JobId { get; } = jobId;
    private CapacitySolveJobCompletion? _unpersisted = unpersisted;

    public CapacitySolveJobCompletion Read(CapacityAgentResultStore store)
    {
        if (_unpersisted is not { } completion) return store.Load(JobId);
        store.Save(completion);
        _unpersisted = null;
        return completion;
    }
}
