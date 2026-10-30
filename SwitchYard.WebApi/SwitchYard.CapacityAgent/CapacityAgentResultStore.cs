using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using SwitchYard.Capacity;

namespace SwitchYard.CapacityAgent;

/// <summary>Durable result outbox, isolated by Service address and Agent identity.</summary>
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
            return Directory.EnumerateFiles(DirectoryPath, "*.json").Select(path =>
            {
                var completion = JsonSerializer.Deserialize<CapacitySolveJobCompletion>(File.ReadAllBytes(path), JsonOptions)
                    ?? throw new InvalidDataException($"待回传结果为空：{path}");
                if (string.IsNullOrWhiteSpace(completion.JobId) || Path.GetFileName(path) != Hash(completion.JobId.ToLowerInvariant()) + ".json")
                    throw new InvalidDataException($"待回传结果的任务标识无效：{path}");
                return completion;
            }).ToList();
        }
    }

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
