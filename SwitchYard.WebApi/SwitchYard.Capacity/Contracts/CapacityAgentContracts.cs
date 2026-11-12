using System.Text.Json;
using System.Text.Json.Serialization;

namespace SwitchYard.Capacity;

public static class CapacityAgentProtocol
{
    public const string ClientTypeClaim = "switchyard_client_type";
    public const string CapacityAgentClientType = "capacity-agent";
    public const string StationCapacityModelId = "station-capacity-v1";
}

public sealed class CapacityAgentAuthenticationRequest
{
    public string Username { get; set; } = string.Empty;
    public string Password { get; set; } = string.Empty;
}

public sealed class CapacityAgentAuthenticationResponse
{
    public string Token { get; set; } = string.Empty;
    public string TokenType { get; set; } = "Bearer";
    public int ExpiresIn { get; set; }
    public string Username { get; set; } = string.Empty;
    public bool IsAdministrator { get; set; }
}

public sealed class CapacityModelDescriptor
{
    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Version { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
}

public sealed class CapacityAgentInfo
{
    public string AgentId { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Username { get; set; } = string.Empty;
    public bool IsConnected { get; set; }
    public bool IsBusy { get; set; }
    public bool IsAvailable { get; set; }
    public bool CanUse { get; set; }
    public DateTimeOffset ConnectedAt { get; set; }
    public DateTimeOffset LastSeenAt { get; set; }
    public List<CapacityModelDescriptor> Models { get; set; } = new();
    public CapacityAgentResourceStatus Resources { get; set; } = new();
}

public sealed class CapacityAgentRegistration
{
    public string AgentId { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public List<CapacityModelDescriptor> Models { get; set; } = new();
    public List<string> ActiveJobIds { get; set; } = new();
    public CapacityAgentResourceStatus Resources { get; set; } = new();
    public CapacityAgentAccessPolicy AccessPolicy { get; set; } = new();
}

public sealed class CapacityAgentAccessPolicy
{
    public bool AllowAllUsers { get; set; }
    public List<string> AllowedUsers { get; set; } = new();
}

public sealed class CapacityAgentResourceStatus
{
    public int MaxConcurrentJobs { get; set; } = 1;
    public int ActiveJobCount { get; set; }
    public int AvailableJobSlots { get; set; } = 1;
    /// <summary>服务端按并发上限和 CPU 配额计算的限制因素；并列最小值全部返回，内存不参与准入。</summary>
    public List<string> JobSlotLimitingFactors { get; set; } = new();
    public int LogicalCpuCores { get; set; } = 1;
    public int CpuCoresPerJob { get; set; } = 1;
    public int AllocatedCpuCores { get; set; }
    public double CpuUsagePercent { get; set; }
    /// <summary>每任务的求解器运行时内存上限；不用于限制提交或预留物理内存。</summary>
    public long MemoryLimitBytesPerJob { get; set; }
    public long AllocatedMemoryBytes { get; set; }
    /// <summary>本次系统采样的物理总内存；0 表示采样不可用，不是 GC 堆预算。</summary>
    public long TotalMemoryBytes { get; set; }
    /// <summary>同次采样的总内存减系统可用内存；不含系统可回收缓存。</summary>
    public long MemoryLoadBytes { get; set; }
    public long ProcessWorkingSetBytes { get; set; }
    public double MemoryUsagePercent { get; set; }
    public DateTimeOffset CollectedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class CapacityTaskResourceLimits
{
    public int CpuCoreCount { get; set; } = 1;
    public long MemoryLimitBytes { get; set; }
}

public sealed class CapacitySolveJobRequest
{
    public string? Name { get; set; }
    public string? InstanceId { get; set; }
    public string AgentId { get; set; } = string.Empty;
    public string ModelId { get; set; } = CapacityAgentProtocol.StationCapacityModelId;
    public JsonElement Input { get; set; }
}

public sealed class CapacitySolveDraftRequest
{
    public string InstanceId { get; set; } = string.Empty;
    public string? Name { get; set; }
    public string AgentId { get; set; } = string.Empty;
    public string ModelId { get; set; } = string.Empty;
    public string? StationSchemeId { get; set; }
    public string? OperationPlanId { get; set; }
    public JsonElement? Input { get; set; }
    public long Revision { get; set; }
    public StationCapacitySolveSettings? Settings { get; set; }
}

public sealed class CapacitySolveStartRequest
{
    public long Revision { get; set; }
}

public sealed class StationCapacityInputRequest
{
    public string InstanceId { get; set; } = string.Empty;
    public string StationSchemeId { get; set; } = string.Empty;
    public string OperationPlanId { get; set; } = string.Empty;
}

public sealed class CapacitySolveCommand
{
    public bool RequiresAcknowledgement { get; set; }
    public string JobId { get; set; } = string.Empty;
    public string ModelId { get; set; } = string.Empty;
    public JsonElement Input { get; set; }
    public DateTimeOffset SubmittedAt { get; set; }
    public CapacityTaskResourceLimits Resources { get; set; } = new();
}

public sealed class CapacitySolveJobProgress
{
    public string JobId { get; set; } = string.Empty;
    public int Percent { get; set; }
    public string Message { get; set; } = string.Empty;
}

public sealed class CapacitySolveLogEntry
{
    public long Sequence { get; set; }
    public DateTimeOffset Timestamp { get; set; }
    public string Text { get; set; } = string.Empty;
}

public sealed class CapacitySolveLogBatch
{
    public const int MaxEntries = 512;
    public const int MaxTextLength = 128 * 1024;
    public string JobId { get; set; } = string.Empty;
    public List<CapacitySolveLogEntry> Entries { get; set; } = new();
}

public sealed class CapacitySolveLogPage
{
    public List<CapacitySolveLogEntry> Entries { get; set; } = new();
    public long NextSequence { get; set; }
    public bool HasMore { get; set; }
    public bool IsComplete { get; set; }
}

public sealed class CapacitySolveJobCompletion
{
    public string JobId { get; set; } = string.Empty;
    public bool Success { get; set; }
    public bool Cancelled { get; set; }
    public long? FinalLogSequence { get; set; }
    public string? Error { get; set; }
    public JsonElement? Result { get; set; }
}

public sealed class CapacitySolveJob
{
    public long? FinalLogSequence { get; set; }
    public bool RequiresAcknowledgement { get; set; }
    public DateTimeOffset? AcceptedAt { get; set; }
    public bool? AgentConnected { get; set; }
    public DateTimeOffset? AgentLastSeenAt { get; set; }
    public string Name { get; set; } = string.Empty;
    public DateTimeOffset CreatedAt { get; set; }
    public long Revision { get; set; } = 1;
    public StationCapacitySolveSettings? Settings { get; set; }
    public string JobId { get; set; } = string.Empty;
    public string AgentId { get; set; } = string.Empty;
    public string AgentName { get; set; } = string.Empty;
    public string ModelId { get; set; } = string.Empty;
    public string RequestedBy { get; set; } = string.Empty;
    public string Status { get; set; } = "queued";
    public int Progress { get; set; }
    public string ProgressMessage { get; set; } = string.Empty;
    public DateTimeOffset SubmittedAt { get; set; }
    public DateTimeOffset? StartedAt { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
    public string? Error { get; set; }
    public List<string> Warnings { get; set; } = new();
    public JsonElement? Result { get; set; }
    public string? PresetId { get; set; }
    public string? PresetName { get; set; }
    public string? SourceOperationPlanId { get; set; }
    public string? ResultOperationPlanId { get; set; }
    public string? ResultOperationPlanName { get; set; }
    public string? InstanceId { get; set; }
    public string? StationSchemeId { get; set; }
    public string? RetryOfJobId { get; set; }
}

public sealed class CapacitySolvePreset
{
    public string PresetId { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string AgentId { get; set; } = string.Empty;
    public string ModelId { get; set; } = CapacityAgentProtocol.StationCapacityModelId;
    public StationCapacitySolveSettings Settings { get; set; } = new();
    public DateTime? CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
}

public sealed class CapacitySolvePresetSaveRequest
{
    public string? PresetId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string AgentId { get; set; } = string.Empty;
    public string ModelId { get; set; } = CapacityAgentProtocol.StationCapacityModelId;
    public StationCapacitySolveSettings Settings { get; set; } = new();
}

public sealed class SaturatedPlanSolveRequest
{
    public string PresetId { get; set; } = string.Empty;
    public string InstanceId { get; set; } = string.Empty;
    public string StationSchemeId { get; set; } = string.Empty;
    public string OperationPlanId { get; set; } = string.Empty;
}

public sealed class StationCapacitySolveInput
{
    public string InstanceId { get; set; } = string.Empty;
    public string StationSchemeId { get; set; } = string.Empty;
    public string OperationPlanId { get; set; } = string.Empty;
    public double HorizonSeconds { get; set; } = 86_400;
    public string MinimumModelVersion { get; set; } = string.Empty;
    public StationCapacitySolveSettings Settings { get; set; } = new();
    public StationCapacityLayoutInput StationLayout { get; set; } = new();
    public List<StationCapacityOperationProcessInput> OperationProcesses { get; set; } = new();
    public List<StationCapacityRouteInput> Routes { get; set; } = new();
    public List<StationCapacityRouteOccupationInput> RouteOccupations { get; set; } = new();
    public List<StationCapacityTrainInput> Trains { get; set; } = new();
}

public sealed class StationCapacitySolveSettings
{
    public int LeftShiftToleranceSeconds { get; set; } = 50_400;
    public int RightShiftToleranceSeconds { get; set; } = 50_400;
    public int TimeLimitSeconds { get; set; } = 3_600;
    public int ThreadCount { get; set; } = 12;
    public string Objective { get; set; } = "min-end-time";
}

public sealed class StationCapacityRouteInput
{
    public string Id { get; set; } = string.Empty;
    public List<string> CellIds { get; set; } = new();
    public List<string> Tags { get; set; } = new();
}

public sealed class StationCapacityRouteOccupationInput
{
    public string CalculationParameterSetId { get; set; } = "";

    public string RouteId { get; set; } = string.Empty;
    public string TrainTypeId { get; set; } = string.Empty;
    public string CellId { get; set; } = string.Empty;
    public double StartOccupationShiftSeconds { get; set; }
    public double EndOccupationShiftSeconds { get; set; }
}

public sealed class StationCapacityTrainInput
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TrainNumber { get; set; }

    public string CalculationParameterSetId { get; set; } = "";

    public string Id { get; set; } = string.Empty;
    public string TrainType { get; set; } = string.Empty;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? OperationProcessId { get; set; }
    /// <summary>还原过程事件时刻的基准；求解时仍允许按提前容差移至该基准之前。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? ProcessOriginSeconds { get; set; }
    public List<StationCapacityMovementInput> Movements { get; set; } = new();

    // Runtime solver projection, rebuilt from OperationProcessId for new inputs.
    [JsonIgnore]
    public StationCapacityProcessInput? ProcessConstraints { get; set; }

    // Read persisted jobs from the old protocol without writing the nested graph again.
    [JsonPropertyName("processConstraints")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public StationCapacityProcessInput? LegacyProcessConstraints
    {
        get => null;
        set => ProcessConstraints = value;
    }
}

public sealed class StationCapacityProcessInput
{
    /// <summary>过程参考时刻，仅用于换算固定相对时刻，不作为事件变量下界。</summary>
    public double OriginSeconds { get; set; }
    public List<StationCapacityEventInput> Events { get; set; } = new();
    public List<StationCapacityPrecedenceInput> Precedences { get; set; } = new();
    public List<StationCapacityAnchorInput> Anchors { get; set; } = new();
}

public sealed class StationCapacityAnchorInput
{
    public string Id { get; set; } = string.Empty;
    public List<string> RouteIds { get; set; } = new();
    public string? MovementId { get; set; }
}

public sealed class StationCapacityAnchorChoiceInput
{
    public string AnchorId { get; set; } = string.Empty;
    public string RouteId { get; set; } = string.Empty;
}

public sealed class StationCapacityEventInput
{
    public string Id { get; set; } = string.Empty;
    public double? FixedTimeSeconds { get; set; }
    // Standalone events without a fixed time have no original movement time window.
    public double? OriginalTimeSeconds { get; set; }
    public List<string> LocationIds { get; set; } = new();
    public Dictionary<string, StationCapacityAnchorChoiceInput> AnchorChoicesByLocation { get; set; } = new(StringComparer.Ordinal);
}

public sealed class StationCapacityPrecedenceInput
{
    public string LeadingEventId { get; set; } = string.Empty;
    public string FollowingEventId { get; set; } = string.Empty;
    public double IntervalSeconds { get; set; }
    public bool IsExact { get; set; }
}

public sealed class StationCapacityMovementInput
{
    public string Id { get; set; } = string.Empty;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActivityId { get; set; }
    public string Name { get; set; } = string.Empty;
    public int Sequence { get; set; }
    /// <summary>初始作业计划实际使用的进路；旧输入可省略，固定进路求解器仅在候选唯一时推断。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? OriginalRouteId { get; set; }
    public List<string> CandidateRouteIds { get; set; } = new();
    public List<string> RequiredRouteTags { get; set; } = new();
    public List<StationCapacityRouteOccupationInput> CellOccupationOverrides { get; set; } = new();
    public double OriginalStartSeconds { get; set; }
    public double OriginalEndSeconds { get; set; }
    public double MinDurationSeconds { get; set; }
    public double MaxDurationSeconds { get; set; } = 86_400;
    public string? StartEventId { get; set; }
    public string? EndEventId { get; set; }
    public Dictionary<string, List<StationCapacityLocationInput>> StartLocationsByRoute { get; set; } = new(StringComparer.Ordinal);
    public Dictionary<string, List<StationCapacityLocationInput>> EndLocationsByRoute { get; set; } = new(StringComparer.Ordinal);

    // Read saved jobs using the previous names; new JSON only emits the object-based names.
    [JsonPropertyName("startLocationIdsByRoute")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, List<StationCapacityLocationInput>>? LegacyStartLocationIdsByRoute
    {
        get => null;
        set { if (value is not null) StartLocationsByRoute = value; }
    }

    [JsonPropertyName("endLocationIdsByRoute")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, List<StationCapacityLocationInput>>? LegacyEndLocationIdsByRoute
    {
        get => null;
        set { if (value is not null) EndLocationsByRoute = value; }
    }
}

public sealed class StationCapacitySolveResult
{
    public string ModelId { get; set; } = CapacityAgentProtocol.StationCapacityModelId;
    public string Solver { get; set; } = string.Empty;
    public string Status { get; set; } = string.Empty;
    public bool HasSolution { get; set; }
    public double ObjectiveValue { get; set; }
    public double BestBound { get; set; }
    public double MipGap { get; set; }
    public double SolveTimeSeconds { get; set; }
    public int TrainCount { get; set; }
    public double TotalOccupationTimeSeconds { get; set; }
    public double CapacityValue { get; set; }
    public DateTimeOffset CompletedAt { get; set; }
    /// <summary>求解结果的提示信息；允许返回计划时仍保留未满足的软约束说明。</summary>
    public List<string> Warnings { get; set; } = new();
    public List<StationCapacityTrainResult> Trains { get; set; } = new();
}

public sealed class StationCapacityTrainResult
{
    public string CalculationParameterSetId { get; set; } = "";

    public string Id { get; set; } = string.Empty;
    public string TrainType { get; set; } = string.Empty;
    public List<StationCapacityMovementResult> Movements { get; set; } = new();
    public Dictionary<string, double> EventTimes { get; set; } = new(StringComparer.Ordinal);
}

public sealed class StationCapacityMovementResult
{
    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string RouteId { get; set; } = string.Empty;
    public double StartSeconds { get; set; }
    public double EndSeconds { get; set; }
    public string StartTime { get; set; } = string.Empty;
    public string EndTime { get; set; } = string.Empty;
    public List<StationCapacityCellOccupationResult> CellOccupations { get; set; } = new();
}

public sealed class StationCapacityCellOccupationResult
{
    public string CellId { get; set; } = string.Empty;
    public double StartSeconds { get; set; }
    public double EndSeconds { get; set; }
    public string StartTime { get; set; } = string.Empty;
    public string EndTime { get; set; } = string.Empty;
}
