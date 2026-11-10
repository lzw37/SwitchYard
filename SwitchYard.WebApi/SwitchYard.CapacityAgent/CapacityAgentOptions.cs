using System.Text.Json;
using System.Text.Json.Serialization;
using SwitchYard.Capacity;
using SwitchYard.CapacitySolver;

namespace SwitchYard.CapacityAgent;

/// <summary>
/// 从 JSON 文件加载的代理运行配置，定义代理名称、任务并发、单任务资源、上报间隔和共享访问策略。
/// </summary>
internal sealed class CapacityAgentOptions
{
    /// <summary>
    /// 一 MiB 对应的字节数，即 1024 的平方，用于将单任务内存配置换算为字节。
    /// </summary>
    private const long Megabyte = 1024L * 1024L;
    /// <summary>
    /// 读取代理配置的 Web 默认 JSON 选项，额外允许尾随逗号并跳过注释。
    /// </summary>
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        AllowTrailingCommas = true,
        ReadCommentHandling = JsonCommentHandling.Skip
    };

    /// <summary>
    /// 向服务端显示的代理名称；默认为空，启动时使用当前操作系统用户名。
    /// </summary>
    public string AgentName { get; set; } = string.Empty;
    /// <summary>本地结果队列及 JSON 归档根目录；空值使用程序目录下的 data。</summary>
    public string StateDirectory { get; set; } = string.Empty;
    /// <summary>按求解模型 ID 分别保存参数；未配置的模型独立使用默认参数。</summary>
    public Dictionary<string, CapacityAgentSolverOptions> Solvers { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>识别旧版全局求解参数，启动时提示迁移，避免静默忽略用户设置。</summary>
    [JsonExtensionData]
    public Dictionary<string, JsonElement> AdditionalOptions { get; set; } = new();
    /// <summary>
    /// 代理同时执行的任务数量上限，默认为 2，允许范围为 1 至 128。
    /// </summary>
    public int MaxConcurrentJobs { get; set; } = 2;
    /// <summary>
    /// 每个任务默认分配及最多可请求的 CPU 核数，默认为 2，允许范围为 1 至 128。
    /// </summary>
    public int CpuCoresPerJob { get; set; } = 2;
    /// <summary>
    /// 每个任务传给 SCIP 的内部内存限制，单位为 MiB，默认为 2048，允许范围为 256 至 1048576；不限制代理进程工作集。
    /// </summary>
    public int MemoryLimitMbPerJob { get; set; } = 2048;
    /// <summary>
    /// 周期性上报代理资源状态的间隔秒数，默认为 2，允许范围为 1 至 60。
    /// </summary>
    public int StatusReportIntervalSeconds { get; set; } = 2;
    /// <summary>建立 SignalR 连接的超时秒数，默认为 30，允许范围为 1 至 300。</summary>
    public int ConnectionTimeoutSeconds { get; set; } = 30;
    /// <summary>等待 Hub 方法确认的超时秒数，默认为 30，允许范围为 1 至 300。</summary>
    public int HubInvocationTimeoutSeconds { get; set; } = 30;
    /// <summary>连接失败后再次尝试的间隔秒数，默认为 5，允许范围为 1 至 60。</summary>
    public int ReconnectIntervalSeconds { get; set; } = 5;
    /// <summary>
    /// 是否允许所有已登录用户使用代理；默认关闭，仅管理员身份启动的代理可使此配置生效。
    /// </summary>
    public bool AllowAllUsers { get; set; }
    /// <summary>
    /// 允许使用代理的额外用户名白名单，默认为空；仅管理员身份启动时生效，加载后去空白并忽略大小写去重。
    /// </summary>
    public List<string> AllowedUsers { get; set; } = new();

    /// <summary>
    /// 由单任务内存配置换算得到的字节数上限，按每 MiB 等于 1024 的平方字节计算。
    /// </summary>
    public long MemoryLimitBytesPerJob => MemoryLimitMbPerJob * Megabyte;

    /// <summary>只读取指定模型的参数，其他模型的配置不参与回退。</summary>
    public CapacityAgentSolverOptions GetSolverOptions(string modelId) =>
        Solvers.FirstOrDefault(pair => string.Equals(pair.Key, modelId, StringComparison.OrdinalIgnoreCase)).Value
        ?? new CapacityAgentSolverOptions();

    /// <summary>注册模型时使用各自的后端，与任务派发和工作进程保持一致。</summary>
    public CapacitySolverRegistry CreateSolverRegistry() => new(
    [
        new MIPCapacitySolver(GetSolverOptions(CapacityAgentProtocol.StationCapacityModelId).SolverBackend),
        new FastCapacitySolver(),
        new ComplexMIPCapacitySolver(GetSolverOptions(ComplexMIPCapacitySolver.ModelId).SolverBackend),
        new TrainByTrainMIPCapacitySolver(GetSolverOptions(TrainByTrainMIPCapacitySolver.ModelId).SolverBackend)
    ]);

    /// <summary>
    /// 读取支持注释和尾随逗号的 JSON 配置，校验后返回代理运行选项。
    /// </summary>
    /// <param name="path">配置文件路径，也用于定位读取或校验错误。</param>
    /// <returns>通过校验且已清理用户白名单的代理配置。</returns>
    public static CapacityAgentOptions Load(string path)
    {
        if (!File.Exists(path))
        {
            throw new FileNotFoundException($"CapacityAgent 配置文件不存在：{path}", path);
        }

        var options = JsonSerializer.Deserialize<CapacityAgentOptions>(File.ReadAllText(path), JsonOptions)
            ?? throw new InvalidOperationException($"CapacityAgent 配置文件为空：{path}");
        options.Validate(path);
        return options;
    }

    /// <summary>
    /// 校验资源配额、上报及连接策略的范围，并去除用户白名单中的空项、首尾空白及重复项。
    /// </summary>
    /// <param name="path">写入校验异常信息的配置文件路径。</param>
    /// <exception cref="InvalidOperationException">配置数值或白名单长度超出允许范围。</exception>
    private void Validate(string path)
    {
        foreach (var name in AdditionalOptions.Keys)
            if (name.Equals("solverBackend", StringComparison.OrdinalIgnoreCase) || name.Equals("gapTolerance", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException($"{path} 中 {name} 已改为按模型配置，请移入 solvers[模型ID]，例如 solvers[\"{CapacityAgentProtocol.StationCapacityModelId}\"].{name}。");

        if (Solvers is null) throw new InvalidOperationException($"{path} 中 solvers 必须为按模型 ID 索引的对象。");
        var knownIds = new CapacitySolverRegistry().Descriptors.Select(model => model.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var normalized = new Dictionary<string, CapacityAgentSolverOptions>(StringComparer.OrdinalIgnoreCase);
        foreach (var (modelId, settings) in Solvers)
        {
            if (string.IsNullOrWhiteSpace(modelId) || !knownIds.Contains(modelId))
                throw new InvalidOperationException($"{path} 中 solvers[{modelId}] 不是已注册的求解模型 ID。");
            if (settings is null) throw new InvalidOperationException($"{path} 中 solvers[{modelId}] 的参数不能为空。");
            if (!normalized.TryAdd(modelId, settings))
                throw new InvalidOperationException($"{path} 中 solvers[{modelId}] 重复配置了同一求解器。");
            settings.Validate($"{path} 中 solvers[{modelId}]");
        }
        Solvers = normalized;

        if (MaxConcurrentJobs is < 1 or > 128)
        {
            throw new InvalidOperationException($"{path} 中 maxConcurrentJobs 必须在 1 到 128 之间。");
        }

        if (CpuCoresPerJob is < 1 or > 128)
        {
            throw new InvalidOperationException($"{path} 中 cpuCoresPerJob 必须在 1 到 128 之间。");
        }

        if (MemoryLimitMbPerJob is < 256 or > 1_048_576)
        {
            throw new InvalidOperationException($"{path} 中 memoryLimitMbPerJob 必须在 256 到 1048576 之间。");
        }

        if (StatusReportIntervalSeconds is < 1 or > 60)
        {
            throw new InvalidOperationException($"{path} 中 statusReportIntervalSeconds 必须在 1 到 60 之间。");
        }

        if (ConnectionTimeoutSeconds is < 1 or > 300)
            throw new InvalidOperationException($"{path} 中 connectionTimeoutSeconds 必须在 1 到 300 之间。");
        if (HubInvocationTimeoutSeconds is < 1 or > 300)
            throw new InvalidOperationException($"{path} 中 hubInvocationTimeoutSeconds 必须在 1 到 300 之间。");
        if (ReconnectIntervalSeconds is < 1 or > 60)
            throw new InvalidOperationException($"{path} 中 reconnectIntervalSeconds 必须在 1 到 60 之间。");

        AllowedUsers = (AllowedUsers ?? new List<string>())
            .Where(username => !string.IsNullOrWhiteSpace(username))
            .Select(username => username.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (AllowedUsers.Count > 500 || AllowedUsers.Any(username => username.Length > 100))
        {
            throw new InvalidOperationException($"{path} 中 allowedUsers 最多包含 500 个用户名，且每项不能超过 100 个字符。");
        }
    }
}

/// <summary>单个 MIP 模型的参数；模型之间不共享可变配置或隐式继承。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed class CapacityAgentSolverOptions
{
    /// <summary>当前模型使用的 OR-Tools 后端，默认 SCIP。</summary>
    public string SolverBackend { get; set; } = CapacitySolverBackend.Default;
    /// <summary>当前模型的相对最优性间隙，默认 0.01（1%）。</summary>
    public double GapTolerance { get; set; } = CapacitySolverExecutionContext.DefaultGapTolerance;

    public void Validate(string path)
    {
        try { SolverBackend = CapacitySolverBackend.Normalize(SolverBackend); }
        catch (InvalidOperationException exception) { throw new InvalidOperationException($"{path}.{exception.Message}", exception); }
        if (!double.IsFinite(GapTolerance) || GapTolerance is < 0 or > 1)
            throw new InvalidOperationException($"{path}.gapTolerance 必须为 0 到 1 之间的有限数值，例如 0.01 表示 1%。");
    }
}
