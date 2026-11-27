using System.Globalization;
using System.Text;
using SwitchYard.Service.Models;
using YamlDotNet.Core;
using YamlDotNet.RepresentationModel;

namespace SwitchYard.Service.Services;

/// <summary>Retrieves published, global Markdown guidance from the application's bundled library.</summary>
public sealed class ProcessAgentMemoryLibrary
{
    private const int BodyBudget = 6000;
    private readonly string root;

    public ProcessAgentMemoryLibrary() : this(Path.Combine(AppContext.BaseDirectory, "ProcessAgentMemory")) { }

    public ProcessAgentMemoryLibrary(string root) => this.root = Path.GetFullPath(root);

    public IReadOnlyList<ProcessAgentMemory> Retrieve(
        string description, IReadOnlyList<string> answers, string? stationType)
    {
        string query = string.Join('\n', answers.Prepend(description));
        List<(int Score, ProcessAgentMemory Memory)> candidates = [];
        foreach (string kind in new[] { "procedural", "semantic" })
        {
            var directory = new DirectoryInfo(Path.Combine(root, kind));
            if (!directory.Exists)
                throw new DirectoryNotFoundException($"作业编排记忆库缺少 {kind} 目录。");
            if (directory.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;

            foreach (var file in directory.EnumerateFiles("*.md", SearchOption.TopDirectoryOnly))
            {
                if (file.Attributes.HasFlag(FileAttributes.ReparsePoint) || file.Length > 64 * 1024) continue;
                if (Match(file, kind, query, stationType) is { } match)
                    candidates.Add(match);
            }
        }

        var remaining = new Dictionary<string, int> { ["procedural"] = 2, ["semantic"] = 3 };
        var result = new List<ProcessAgentMemory>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        int characters = BodyBudget;
        foreach (var candidate in candidates.OrderByDescending(c => c.Score).ThenBy(c => c.Memory.Id, StringComparer.Ordinal))
        {
            var memory = candidate.Memory;
            if (!ids.Add(memory.Id))
                throw new InvalidDataException($"作业编排记忆库含重复的已启用条目 {memory.Id}。请仅保留当前修订。");
            if (remaining[memory.Kind] == 0 || memory.Body.Length > characters) continue;
            result.Add(memory);
            characters -= memory.Body.Length;
            remaining[memory.Kind]--;
        }
        return result;
    }

    private static (int, ProcessAgentMemory)? Match(FileInfo file, string kind, string query, string? stationType)
    {
        using var reader = file.OpenText();
        if (reader.ReadLine() != "---") return null;
        var header = new StringBuilder();
        string? line;
        while ((line = reader.ReadLine()) is not null && line != "---")
            header.AppendLine(line);
        if (line is null)
            throw new InvalidDataException($"记忆文件 {file.Name} 的 YAML 头部缺少结束标记。");

        var yaml = new YamlStream();
        try
        {
            yaml.Load(new StringReader(header.ToString()));
        }
        catch (YamlException exception)
        {
            throw new InvalidDataException($"记忆文件 {file.Name} 的 YAML 头部无效。", exception);
        }
        if (yaml.Documents.Count != 1 || yaml.Documents[0].RootNode is not YamlMappingNode meta ||
            Scalar(meta, "schema") != "switchyard.process-memory/v1" || Scalar(meta, "kind") != kind ||
            Scalar(meta, "status") != "active" || Child(meta, "scope") is not YamlMappingNode scope ||
            scope.Children.Count != 1 || Scalar(scope, "level") != "global")
            return null;

        // Unknown applicability conditions must never be interpreted as unconditional guidance.
        if (Child(meta, "appliesTo") is { } appliesTo &&
            (appliesTo is not YamlMappingNode conditions || conditions.Children.Count != 1 ||
             Scalar(conditions, "stationType") is not { Length: > 0 } required || required != stationType))
            return null;

        var id = Scalar(meta, "id");
        if (string.IsNullOrWhiteSpace(id) || !int.TryParse(Scalar(meta, "revision"), out int revision) ||
            revision < 1 || Child(meta, "keywords") is not YamlSequenceNode keywords)
            return null;

        int score = keywords.Children.OfType<YamlScalarNode>()
            .Select(keyword => keyword.Value?.Trim())
            .OfType<string>()
            .Where(keyword => keyword.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Count(keyword => query.Contains(keyword, StringComparison.OrdinalIgnoreCase));
        if (score == 0) return null;
        string body = reader.ReadToEnd().Trim();
        return body.Length == 0 ? null : (score, new ProcessAgentMemory(id, revision, kind, body,
            ReadStopoverDefaults(meta, kind, file.Name)));
    }

    private static ProcessAgentStopoverDefaults? ReadStopoverDefaults(YamlMappingNode meta, string kind, string filename)
    {
        if (Child(meta, "stopoverDefaults") is not { } node) return null;
        if (kind != "semantic" || node is not YamlMappingNode defaults ||
            Scalar(defaults, "trackNamePattern")?.Trim() is not { Length: > 0 } pattern)
            throw new InvalidDataException($"记忆文件 {filename} 的 stopoverDefaults 需要有效的停留时长范围和股道名称匹配式。");
        foreach (var key in defaults.Children.Keys)
            if (key is not YamlScalarNode { Value: "minDwellMinutes" or "maxDwellMinutes" or "trackNamePattern" or
                    "minTurnaroundMinutes" or "maxTurnaroundMinutes" or "minDepotMinutes" or "maxDepotMinutes" })
                throw new InvalidDataException($"记忆文件 {filename} 的 stopoverDefaults 包含未知字段 {key}。");

        var standard = ProcessAgentStopoverDefaults.Standard;
        var dwell = Range("minDwellMinutes", "maxDwellMinutes");
        var turnaround = Range("minTurnaroundMinutes", "maxTurnaroundMinutes", (standard.MinTurnaroundMinutes, standard.MaxTurnaroundMinutes));
        var depot = Range("minDepotMinutes", "maxDepotMinutes", (standard.MinDepotMinutes, standard.MaxDepotMinutes));
        var rule = new ProcessAgentStopoverDefaults(dwell.Min, dwell.Max, pattern, turnaround.Min, turnaround.Max, depot.Min, depot.Max);

        (double Min, double Max) Range(string minKey, string maxKey, (double Min, double Max)? fallback = null)
        {
            if (fallback.HasValue && Child(defaults, minKey) == null && Child(defaults, maxKey) == null)
                return fallback.Value; // Older cards only published stopping-through times.
            if (!double.TryParse(Scalar(defaults, minKey), NumberStyles.Float, CultureInfo.InvariantCulture, out var min) ||
                !double.TryParse(Scalar(defaults, maxKey), NumberStyles.Float, CultureInfo.InvariantCulture, out var max) ||
                !double.IsFinite(min) || !double.IsFinite(max) || min < 0 || max < min)
                throw new InvalidDataException($"记忆文件 {filename} 的 {minKey} 和 {maxKey} 需要有效的分钟范围。");
            return (min, max);
        }

        try
        {
            if (rule.MatchesTrackName(""))
                throw new InvalidDataException($"记忆文件 {filename} 的 trackNamePattern 不能匹配空名称。");
        }
        catch (Exception exception) when (exception is ArgumentException or NotSupportedException)
        {
            throw new InvalidDataException($"记忆文件 {filename} 的 trackNamePattern 含无效的非回溯正则表达式。", exception);
        }
        return rule;
    }

    private static YamlNode? Child(YamlMappingNode map, string key) =>
        map.Children.TryGetValue(new YamlScalarNode(key), out var node) ? node : null;

    private static string? Scalar(YamlMappingNode map, string key) => (Child(map, key) as YamlScalarNode)?.Value;
}
