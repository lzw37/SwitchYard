using System.Collections.Concurrent;
using System.Globalization;
using SwitchYard.Service.Utils;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR;
using SwitchYard.Capacity;
using SwitchYard.Service.Hubs;

namespace SwitchYard.Service.Services;

public sealed class CapacitySolveJobService
{
    private readonly CapacityAgentRegistry _agents;
    private readonly SnowflakeIdGenerator _ids;
    private readonly IHubContext<CapacityAgentHub> _hubContext;
    private readonly SaturatedOperationPlanService _saturatedPlans;
    private readonly CapacitySolveJobStore _store;
    private readonly ILogger<CapacitySolveJobService> _logger;
    private readonly ConcurrentDictionary<string, StoredCapacitySolveJob> _jobs = new(StringComparer.OrdinalIgnoreCase);

    public CapacitySolveJobService(
        CapacityAgentRegistry agents,
        IHubContext<CapacityAgentHub> hubContext,
        SaturatedOperationPlanService saturatedPlans,
        CapacitySolveJobStore store,
        ILogger<CapacitySolveJobService> logger,
        SnowflakeIdGenerator ids)
    {
        _agents = agents;
        _ids = ids;
        _hubContext = hubContext;
        _saturatedPlans = saturatedPlans;
        _store = store;
        _logger = logger;
        foreach (var record in store.Load())
        {
            record.Job.CreatedAt = record.Job.CreatedAt == default ? record.Job.SubmittedAt : record.Job.CreatedAt;
            if (string.IsNullOrWhiteSpace(record.Job.Name)) record.Job.Name = DefaultName(record.Job.CreatedAt == default ? DateTimeOffset.UtcNow : record.Job.CreatedAt);
            record.Job.Settings = CapacitySolvePresetService.NormalizeSettings(record.Job.Settings ?? ReadSettings(record.Request.Input));
            if (record.Job.Status == "draft") record.Request.Input = ApplySettings(record.Request.Input, record.Job.Settings);
            record.Request.Name = record.Job.Name;
            record.Job.InstanceId = ProjectInstanceId(record);
            record.Request.InstanceId = record.Job.InstanceId;
            _jobs[record.Job.JobId] = record;
        }
    }

    private static string DefaultName(DateTimeOffset createdAt) => "求解任务" + createdAt.ToOffset(TimeSpan.FromHours(8)).ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture);
    public static bool IsActive(string status) => status is "queued" or "running" or "cancelling";

    public static bool IsTerminal(string status) => status is "completed" or "failed" or "cancelled";

    // Called only after the project-copy transaction commits. Copies are immediately visible;
    // registering them never reserves an Agent or starts a solve.
    public void RegisterCopiedJobs(IEnumerable<StoredCapacitySolveJob> records)
    {
        foreach (var record in records) _jobs.TryAdd(record.Job.JobId, record);
    }

    public (CapacitySolveJob? Job, string? Error) CreateDraft(CapacitySolveDraftRequest request, string requestedBy, bool requestedByAdmin = false)
    {
        var instanceId = request.InstanceId?.Trim() ?? string.Empty;
        if (instanceId.Length == 0 || string.IsNullOrWhiteSpace(requestedBy)) return (null, "实例和任务所有者不能为空。");
        if (!CapacityProjectAccess.CanReadWrite(OpenProjectDatabase(), instanceId, requestedBy, requestedByAdmin))
            return (null, "无权访问此能力分析实例。");
        if (request.Name?.Trim().Length > 100) return (null, "任务名称最长为 100 个字符。");
        var input = request.Input?.Clone() ?? JsonSerializer.SerializeToElement<object?>(null);
        var inputError = ValidateDraftInput(instanceId, request.StationSchemeId, request.OperationPlanId, input);
        if (inputError != null) return (null, inputError);
        var settings = CapacitySolvePresetService.NormalizeSettings(request.Settings ?? ReadSettings(input));
        input = ApplySettings(input, settings);
        var now = DateTimeOffset.UtcNow;
        var job = new CapacitySolveJob
        {
            JobId = _ids.NextIdString(), Name = string.IsNullOrWhiteSpace(request.Name) ? DefaultName(now) : request.Name.Trim(),
            InstanceId = instanceId, RequestedBy = requestedBy, Status = "draft", ProgressMessage = "草稿已保存，尚未开始求解",
            CreatedAt = now, SubmittedAt = now, Revision = 1, Settings = settings,
            AgentId = request.AgentId?.Trim() ?? string.Empty, ModelId = request.ModelId?.Trim() ?? string.Empty,
            StationSchemeId = request.StationSchemeId?.Trim(), SourceOperationPlanId = request.OperationPlanId?.Trim()
        };
        job.AgentName = _agents.GetAgents(requestedBy).FirstOrDefault(agent => agent.AgentId == job.AgentId)?.Name ?? job.AgentId;
        var record = new StoredCapacitySolveJob { Job = job, Request = new()
        {
            Name = job.Name, InstanceId = instanceId, AgentId = job.AgentId, ModelId = job.ModelId, Input = input
        } };
        _store.Save(record);
        _jobs[job.JobId] = record;
        return (Clone(job), null);
    }

    public (CapacitySolveJob? Job, string? Error) UpdateDraft(string jobId, CapacitySolveDraftRequest request, string currentUsername, bool isAdmin = false)
    {
        if (!_jobs.TryGetValue(jobId, out var record)) return (null, "任务不存在。");
        lock (record)
        {
            if (!_jobs.ContainsKey(jobId)) return (null, "任务不存在。");
            if (!CanAccessRecord(record, currentUsername, isAdmin)) return (null, "无权访问此求解任务。");
            if (record.Job.Status != "draft") return (null, "只有尚未开始求解的草稿可以编辑。");
            if (record.Job.Revision != request.Revision) return (null, "草稿已被修改，请重新打开任务后再编辑。");
            if (!string.Equals(record.Job.InstanceId, request.InstanceId?.Trim(), StringComparison.Ordinal)) return (null, "不能更改任务所属实例。");
            if (request.Name?.Trim().Length > 100) return (null, "任务名称最长为 100 个字符。");
            var input = request.Input?.Clone() ?? JsonSerializer.SerializeToElement<object?>(null);
            var inputError = ValidateDraftInput(record.Job.InstanceId!, request.StationSchemeId, request.OperationPlanId, input);
            if (inputError != null) return (null, inputError);
            var job = Clone(record.Job);
            job.Name = string.IsNullOrWhiteSpace(request.Name) ? job.Name : request.Name.Trim();
            job.AgentId = request.AgentId?.Trim() ?? string.Empty;
            job.AgentName = _agents.GetAgents(currentUsername).FirstOrDefault(agent => agent.AgentId == job.AgentId)?.Name ?? job.AgentId;
            job.ModelId = request.ModelId?.Trim() ?? string.Empty;
            job.Settings = CapacitySolvePresetService.NormalizeSettings(request.Settings ?? ReadSettings(input) ?? record.Job.Settings);
            input = ApplySettings(input, job.Settings);
            job.StationSchemeId = request.StationSchemeId?.Trim(); job.SourceOperationPlanId = request.OperationPlanId?.Trim();
            var candidate = record.WithJob(job);
            candidate.SaturatedPlanContext = null;
            if (job.StationSchemeId != record.Job.StationSchemeId || job.SourceOperationPlanId != record.Job.SourceOperationPlanId)
            {
                job.Result = null;
                job.ResultOperationPlanId = null;
                job.ResultOperationPlanName = null;
                candidate.ResultPlanKey = null;
            }
            job.Revision++;
            candidate.Request = new()
            {
                Name = job.Name, InstanceId = job.InstanceId, AgentId = job.AgentId, ModelId = job.ModelId, Input = input
            };
            _store.Save(candidate);
            record.Job = job; record.Request = candidate.Request; record.SaturatedPlanContext = null;
            record.ResultPlanKey = candidate.ResultPlanKey;
            return (Clone(job), null);
        }
    }

    private static readonly JsonSerializerOptions SettingsJsonOptions = new(JsonSerializerDefaults.Web);

    private static StationCapacitySolveSettings? ReadSettings(JsonElement input)
    {
        if (input.ValueKind != JsonValueKind.Object) return null;
        var settings = input.EnumerateObject().FirstOrDefault(p => string.Equals(p.Name, "settings", StringComparison.OrdinalIgnoreCase)).Value;
        if (settings.ValueKind != JsonValueKind.Object) return null;
        try { return settings.Deserialize<StationCapacitySolveSettings>(SettingsJsonOptions); }
        catch (JsonException) { return null; }
    }

    // Preserve solver-specific input fields while keeping the form's settings authoritative.
    private static JsonElement ApplySettings(JsonElement input, StationCapacitySolveSettings settings)
    {
        if (input.ValueKind != JsonValueKind.Object) return input.Clone();
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            foreach (var property in input.EnumerateObject())
                if (!string.Equals(property.Name, "settings", StringComparison.OrdinalIgnoreCase)) property.WriteTo(writer);
            writer.WritePropertyName("settings");
            JsonSerializer.Serialize(writer, settings, SettingsJsonOptions);
            writer.WriteEndObject();
        }
        using var document = JsonDocument.Parse(stream.ToArray());
        return document.RootElement.Clone();
    }

    private static string? ValidateDraftInput(string instanceId, string? schemeId, string? planId, JsonElement input)
    {
        var inputInstance = InputField(input, "instanceId");
        if (!string.IsNullOrWhiteSpace(inputInstance) && !string.Equals(instanceId, inputInstance.Trim(), StringComparison.Ordinal))
            return "求解输入的实例与当前任务所属实例不一致。";
        foreach (var (field, selected) in new[] { ("stationSchemeId", schemeId), ("operationPlanId", planId) })
        {
            var actual = InputField(input, field);
            if (!string.IsNullOrWhiteSpace(actual) && !string.IsNullOrWhiteSpace(selected) && !string.Equals(actual.Trim(), selected.Trim(), StringComparison.Ordinal))
                return "请求 JSON 的站场方案或作业计划与任务配置不一致，请重新生成请求数据。";
        }
        return null;
    }

    public Task<(CapacitySolveJob? Job, string? Error)> StartAsync(string jobId, long revision, string currentUsername, CancellationToken cancellationToken, bool requestedByAdmin = false) =>
        StartRunAsync(jobId, revision, currentUsername, cancellationToken, requestedByAdmin);

    public Task<(CapacitySolveJob? Job, string? Error)> RetryAsync(string jobId, string currentUsername, CancellationToken cancellationToken, bool requestedByAdmin = false) =>
        StartRunAsync(jobId, null, currentUsername, cancellationToken, requestedByAdmin);

    private async Task<(CapacitySolveJob? Job, string? Error)> StartRunAsync(string jobId, long? revision, string currentUsername, CancellationToken cancellationToken, bool requestedByAdmin)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!_jobs.TryGetValue(jobId, out var record)) return (null, "任务不存在。");
        string connectionId;
        string executionId;
        CapacityTaskResourceLimits resources;
        lock (record)
        {
            if (!_jobs.ContainsKey(jobId)) return (null, "任务不存在。");
            if (!CanAccessRecord(record, currentUsername, requestedByAdmin)) return (null, "无权访问此求解任务。");
            var rerun = IsTerminal(record.Job.Status);
            if (!rerun && (record.Job.Status != "draft" || !revision.HasValue)) return (null, "请等待当前任务结束后再重新求解。");
            if (revision.HasValue && record.Job.Revision != revision) return (null, "任务已更新，请刷新后再开始求解。");
            if (string.IsNullOrWhiteSpace(record.Request.AgentId) || string.IsNullOrWhiteSpace(record.Request.ModelId) || record.Request.Input.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
                return (null, "请选择计算代理、求解器并生成请求数据。");
            SaturatedPlanJobContext? planContext;
            try { planContext = PreparePlanContext(record.Job, record.Request, record.SaturatedPlanContext, requestedByAdmin, currentUsername); }
            catch (Exception exception) { return (null, "准备结果计划失败：" + exception.Message); }
            var job = Clone(record.Job);
            var candidate = record.WithJob(job);
            candidate.SaturatedPlanContext = planContext;
            candidate.RunRequestedBy = currentUsername;
            if (rerun) candidate.RunNumber++;
            executionId = candidate.ExecutionId;
            if (!_agents.TryReserve(record.Request.AgentId, record.Request.ModelId, executionId, currentUsername,
                out connectionId, out var agent, out resources, out var error, RequiredModelVersion(record.Request))) return (null, error);
            job.RequiresAcknowledgement = true; job.AcceptedAt = null;
            job.StartedAt = null; job.CompletedAt = null; job.Error = null; job.Progress = 0;
            job.FinalLogSequence = null;
            job.Warnings = new();
            job.Status = "queued"; job.AgentName = agent?.Name ?? job.AgentId;
            job.ProgressMessage = "任务已下发，等待 CapacityAgent 确认接收";
            job.SubmittedAt = DateTimeOffset.UtcNow; job.Revision++;
            try { _store.StartRun(candidate); }
            catch { _agents.Release(job.AgentId, executionId); throw; }
            record.Job = job; record.SaturatedPlanContext = planContext; record.RunNumber = candidate.RunNumber;
            record.RunRequestedBy = candidate.RunRequestedBy;
        }
        return await DispatchAsync(record, executionId, connectionId, resources, currentUsername);
    }

    public async Task<(CapacitySolveJob? Job, string? Error)> SubmitAsync(
        CapacitySolveJobRequest request,
        string requestedBy,
        CancellationToken cancellationToken,
        SaturatedPlanJobContext? saturatedPlanContext = null,
        string? retryOfJobId = null,
        bool requestedByAdmin = false)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var inputInstanceId = InputField(request.Input, "instanceId")?.Trim();
        var instanceId = (saturatedPlanContext?.InstanceId ??
            (string.IsNullOrWhiteSpace(request.InstanceId) ? inputInstanceId : request.InstanceId))?.Trim();
        if (string.IsNullOrWhiteSpace(instanceId)) return (null, "求解任务必须指定所属实例。");
        if (!CapacityProjectAccess.CanReadWrite(OpenProjectDatabase(), instanceId, requestedBy, requestedByAdmin))
            return (null, "无权访问此能力分析实例。");
        if (!string.IsNullOrWhiteSpace(inputInstanceId) && !string.Equals(inputInstanceId, instanceId, StringComparison.Ordinal))
            return (null, "求解输入的实例与当前选择的实例不一致，请重新生成输入。");
        if (request.Name?.Trim().Length > 100) return (null, "任务名称最长为 100 个字符。");
        var jobId = _ids.NextIdString();
        var createdAt = DateTimeOffset.UtcNow;
        if (!_agents.TryReserve(request.AgentId, request.ModelId, jobId, requestedBy,
                out var connectionId, out var agent, out var resources, out var error, RequiredModelVersion(request)))
            return (null, error);

        var job = new CapacitySolveJob
        {
            JobId = jobId,
            Name = string.IsNullOrWhiteSpace(request.Name) ? DefaultName(createdAt) : request.Name.Trim(),
            CreatedAt = createdAt,
            Revision = 1,
            Settings = CapacitySolvePresetService.NormalizeSettings(ReadSettings(request.Input)),
            AgentId = request.AgentId,
            AgentName = agent?.Name ?? request.AgentId,
            ModelId = request.ModelId,
            RequestedBy = requestedBy,
            Status = "queued",
            RequiresAcknowledgement = true,
            ProgressMessage = "任务已下发，等待 CapacityAgent 确认接收",
            SubmittedAt = DateTimeOffset.UtcNow,
            PresetId = saturatedPlanContext?.PresetId,
            PresetName = saturatedPlanContext?.PresetName,
            SourceOperationPlanId = saturatedPlanContext?.SourceOperationPlanId ?? InputField(request.Input, "operationPlanId"),
            InstanceId = instanceId,
            StationSchemeId = saturatedPlanContext?.StationSchemeId ?? InputField(request.Input, "stationSchemeId"),
            RetryOfJobId = retryOfJobId
        };
        var record = new StoredCapacitySolveJob
        {
            Job = job,
            Request = new CapacitySolveJobRequest { Name = job.Name, InstanceId = instanceId, AgentId = request.AgentId, ModelId = request.ModelId, Input = request.Input.Clone() },
            SaturatedPlanContext = saturatedPlanContext,
            RunRequestedBy = requestedBy
        };
        try { record.SaturatedPlanContext = PreparePlanContext(job, record.Request, saturatedPlanContext, requestedByAdmin, requestedBy); }
        catch (Exception exception) { _agents.Release(job.AgentId, jobId); return (null, "准备结果计划失败：" + exception.Message); }
        try
        {
            _store.Save(record);
            _jobs[jobId] = record;
        }
        catch
        {
            _agents.Release(job.AgentId, jobId);
            throw;
        }

        return await DispatchAsync(record, jobId, connectionId, resources, requestedBy);
    }

    private SaturatedPlanJobContext? PreparePlanContext(CapacitySolveJob job, CapacitySolveJobRequest request, SaturatedPlanJobContext? existing, bool requestedByAdmin, string? currentUsername = null)
    {
        // A shared user may run somebody else's saved task. Result persistence must recheck the
        // current runner's live project permission, not inherit the original author's authority.
        if (existing is not null && currentUsername is not null)
            existing = new SaturatedPlanJobContext
            {
                InstanceId = existing.InstanceId, StationSchemeId = existing.StationSchemeId, SourceOperationPlanId = existing.SourceOperationPlanId,
                PresetId = existing.PresetId, PresetName = existing.PresetName, SourceSnapshot = existing.SourceSnapshot,
                RequestedBy = currentUsername, RequestedByAdmin = requestedByAdmin
            };
        if (existing?.SourceSnapshot != null) return existing;
        var trains = request.Input.ValueKind == JsonValueKind.Object
            ? request.Input.EnumerateObject().FirstOrDefault(property => string.Equals(property.Name, "trains", StringComparison.OrdinalIgnoreCase)).Value : default;
        // Non-plan model requests have no train graph to turn into a plan.
        if (trains.ValueKind != JsonValueKind.Array || trains.GetArrayLength() == 0) return existing;
        if (string.IsNullOrWhiteSpace(job.InstanceId) || string.IsNullOrWhiteSpace(job.StationSchemeId) || string.IsNullOrWhiteSpace(job.SourceOperationPlanId))
            throw new InvalidOperationException("求解任务必须关联实例、站场方案和源作业计划。");
        return _saturatedPlans.Capture(existing ?? new SaturatedPlanJobContext
        {
            InstanceId = job.InstanceId, StationSchemeId = job.StationSchemeId, SourceOperationPlanId = job.SourceOperationPlanId,
            RequestedBy = currentUsername ?? job.RequestedBy,
            RequestedByAdmin = requestedByAdmin || (currentUsername is null && string.Equals(job.RequestedBy, "Admin", StringComparison.OrdinalIgnoreCase))
        }, request.Input);
    }

    private async Task<(CapacitySolveJob? Job, string? Error)> DispatchAsync(StoredCapacitySolveJob record, string executionId, string connectionId, CapacityTaskResourceLimits resources, string username)
    {
        var job = record.Job;
        using var audit = CapacityAudit.Begin(username, job.InstanceId, "Capacity.DispatchSolveJob");
        // After durable acceptance, closing the HTTP request must not cancel dispatch.
        try
        {
            using var dispatchTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            await _hubContext.Clients.Client(connectionId).SendAsync("Solve", new CapacitySolveCommand
            {
                JobId = executionId,
                RequiresAcknowledgement = job.RequiresAcknowledgement,
                ModelId = job.ModelId,
                Input = record.Request.Input.Clone(),
                SubmittedAt = job.SubmittedAt,
                Resources = resources
            }, dispatchTimeout.Token);
            _logger.LogInformation("Dispatched capacity solve job {JobId}, run {ExecutionId}, to agent {AgentId} using model {ModelId}.",
                job.JobId, executionId, job.AgentId, job.ModelId);
            return (Get(job.JobId), null);
        }
        catch (Exception exception)
        {
            // Delivery may have happened before the transport failed. Keep the reservation
            // until cancellation acknowledgement or agent reconciliation, never run twice.
            lock (record)
            {
                if (record.ExecutionId != executionId || IsTerminal(record.Job.Status))
                    return (Get(job.JobId), null);
                job.Status = "cancelling";
                job.ProgressMessage = "任务发送未确认，等待计算代理确认停止";
                job.Error = $"向 CapacityAgent 发送任务失败：{exception.Message}";
                _store.Save(record);
            }
            _logger.LogError(exception, "Failed to dispatch capacity solve job {JobId}, run {ExecutionId}, to agent {AgentId}.",
                job.JobId, executionId, job.AgentId);
            await SendCancellationAsync(job, executionId, username);
            return (Get(job.JobId), job.Error);
        }
    }

    internal static string? InputField(JsonElement input, string name) =>
        input.ValueKind == JsonValueKind.Object
            ? input.EnumerateObject().FirstOrDefault(p => string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase)).Value is var value
                && value.ValueKind == JsonValueKind.String ? value.GetString() : null
            : null;

    private static string? RequiredModelVersion(CapacitySolveJobRequest request)
    {
        if (!string.Equals(request.ModelId, CapacityAgentProtocol.StationCapacityModelId, StringComparison.OrdinalIgnoreCase) ||
            request.Input.ValueKind != JsonValueKind.Object) return null;
        string? requestedMinimum = null;
        var containsProcess = false;
        var containsExactPrecedence = false;
        var containsParameterSets = false;
        var containsProcessReference = false;
        var containsLocationObjects = false;
        foreach (var property in request.Input.EnumerateObject())
        {
            if (string.Equals(property.Name, "minimumModelVersion", StringComparison.OrdinalIgnoreCase) && property.Value.ValueKind == JsonValueKind.String)
                requestedMinimum = property.Value.GetString();
            if ((string.Equals(property.Name, "trains", StringComparison.OrdinalIgnoreCase) ||
                 string.Equals(property.Name, "routeOccupations", StringComparison.OrdinalIgnoreCase)) && property.Value.ValueKind == JsonValueKind.Array)
                containsParameterSets |= property.Value.EnumerateArray().Any(item => item.ValueKind == JsonValueKind.Object &&
                    item.EnumerateObject().Any(field => string.Equals(field.Name, "calculationParameterSetId", StringComparison.OrdinalIgnoreCase) &&
                        field.Value.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(field.Value.GetString())));
            if (string.Equals(property.Name, "trains", StringComparison.OrdinalIgnoreCase) && property.Value.ValueKind == JsonValueKind.Array)
                foreach (var train in property.Value.EnumerateArray().Where(train => train.ValueKind == JsonValueKind.Object))
                {
                    containsProcessReference |= train.EnumerateObject().Any(field =>
                        string.Equals(field.Name, "operationProcessId", StringComparison.OrdinalIgnoreCase) &&
                        field.Value.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(field.Value.GetString()));
                    containsLocationObjects |= train.EnumerateObject().Any(field =>
                        string.Equals(field.Name, "movements", StringComparison.OrdinalIgnoreCase) && field.Value.ValueKind == JsonValueKind.Array &&
                        field.Value.EnumerateArray().Any(movement => movement.ValueKind == JsonValueKind.Object &&
                            movement.EnumerateObject().Any(locations =>
                                (string.Equals(locations.Name, "startLocationsByRoute", StringComparison.OrdinalIgnoreCase) ||
                                 string.Equals(locations.Name, "endLocationsByRoute", StringComparison.OrdinalIgnoreCase) ||
                                 string.Equals(locations.Name, "startLocationIdsByRoute", StringComparison.OrdinalIgnoreCase) ||
                                 string.Equals(locations.Name, "endLocationIdsByRoute", StringComparison.OrdinalIgnoreCase)) &&
                                locations.Value.ValueKind == JsonValueKind.Object &&
                                locations.Value.EnumerateObject().Any(route => route.Value.ValueKind == JsonValueKind.Array &&
                                    route.Value.EnumerateArray().Any(location => location.ValueKind == JsonValueKind.Object)))));
                    foreach (var field in train.EnumerateObject().Where(field => string.Equals(field.Name, "processConstraints", StringComparison.OrdinalIgnoreCase)))
                    {
                        containsProcess |= field.Value.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined);
                        if (field.Value.ValueKind != JsonValueKind.Object) continue;
                        containsExactPrecedence |= field.Value.EnumerateObject().Any(value =>
                            string.Equals(value.Name, "precedences", StringComparison.OrdinalIgnoreCase) && value.Value.ValueKind == JsonValueKind.Array &&
                            value.Value.EnumerateArray().Any(precedence => precedence.ValueKind == JsonValueKind.Object &&
                                precedence.EnumerateObject().Any(flag => string.Equals(flag.Name, "isExact", StringComparison.OrdinalIgnoreCase) && flag.Value.ValueKind == JsonValueKind.True)));
                    }
                }
        }
        var required = containsProcessReference || containsLocationObjects ? new Version(2, 5, 0) : containsParameterSets ? new Version(2, 4, 0) : containsExactPrecedence ? new Version(2, 3, 0) : new Version(2, 2, 0);
        if ((containsProcess || containsParameterSets || containsProcessReference || containsLocationObjects) && (!Version.TryParse(requestedMinimum, out var version) || version < required)) return required.ToString();
        return requestedMinimum;
    }

    public bool Acknowledge(string connectionId, string executionId)
    {
        var record = FindExecutionRecord(executionId);
        if (record == null) return false;
        lock (record)
        {
            if (!IsCurrentExecution(record, executionId) || !IsActive(record.Job.Status)) return false;
            CheckAgentConnection(record, connectionId);
            MarkAccepted(record);
            return record.Job.Status != "cancelling";
        }
    }

    private void MarkAccepted(StoredCapacitySolveJob record)
    {
        if (record.Job.AcceptedAt.HasValue) return;
        using var audit = CapacityAudit.Begin(RunUsername(record), record.Job.InstanceId, "Capacity.AcceptSolveJob");
        record.Job.AcceptedAt = DateTimeOffset.UtcNow;
        if (record.Job.Status == "queued") record.Job.ProgressMessage = "CapacityAgent 已确认接收，等待开始求解";
        _store.Save(record);
        _logger.LogInformation("Agent {AgentId} acknowledged capacity solve job {JobId}, run {ExecutionId}.",
            record.Job.AgentId, record.Job.JobId, record.ExecutionId);
    }

    public void ReportProgress(string connectionId, CapacitySolveJobProgress progress)
    {
        var record = FindExecutionRecord(progress.JobId);
        if (record == null) return;
        lock (record)
        {
            var job = record.Job;
            if (!IsCurrentExecution(record, progress.JobId) || !IsActive(job.Status) || job.Status == "cancelling") return;
            CheckAgentConnection(record, connectionId);
            var started = job.Status == "queued";
            job.AcceptedAt ??= DateTimeOffset.UtcNow;
            job.Status = "running";
            job.StartedAt ??= DateTimeOffset.UtcNow;
            job.Progress = Math.Clamp(progress.Percent, 0, 100);
            job.ProgressMessage = progress.Message?.Trim() ?? string.Empty;
            _store.Save(record);
            if (started)
            {
                using var audit = CapacityAudit.Begin(RunUsername(record), job.InstanceId, "Capacity.RunSolveJob");
                _logger.LogInformation("Agent {AgentId} started running capacity solve job {JobId}, run {ExecutionId}.",
                    job.AgentId, job.JobId, record.ExecutionId);
            }
        }
        _agents.Touch(record.Job.AgentId);
    }

    public void Complete(string connectionId, CapacitySolveJobCompletion completion)
    {
        var record = FindExecutionRecord(completion.JobId);
        if (record != null)
        {
            lock (record)
            {
                if (IsCurrentExecution(record, completion.JobId))
                {
                    CheckAgentConnection(record, connectionId);
                    if (IsActive(record.Job.Status)) FinishRun(record, completion);
                    _agents.Release(record.Job.AgentId, completion.JobId);
                    return;
                }
            }
        }
        // Acknowledge an outbox replay even after deletion or the start of a later run.
        var agentId = _agents.GetAgentId(connectionId) ?? throw new HubException("CapacityAgent 尚未注册。");
        _agents.Release(agentId, completion.JobId);
    }

    private void FinishRun(StoredCapacitySolveJob record, CapacitySolveJobCompletion completion)
    {
        var job = Clone(record.Job);
        using var audit = CapacityAudit.Begin(RunUsername(record), job.InstanceId, "Capacity.CompleteSolveJob");
        var candidate = record.WithJob(job);
        job.CompletedAt = DateTimeOffset.UtcNow;
        job.FinalLogSequence = completion.FinalLogSequence is >= 0 ? completion.FinalLogSequence : null;
        job.AcceptedAt ??= job.CompletedAt;
        job.StartedAt ??= job.CompletedAt;
        var missingResult = completion.Result?.ValueKind is null or JsonValueKind.Null or JsonValueKind.Undefined;
        job.Warnings = new();
        if (!missingResult) job.Result = completion.Result!.Value.Clone();
        if (job.Status == "cancelling" || completion.Cancelled)
        {
            job.Status = "cancelled";
            job.ProgressMessage = "任务已取消";
            job.Error = null;
        }
        else if (missingResult)
        {
            job.Status = "failed";
            job.ProgressMessage = "求解失败";
            job.Error = completion.Error ?? (completion.Success ? "CapacityAgent 未返回本轮求解结果。" : "CapacityAgent 求解失败。");
        }
        else
        {
            job.Status = "completed";
            job.Progress = 100;
            job.ProgressMessage = "求解完成";
            job.Error = null;
            if (!completion.Success)
                job.Warnings.Add(completion.Error ?? "CapacityAgent 未标记为成功，已保留返回的数据。");
            SaturatedOperationPlanService.AppendSolverWarnings(completion.Result!.Value, job.Warnings);
            if (job.Warnings.Count > 0) job.ProgressMessage = $"求解完成；存在 {job.Warnings.Count} 条提示";
            try
            {
                candidate.SaturatedPlanContext = PreparePlanContext(job, record.Request, record.SaturatedPlanContext, false);
                if (candidate.SaturatedPlanContext != null)
                {
                    if (!completion.Result.HasValue) throw new InvalidOperationException("CapacityAgent 未返回可保存的求解结果。");
                    _saturatedPlans.Save(candidate.SaturatedPlanContext, completion.Result.Value, job.JobId, job.Name,
                        record.Request.Input, record, (db, plan) =>
                        {
                            job.ResultOperationPlanId = plan.OperationPlanID;
                            job.ResultOperationPlanName = plan.Name;
                            job.ProgressMessage = $"求解完成，已保存作业计划“{plan.Name}”" +
                                (job.Warnings.Count > 0 ? $"；存在 {job.Warnings.Count} 条提示" : "");
                            candidate.ResultPlanKey = plan.SolveResultKey;
                            _store.Save(candidate, db);
                        }, warnings: job.Warnings);
                    record.Job = job;
                    record.SaturatedPlanContext = candidate.SaturatedPlanContext;
                    record.ResultPlanKey = candidate.ResultPlanKey;
                    _logger.LogInformation("Saved result operation plan {OperationPlanId} for capacity solve job {JobId}, run {ExecutionId}.",
                        job.ResultOperationPlanId, job.JobId, record.ExecutionId);
                    LogRunFinished(record);
                    return;
                }
            }
            catch (Exception exception)
            {
                job.Warnings.Add($"本轮原始求解结果已保存，结果作业计划未更新：{exception.Message}");
                job.ProgressMessage = "本轮求解结果已保存，结果作业计划未更新，请查看提示";
                job.ResultOperationPlanId = record.Job.ResultOperationPlanId;
                job.ResultOperationPlanName = record.Job.ResultOperationPlanName;
                candidate.ResultPlanKey = record.ResultPlanKey;
                _logger.LogError(exception, "Failed to save the result operation plan for capacity solve job {JobId}, run {ExecutionId}.",
                    job.JobId, record.ExecutionId);
            }
        }
        _store.Save(candidate);
        record.Job = job;
        record.SaturatedPlanContext = candidate.SaturatedPlanContext;
        LogRunFinished(record);
    }

    private void LogRunFinished(StoredCapacitySolveJob record)
    {
        var job = record.Job;
        _logger.Log(job.Status == "failed" ? LogLevel.Warning : LogLevel.Information,
            "Capacity solve job {JobId}, run {ExecutionId} on agent {AgentId}, ended with status {JobStatus} and {WarningCount} warning(s).",
            job.JobId, record.ExecutionId, job.AgentId, job.Status, job.Warnings.Count);
    }

    public void FailJob(string jobId, string error)
    {
        if (!_jobs.TryGetValue(jobId, out var record)) return;
        lock (record)
        {
            if (!IsActive(record.Job.Status)) return;
            var job = Clone(record.Job);
            using var audit = CapacityAudit.Begin(RunUsername(record), job.InstanceId, "Capacity.ReconcileSolveJob");
            job.Status = job.Status == "cancelling" ? "cancelled" : "failed";
            job.Error = job.Status == "cancelled" ? null : error;
            job.ProgressMessage = job.Status == "cancelled" ? "任务已取消" : "求解失败";
            job.CompletedAt = DateTimeOffset.UtcNow;
            _store.Save(record.WithJob(job));
            record.Job = job;
            _agents.Release(job.AgentId, record.ExecutionId);
            _logger.LogWarning("Capacity solve job {JobId}, run {ExecutionId}, was missing on reconnected agent {AgentId} and was marked {JobStatus}.",
                job.JobId, record.ExecutionId, job.AgentId, job.Status);
        }
    }

    public async Task<CapacitySolveJob?> CancelAsync(string jobId, string currentUsername, bool isAdmin = false)
    {
        if (!_jobs.TryGetValue(jobId, out var record)) return null;
        string executionId;
        CapacitySolveJob job;
        lock (record)
        {
            if (!CanAccessRecord(record, currentUsername, isAdmin)) return null;
            if (!IsActive(record.Job.Status)) return Clone(record.Job);
            record.Job.Status = "cancelling";
            record.Job.ProgressMessage = "已请求取消，等待计算代理停止（离线时将在重连后执行）";
            _store.Save(record);
            executionId = record.ExecutionId;
            job = record.Job;
        }
        await SendCancellationAsync(job, executionId, currentUsername);
        return Get(jobId);
    }

    private async Task SendCancellationAsync(CapacitySolveJob job, string executionId, string username)
    {
        var connectionId = _agents.GetConnectionId(job.AgentId);
        if (connectionId == null) return;
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            await _hubContext.Clients.Client(connectionId).SendAsync("CancelJob", executionId, timeout.Token);
        }
        catch (Exception exception)
        {
            using var audit = CapacityAudit.Begin(username, job.InstanceId, "Capacity.DeliverSolveCancellation");
            _logger.LogWarning(exception, "Failed to send cancellation for capacity solve job {JobId}, run {ExecutionId}, to agent {AgentId}. Delivery will be retried.",
                job.JobId, executionId, job.AgentId);
        }
    }

    public async Task DeliverCancellationsAsync(string agentId)
    {
        foreach (var record in _jobs.Values.Where(r => string.Equals(r.Job.AgentId, agentId, StringComparison.OrdinalIgnoreCase)))
        {
            CapacitySolveJob job;
            string executionId;
            lock (record)
            {
                job = record.Job;
                if (job.Status != "cancelling") continue;
                executionId = record.ExecutionId;
            }
            await SendCancellationAsync(job, executionId, CapacityAudit.SystemUser);
        }
    }

    // Also reconciles durable records after API restart, when the registry has no prior state.
    public async Task ReconcileAgentAsync(string agentId, IReadOnlyCollection<string> activeJobIds, DateTimeOffset? registrationStartedAt = null)
    {
        var active = activeJobIds.ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var record in _jobs.Values.Where(r => string.Equals(r.Job.AgentId, agentId, StringComparison.OrdinalIgnoreCase)))
        {
            string? cancellationId;
            CapacitySolveJob job;
            lock (record)
            {
                // New requests may reserve a slot as soon as Register makes the agent
                // available. They were not part of the registration's active-job snapshot.
                if (record.Job.Status == "draft") continue;
                if (registrationStartedAt.HasValue && record.Job.SubmittedAt > registrationStartedAt.Value) continue;
                if (IsTerminal(record.Job.Status))
                {
                    _agents.Release(agentId, record.ExecutionId);
                    continue;
                }
                if (!active.Contains(record.ExecutionId))
                {
                    FailJob(record.Job.JobId, "CapacityAgent 已重启或任务已丢失，原求解任务未能完成。可使用原输入重试。");
                    continue;
                }
                MarkAccepted(record);
                job = record.Job;
                cancellationId = job.Status == "cancelling" ? record.ExecutionId : null;
            }
            if (cancellationId != null) await SendCancellationAsync(job, cancellationId, CapacityAudit.SystemUser);
        }
    }

    public bool Delete(string jobId, string currentUsername, bool isAdmin = false)
    {
        if (!_jobs.TryGetValue(jobId, out var record)) return false;
        lock (record)
        {
            if (!CanAccessRecord(record, currentUsername, isAdmin)) return false;
            if (record.Job.Status != "draft" && !IsTerminal(record.Job.Status)) return false;
            _store.Delete(jobId);
            return _jobs.TryRemove(jobId, out _);
        }
    }

    public long? AppendLogs(string connectionId, CapacitySolveLogBatch batch)
    {
        var record = FindExecutionRecord(batch.JobId);
        if (record == null) return null;
        lock (record)
        {
            if (!IsCurrentExecution(record, batch.JobId)) return null;
            CheckAgentConnection(record, connectionId);
            if (batch.Entries == null || batch.Entries.Count > CapacitySolveLogBatch.MaxEntries || batch.Entries.Any(entry => entry == null || entry.Sequence < 1 || entry.Text == null || entry.Text.Length > 768)
                || batch.Entries.Sum(entry => entry.Text.Length) > CapacitySolveLogBatch.MaxTextLength)
                throw new HubException("求解日志批次无效。");
            return _store.AppendLogs(record.Job.JobId, batch.Entries);
        }
    }

    public CapacitySolveLogPage GetLogs(string jobId, long after = 0, int limit = 1000)
    {
        if (!_jobs.TryGetValue(jobId, out var record)) return new();
        lock (record)
        {
            var page = _store.GetLogs(jobId, after, limit);
            page.IsComplete = (record.Job.Status == "draft" || IsTerminal(record.Job.Status)) && !page.HasMore &&
                (record.Job.FinalLogSequence is not long final || page.NextSequence >= final);
            return page;
        }
    }

    public CapacitySolveJob? Get(string jobId, bool includeResult = true)
    {
        if (!_jobs.TryGetValue(jobId, out var record)) return null;
        lock (record) return WithConnectionStatus(Clone(record.Job, includeResult));
    }

    public JsonElement? GetInput(string jobId) =>
        _jobs.TryGetValue(jobId, out var record) ? record.Request.Input.Clone() : null;

    public bool CanAccess(string jobId, string? username, bool isAdmin = false)
    {
        if (!_jobs.TryGetValue(jobId, out var record)) return false;
        lock (record) return CanAccessRecord(record, username, isAdmin);
    }

    private static bool CanAccessRecord(StoredCapacitySolveJob record, string? username, bool isAdmin)
    {
        if (string.IsNullOrWhiteSpace(username)) return false;
        var instanceId = ProjectInstanceId(record);
        if (!string.IsNullOrWhiteSpace(instanceId))
            return CapacityProjectAccess.CanReadWrite(OpenProjectDatabase(), instanceId, username, isAdmin);
        // Only legacy tasks without a project retain requester-only visibility.
        return isAdmin || string.Equals(record.Job.RequestedBy, username, StringComparison.Ordinal);
    }

    private static DBConnector OpenProjectDatabase() => DBConnector.GetDBConnector(DBConnector.CapacityDatabaseSectionName);

    private static string? ProjectInstanceId(StoredCapacitySolveJob record) =>
        new[] { record.Job.InstanceId, record.SaturatedPlanContext?.InstanceId, record.Request.InstanceId, InputField(record.Request.Input, "instanceId") }
            .FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim();

    private static string? RunUsername(StoredCapacitySolveJob record)
    {
        if (!string.IsNullOrWhiteSpace(record.RunRequestedBy)) return record.RunRequestedBy;
        var planRequester = record.SaturatedPlanContext?.RequestedBy;
        if (!string.IsNullOrWhiteSpace(planRequester)) return planRequester;
        return string.IsNullOrWhiteSpace(record.Job.RequestedBy) ? null : record.Job.RequestedBy;
    }

    public IReadOnlyList<CapacitySolveJob> GetRecent(string requestedBy, bool includeAll, int limit = 50, string? instanceId = null) =>
        GetPage(requestedBy, includeAll, limit, 0, null, instanceId).Items;

    public (IReadOnlyList<CapacitySolveJob> Items, int Total) GetPage(string requestedBy, bool includeAll, int limit, int offset, string? status, string? instanceId = null)
    {
        var normalizedInstanceId = instanceId?.Trim();
        if (string.IsNullOrEmpty(normalizedInstanceId)) return (Array.Empty<CapacitySolveJob>(), 0);
        if (!CapacityProjectAccess.CanReadWrite(OpenProjectDatabase(), normalizedInstanceId, requestedBy, includeAll))
            return (Array.Empty<CapacitySolveJob>(), 0);
        var jobs = _jobs.Values
            .Select(r => { lock (r) return WithConnectionStatus(Clone(r.Job, includeResult: false)); })
            .Where(job => string.Equals(job.InstanceId, normalizedInstanceId, StringComparison.Ordinal))
            .Where(job => string.IsNullOrEmpty(status) || (status == "active" ? IsActive(job.Status) : job.Status == status))
            .OrderByDescending(job => !IsTerminal(job.Status)).ThenByDescending(job => job.SubmittedAt).ThenBy(job => job.JobId)
            .ToList();
        return (jobs.Skip(Math.Max(0, offset)).Take(Math.Clamp(limit, 1, 200)).ToList(), jobs.Count);
    }

    private StoredCapacitySolveJob? FindExecutionRecord(string executionId)
    {
        if (_jobs.TryGetValue(executionId, out var record)) return record;
        var separator = executionId.LastIndexOf('.');
        return separator > 0 && _jobs.TryGetValue(executionId[..separator], out record) ? record : null;
    }

    // Check again under the task lock: the run may have finished, restarted or been deleted.
    private bool IsCurrentExecution(StoredCapacitySolveJob record, string executionId) =>
        string.Equals(record.ExecutionId, executionId, StringComparison.OrdinalIgnoreCase) && _jobs.ContainsKey(record.Job.JobId);

    private void CheckAgentConnection(StoredCapacitySolveJob record, string connectionId)
    {
        if (!_agents.IsCurrentConnection(record.Job.AgentId, connectionId)) throw new HubException("任务不属于当前 CapacityAgent 连接。");
    }

    private CapacitySolveJob WithConnectionStatus(CapacitySolveJob job)
    {
        if (IsActive(job.Status))
        {
            var connection = _agents.GetConnectionStatus(job.AgentId);
            job.AgentConnected = connection.Connected;
            job.AgentLastSeenAt = connection.LastSeenAt;
        }
        return job;
    }

    private static CapacitySolveJob Clone(CapacitySolveJob source, bool includeResult = true) => new()
    {
        JobId = source.JobId, Name = source.Name, CreatedAt = source.CreatedAt, Revision = source.Revision, AgentId = source.AgentId, AgentName = source.AgentName, ModelId = source.ModelId,
        FinalLogSequence = source.FinalLogSequence,
        Settings = CapacitySolvePresetService.NormalizeSettings(source.Settings),
        RequiresAcknowledgement = source.RequiresAcknowledgement, AcceptedAt = source.AcceptedAt,
        RequestedBy = source.RequestedBy, Status = source.Status, Progress = source.Progress,
        ProgressMessage = source.ProgressMessage, SubmittedAt = source.SubmittedAt, StartedAt = source.StartedAt,
        CompletedAt = source.CompletedAt, Error = source.Error, Warnings = new(source.Warnings ?? new()), Result = includeResult ? source.Result?.Clone() : null,
        PresetId = source.PresetId, PresetName = source.PresetName, SourceOperationPlanId = source.SourceOperationPlanId,
        ResultOperationPlanId = source.ResultOperationPlanId, ResultOperationPlanName = source.ResultOperationPlanName,
        InstanceId = source.InstanceId, StationSchemeId = source.StationSchemeId, RetryOfJobId = source.RetryOfJobId
    };
}
