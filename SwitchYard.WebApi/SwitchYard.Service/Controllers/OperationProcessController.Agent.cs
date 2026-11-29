using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using SwitchYard.Capacity;
using SwitchYard.Service.Models;
using SwitchYard.Service.Services;
using SwitchYard.Service.Utils;

namespace SwitchYard.Service.Controllers;

public sealed partial class OperationProcessController
{
    [HttpPost("SaveGeneratedDrafts")]
    [RequestSizeLimit(32 * 1024 * 1024)]
    public IActionResult SaveGeneratedDrafts([FromBody] SaveGeneratedDraftsRequest request)
    {
        if (!Guid.TryParse(request.RequestId, out var id) || request.Drafts is not { Count: > 0 } ||
            request.Drafts.Any(d => d == null || (d.Intent == null && d.RawOutput == null)))
            return BadRequest(new { message = "保存需要本批请求标识，以及每份作业的生成意图或原始输出。" });

        return Execute(request, (db, scope) =>
        {
            var requestId = id.ToString("D");
            var fingerprint = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
                request.Drafts.Select(d => new { d.ProcessName, d.Intent, d.RawOutput, d.SourceTexts }), JsonOptions)));
            var mysql = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName);
            db.BeginTransaction();
            try
            {
                // SQLite's write transaction serializes writers. In MySQL lock this scheme before checking for a replay.
                var lockClause = mysql ? " FOR UPDATE" : "";
                if (db.Query<string>($"SELECT ID FROM stationscheme WHERE InstanceID=@InstanceID AND ID=@StationSchemeID{lockClause}", scope) is not { Count: > 0 })
                    throw new ProcessRequestException(404, "当前实例下不存在此站场方案。");
                var jsonKey = "CASE WHEN JSON_VALID(Document) THEN JSON_EXTRACT(Document, '$.generatedDraft.requestId') END";
                if (mysql) jsonKey = $"JSON_UNQUOTE({jsonKey})";
                var rows = db.Query<TemplateRow>($@"SELECT InstanceID,StationSchemeID,OperationPlanID,TemplateID,Revision,Document
                    FROM operationprocesstemplate WHERE {ScopeFilter} AND {jsonKey}=@RequestId",
                    new { scope.InstanceID, scope.StationSchemeID, RequestId = requestId }) ?? [];
                var templates = rows.Select(ReadDocument).OrderBy(t => t.GeneratedDraft!.Index).ToList();
                if (templates.Count > 0)
                {
                    if (templates.Count != request.Drafts.Count || templates.Any(t => t.GeneratedDraft!.BatchFingerprint != fingerprint))
                        throw new ProcessRequestException(409, "这次保存对应的草稿内容或模板数量已发生变化。");
                }
                else
                {
                    var catalog = LoadCatalog(db, scope);
                    foreach (var draft in request.Drafts)
                    {
                        var template = draft.Intent == null ? null : ProcessAgentCompiler.ToEditorTemplate(draft.Intent, scope, catalog);
                        template ??= new OperationProcessTemplate { Name = draft.ProcessName ?? draft.Intent?.Name ?? "",
                            Description = draft.Intent?.Description ?? "" };
                        if (string.IsNullOrWhiteSpace(template.Name)) template.Name = $"生成的作业过程 {templates.Count + 1}";
                        SetScope(template, scope);
                        template.Id = SnowflakeIdGenerator.Shared.NextIdString();
                        template.Revision = 1;
                        template.GeneratedDraft = new() { Intent = draft.Intent, RawOutput = draft.RawOutput, SourceTexts = draft.SourceTexts,
                            RequestId = requestId, BatchFingerprint = fingerprint, Index = templates.Count };
                        OperationProcessIdentity.Assign(template, null, SnowflakeIdGenerator.Shared.NextIdString);
                        OperationProcessEventNodes.Refresh(template, catalog);
                        InsertTemplate(db, template);
                        templates.Add(template);
                    }
                }
                db.Commit();
                return Ok(new { templates });
            }
            catch { db.Rollback(); throw; }
        });
    }

    [HttpGet("AgentContext")]
    [ProducesResponseType(typeof(ProcessAgentContext), StatusCodes.Status200OK)]
    public IActionResult AgentContext([FromQuery] ProcessScope scope, [FromServices] IEnumerable<IOperationProcessAgent> agents,
        [FromServices] IConfiguration configuration, [FromQuery] string? calculationParameterSetID = null,
        [FromQuery] string schemaVersion = ProcessAgentContext.CurrentVersion)
    {
        if (schemaVersion != ProcessAgentContext.CurrentVersion) return UnsupportedAgentSchema();
        return ReadProviderContext(scope, calculationParameterSetID, agents, configuration);
    }

    [HttpPost("CompileAgentDraft")]
    [ProducesResponseType(typeof(ProcessAgentDraftResult), StatusCodes.Status200OK)]
    [RequestSizeLimit(512 * 1024)]
    public IActionResult CompileAgentDraft([FromBody] CompileAgentDraftRequest request)
    {
        if (request.SchemaVersion != ProcessAgentContext.CurrentVersion) return UnsupportedAgentSchema();
        if (request.Intent is null) return BadRequest(new { message = "请提供作业过程意图 intent。" });
        return InCurrentAgentScope(request, request.ContextVersion, (scope, current) =>
        {
            var draft = ProcessAgentCompiler.Compile(request.Intent, scope, current.Catalog);
            if (draft.Template != null) CheckPreparedDraft(draft, draft.Template, current);
            return Ok(draft);
        });
    }

    [HttpPost("PreviewAgentDraft")]
    [RequestSizeLimit(512 * 1024)]
    public IActionResult PreviewAgentDraft([FromBody] CompileAgentDraftRequest request)
    {
        if (request.SchemaVersion != ProcessAgentContext.CurrentVersion) return UnsupportedAgentSchema();
        if (request.Intent is null) return BadRequest(new { message = "请提供作业过程意图 intent。" });
        return InCurrentAgentScope(request, request.ContextVersion, (scope, current) => Ok(new ProcessAgentDraftResult {
            ProcessingMode = ProcessAgentDraftResult.AsGenerated, Intent = request.Intent, ProcessName = request.Intent.Name,
            Template = ProcessAgentCompiler.ToEditorTemplate(request.Intent, scope, current.Catalog)
        }));
    }

    [HttpPost("PreviewAgentBatchOutput")]
    [RequestSizeLimit(32 * 1024 * 1024)]
    public IActionResult PreviewAgentBatchOutput([FromBody] PreviewAgentBatchOutputRequest request)
    {
        if (request.SchemaVersion != ProcessAgentContext.CurrentVersion) return UnsupportedAgentSchema();
        if (string.IsNullOrWhiteSpace(request.RawOutput)) return BadRequest(new { message = "请提供本批作业的生成原文。" });
        return InCurrentAgentScope(request, request.ContextVersion, (scope, current) =>
        {
            IReadOnlyList<ProcessAgentBatchItem> items;
            try { items = DeepSeekOperationProcessAgent.DecodeBatchOutput(request.RawOutput); }
            catch (ProcessAgentOutputException ex) { return BadRequest(new { message = ex.Message }); }
            if (!items.Any(item => item.ValidationError == null && item.Intent?.Activities is { Count: > 0 }))
                return BadRequest(new { message = "原文中没有可恢复的作业活动。" });
            var receipt = new ProcessAgentBatchResult();
            receipt.Drafts.AddRange(items.Select(item => RenderAgentDraft(item, scope, current.Catalog, receipt)));
            return Ok(receipt);
        });
    }

    [HttpPost("GenerateDraft")]
    [ProducesResponseType(typeof(ProcessAgentDraftResult), StatusCodes.Status200OK)]
    [RequestSizeLimit(128 * 1024)]
    public async Task<IActionResult> GenerateDraft([FromBody] GenerateAgentDraftRequest request,
        [FromServices] IEnumerable<IOperationProcessAgent> agents, [FromServices] IConfiguration configuration,
        [FromServices] ProcessAgentMemoryLibrary? memoryLibrary = null)
    {
        if (request.SchemaVersion != ProcessAgentContext.CurrentVersion) return UnsupportedAgentSchema();
        if (string.IsNullOrWhiteSpace(request.Description) || request.Description.Length > 4000)
            return BadRequest(new { message = "作业描述必须为 1 至 4000 个字符。" });
        if (request.Answers is null || request.Answers.Count > 20 || request.Answers.Any(answer => string.IsNullOrWhiteSpace(answer) || answer.Length > 1000))
            return BadRequest(new { message = "最多可提交 20 条补充说明，每条需填写 1 至 1000 个字符。" });
        if (request.StationType != null && !ProcessAgentStationType.IsSupported(request.StationType))
            return BadRequest(new { message = "stationType 可省略，或填写 high-speed、district、other。" });

        var read = ReadProviderContext(request, request.CalculationParameterSetID, agents, configuration);
        if (read is not OkObjectResult { Value: ProcessAgentContext context }) return read;
        var snapshotVersion = context.ContextVersion;
        if (request.ContextVersion != null && snapshotVersion != request.ContextVersion) return StaleAgentContext();
        var id = string.IsNullOrWhiteSpace(request.AgentID) ? DefaultAgentID(configuration) : request.AgentID.Trim();
        var agent = agents.FirstOrDefault(candidate => string.Equals(candidate.Id, id, StringComparison.Ordinal));
        if (agent is null) return BadRequest(new { message = "所选作业编排 Agent 未注册。" });

        var streamMedia = Request.GetTypedHeaders().Accept?.FirstOrDefault(media => media.MediaType.Equals(
            ProcessAgentProgressStream.MediaType, StringComparison.OrdinalIgnoreCase) && media.Quality.GetValueOrDefault(1) > 0);
        if (streamMedia != null)
        {
            bool Enabled(string name) => streamMedia.Parameters.Any(p => p.Name.Equals(name, StringComparison.OrdinalIgnoreCase) && p.Value == "1");
            return await ProcessAgentProgressStream.RunAsync(HttpContext, Enabled("reasoning"), Enabled("previews"), (progress, token) =>
                GenerateFromContext(request, configuration, memoryLibrary, context, agent, progress, token));
        }
        return await GenerateFromContext(request, configuration, memoryLibrary, context, agent, null, HttpContext.RequestAborted);
    }

    private async Task<IActionResult> GenerateFromContext(GenerateAgentDraftRequest request, IConfiguration configuration,
        ProcessAgentMemoryLibrary? memoryLibrary, ProcessAgentContext context, IOperationProcessAgent agent,
        ProcessAgentProgressStream? progress, CancellationToken cancellation)
    {
        Task Report(ProcessAgentProgress value) => progress?.ReportAsync(value) ?? Task.CompletedTask;
        try
        {
            await Report(new("context"));
            var namedStopover = agent.Id == "deepseek" && (NamedStopoverProcess.UsesNamedStopoverDefaults(request.Description) ||
                (request.AllowMultiple && request.Description.Split(['；', ';', '。', '：', ':', '\n'], StringSplitOptions.TrimEntries)
                    .Any(NamedStopoverProcess.UsesNamedStopoverDefaults)));
            var highSpeedSet = request.AllowMultiple && HighSpeedProcessBatch.IsStandardSetRequested(request.Description);
            context.StationType = ProcessAgentStationType.Resolve(request, context.SchemeStationType);
            if (highSpeedSet) context.StationType ??= "high-speed";
            var useStopoverPreset = namedStopover && context.StationType == null;
            if (useStopoverPreset)
            {
                var preset = configuration["OperationProcessAgent:NamedStopoverStationType"];
                context.StationType = ProcessAgentStationType.IsSupported(preset) ? preset : "high-speed";
            }
            try
            {
                context.Memories = (memoryLibrary ?? new ProcessAgentMemoryLibrary()).Retrieve(request.Description, request.Answers, context.StationType);
            }
            catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException)
            {
                _logger.LogError(ex, "Failed to read the operation process Markdown memory library.");
                return StatusCode(503, new { message = "无法读取作业编排记忆库，请检查已部署的 Markdown 文件。" });
            }
            var memoryUses = context.Memories.Select(memory => new ProcessAgentMemoryUse(memory.Id, memory.Revision, memory.Kind)).ToArray();
            await Report(new("memory", MemoryCount: memoryUses.Length));
            var assumptions = useStopoverPreset ? new[] { context.StationType switch {
                "district" => "命名方向停站列车按区段站预设检索记忆。",
                "other" => "命名方向停站列车按普通站预设检索记忆。",
                _ => "命名方向停站列车按高铁停站预设检索记忆。"
            } } : [];
            var description = request.Description.Trim();
            cancellation.ThrowIfCancellationRequested();
            var step = new ProcessAgentProgress("request", Attempt: 1, RequestNumber: 1,
                ItemIndex: request.AllowMultiple ? null : 1, ItemCount: request.AllowMultiple ? null : 1);
            var receipt = new ProcessAgentBatchResult {
                AgentID = agent.Id, GenerationAttempts = 1, MemoryUses = memoryUses, Assumptions = assumptions
            };
            var previews = new SortedDictionary<int, (ProcessAgentBatchItem Item, ProcessAgentDraftResult Draft)>();
            var scope = new ProcessScope { InstanceID = context.InstanceID, StationSchemeID = context.StationSchemeID };
            await Report(step);
            Func<string, Task>? reasoning = progress?.IncludeReasoning == true
                ? delta => Report(step with { Stage = "reasoning", ReasoningDelta = delta }) : null;
            Task Output(int count, string preview) => Report(step with { Stage = "output", OutputChars = count, OutputPreview = preview });

            IReadOnlyList<ProcessAgentBatchItem> items;
            try
            {
                if (request.AllowMultiple)
                {
                    items = progress == null ? await agent.GenerateBatchAsync(context, description, request.Answers, [], cancellation)
                        : await agent.GenerateBatchWithProgressAsync(context, description, request.Answers, [], Output,
                            reasoning, progress.IncludePreviews ? PreviewItem : null, cancellation);

                }
                else
                {
                    var intent = progress == null ? await agent.GenerateAsync(context, description, request.Answers, [], cancellation)
                        : await agent.GenerateWithProgressAsync(context, description, request.Answers, [], Output, reasoning, cancellation);
                    items = [new() { Intent = intent, SourceTexts = [description, .. request.Answers] }];
                }
            }
            catch (ProcessAgentOutputException ex)
            {
                if (request.AllowMultiple)
                {
                    receipt.Diagnostics.Add(ex.Message);
                    receipt.RawOutput = ex.RawOutput;
                    receipt.Drafts.AddRange(previews.Values.Select(p => p.Draft));
                    return Ok(receipt);
                }
                return Ok(new ProcessAgentDraftResult { ProcessingMode = ProcessAgentDraftResult.AsGenerated, AgentID = agent.Id,
                    GenerationAttempts = 1, MemoryUses = memoryUses, Assumptions = assumptions, RawOutput = ex.RawOutput, Diagnostics = [ex.Message] });
            }

            for (var i = 0; i < items.Count; i++)
            {
                cancellation.ThrowIfCancellationRequested();
                var item = items[i];
                var index = i + 1;
                var seen = previews.TryGetValue(index, out var preview);
                var samePreview = seen && (ReferenceEquals(preview.Item, item) || (item != null &&
                    preview.Item.ValidationError == item.ValidationError && preview.Item.RawOutput == item.RawOutput &&
                    JsonSerializer.Serialize(preview.Item, JsonOptions) == JsonSerializer.Serialize(item, JsonOptions)));
                var draft = samePreview ? preview.Draft : RenderAgentDraft(item, scope, context.Catalog, receipt);
                if (!request.AllowMultiple) return Ok(draft);
                receipt.Drafts.Add(draft);
                if (!seen && progress?.IncludePreviews == true)
                    await Report(new("preview", ItemIndex: index, ItemCount: items.Count, ProcessName: draft.ProcessName,
                        RequestNumber: step.RequestNumber, Draft: draft));
            }
            return Ok(receipt);

            Task PreviewItem(int index, ProcessAgentBatchItem item)
            {
                if (previews.ContainsKey(index)) return Task.CompletedTask;
                var draft = RenderAgentDraft(item, scope, context.Catalog, receipt);
                previews.Add(index, (item, draft));
                return Report(new("preview", ItemIndex: index, ProcessName: draft.ProcessName, RequestNumber: step.RequestNumber, Draft: draft));
            }
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { return StatusCode(499); }
        catch (ProcessAgentUnavailableException ex) { return StatusCode(ex.StatusCode, new { message = ex.Message }); }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Operation process agent {AgentID} failed.", agent.Id);
            return StatusCode(502, new { message = "作业编排 Agent 未能完成请求，请重试。" });
        }
    }

    private static ProcessAgentDraftResult RenderAgentDraft(ProcessAgentBatchItem? item, ProcessScope scope,
        ProcessCatalog catalog, ProcessAgentBatchResult receipt)
    {
        var intent = item?.ValidationError == null ? item?.Intent : null;
        return new ProcessAgentDraftResult {
            ProcessingMode = ProcessAgentDraftResult.AsGenerated, AgentID = receipt.AgentID, GenerationAttempts = receipt.GenerationAttempts,
            MemoryUses = receipt.MemoryUses, Assumptions = receipt.Assumptions, SourceTexts = item?.SourceTexts, ProcessName = item?.Intent?.Name,
            Intent = intent, Template = intent == null ? null : ProcessAgentCompiler.ToEditorTemplate(intent, scope, catalog),
            RawOutput = item?.RawOutput ?? intent?.OriginalOutput ?? (intent == null ? "null" : null),
            Diagnostics = item?.ValidationError is string error ? [error] : []
        };
    }

    private IActionResult InCurrentAgentScope(ProcessAgentDraftRequest request, string? expectedVersion,
        Func<ProcessScope, ProcessAgentContext, IActionResult> action) =>
        Execute(request, (db, scope) =>
        {
            var current = LoadAgentContext(db, scope, request.CalculationParameterSetID);
            if (expectedVersion is not null && current.ContextVersion != expectedVersion) return StaleAgentContext();
            return action(scope, current);
        });

    private void CheckPreparedDraft(ProcessAgentDraftResult result, OperationProcessTemplate candidate, ProcessAgentContext current)
    {
        var selected = current.ParameterSets.FirstOrDefault(set => set.Id == current.CalculationParameterSetID);
        if (selected is null)
        {
            result.Feasibility = new ProcessFeasibilityResult { Status = "unknown", Summary = "当前站场方案尚无计算参数集，暂时无法判定可行性。" };
            return;
        }
        var check = OperationProcessFeasibility.Check(candidate, current.Catalog, current.RouteTimings, HttpContext.RequestAborted);
        check.CalculationParameterSetID = selected.Id;
        check.CalculationParameterSetName = selected.Name;
        result.Feasibility = check;
    }

    private BadRequestObjectResult UnsupportedAgentSchema() =>
        BadRequest(new { message = $"请使用支持的 Agent 接口版本 schemaVersion={ProcessAgentContext.CurrentVersion}。" });

    private ConflictObjectResult StaleAgentContext() =>
        Conflict(new { message = "站场数据或计算参数已变化，请重新读取上下文并生成草稿。" });

    private static string DefaultAgentID(IConfiguration configuration) => configuration["OperationProcessAgent:DefaultProvider"] ?? "deepseek";

    private IActionResult ReadProviderContext(ProcessScope scope, string? setID, IEnumerable<IOperationProcessAgent> agents, IConfiguration configuration) =>
        Execute(scope, (db, normalized) =>
        {
            var context = LoadAgentContext(db, normalized, setID);
            var ids = agents.Select(agent => agent.Id).ToList();
            if (ids.Any(string.IsNullOrWhiteSpace) || ids.Distinct(StringComparer.Ordinal).Count() != ids.Count)
                throw new ProcessRequestException(503, "作业编排 Agent 的注册 ID 缺失或重复，请检查服务配置。");
            context.Agents = ids;
            context.DefaultAgentID = DefaultAgentID(configuration);
            return Ok(context);
        });

    private static ProcessAgentContext LoadAgentContext(DBConnector db, ProcessScope scope, string? requestedSetID)
    {
        // Keep a consistent snapshot across the host's tables. No read transaction spans a model call.
        db.BeginTransaction();
        try
        {
            const string filter = "WHERE InstanceID = @InstanceID AND StationSchemeID = @StationSchemeID";
            // Older schemes can lack optional layout metadata. Only map the fields needed by this read port.
            var scheme = db.Query<AgentSchemeRow>("""
                SELECT s.*, i.Name AS InstanceName FROM stationscheme s
                JOIN capacityinstance i ON i.ID=s.InstanceID
                WHERE s.InstanceID=@InstanceID AND s.ID=@StationSchemeID
                """, scope)?.FirstOrDefault()
                ?? throw new ProcessRequestException(404, "当前实例下不存在此站场方案。");
            var nodes = db.Query<AgentNodeRow>($"SELECT ID, X, Y, ActualX, ExtraProperties FROM node {filter} ORDER BY ID", scope) ?? [];
            var routes = db.Query<StationRouteRow>($"SELECT ID, `Type`, TrainTypes, Description, StartNodeID, EndNodeID, NodeList, LinkList, CellList, SignalList FROM stationroute {filter} ORDER BY ID", scope) ?? [];
            var links = db.Query<StationLinkRow>($"SELECT ID, Name, FromNodeID, ToNodeID FROM link {filter} ORDER BY ID", scope) ?? [];
            var platforms = db.Query<StationPlatformRow>($"SELECT ID, Name, X, Y, Width, Height FROM platform {filter} AND X IS NOT NULL AND Y IS NOT NULL AND Width > 0 AND Height > 0 ORDER BY ID", scope) ?? [];
            var cells = db.Query<StationCellRow>($"SELECT ID, Name, LinkIDList FROM cell {filter} ORDER BY ID", scope) ?? [];
            var ends = db.Query<StationRouteEndRow>($"SELECT ID, BindingNodeID, `Type`, SegmentTag, SidingTag FROM stationrouteend {filter} ORDER BY ID", scope) ?? [];
            var signals = db.Query<StationSignalRow>($"SELECT ID, Name, `Type`, Direction, BindingNodeID FROM `signal` {filter} ORDER BY ID", scope) ?? [];

            // A read port must not initialize or mutate a newly created scheme's parameter library.
            var sets = db.Query<CalculationParameterSet>($"SELECT ID, Name, IsDefault FROM calculationparameterset {filter} ORDER BY IsDefault DESC, ID", scope) ?? [];
            var set = string.IsNullOrWhiteSpace(requestedSetID) ? sets.FirstOrDefault()
                : sets.FirstOrDefault(item => item.ID == requestedSetID.Trim()) ?? throw new ProcessRequestException(400, "所选计算参数集不存在或不属于当前站场方案。");
            var layout = new ProcessAgentLayout {
                Nodes = nodes.Where(x => !string.IsNullOrWhiteSpace(x.ID)).Select(x =>
                    new ProcessAgentNode(x.ID, NodeName(x.ExtraProperties) ?? $"节点 {x.ID}", x.X, x.Y, x.ActualX)).ToList(),
                Links = links.Where(x => !string.IsNullOrWhiteSpace(x.ID)).Select(x =>
                    new ProcessAgentLink(x.ID, x.Name, x.FromNodeID, x.ToNodeID)).ToList(),
                Platforms = platforms.Where(x => !string.IsNullOrWhiteSpace(x.ID)).Select(x =>
                    new ProcessAgentPlatform(x.ID!, x.Name, x.X, x.Y, x.Width, x.Height)).ToList(),
                Cells = cells.Where(x => !string.IsNullOrWhiteSpace(x.ID)).Select(x =>
                    new ProcessAgentCell(x.ID!, x.Name, ParseIDs(x.LinkIDList))).ToList(),
                Signals = signals.Where(x => !string.IsNullOrWhiteSpace(x.ID)).Select(x =>
                    new ProcessAgentSignal(x.ID!, x.Name, x.Type, x.Direction, x.BindingNodeID)).ToList(),
                RouteEnds = ends.Where(x => !string.IsNullOrWhiteSpace(x.ID)).Select(x =>
                    new ProcessAgentRouteEnd(x.ID!, x.BindingNodeID, x.Type, x.SegmentTag, x.SidingTag)).ToList(),
                RoutePaths = routes.Where(x => !string.IsNullOrWhiteSpace(x.ID)).Select(x =>
                    new ProcessAgentRoutePath(x.ID!, ParseIDs(x.NodeList, preservePath: true), ParseIDs(x.LinkList, preservePath: true),
                        ParseIDs(x.CellList), ParseIDs(x.SignalList), string.IsNullOrWhiteSpace(x.TrainTypes) ? null : ParseIDs(x.TrainTypes))).ToList()
            };
            var timings = set is null ? new Dictionary<string, ProcessRouteTiming>() : OperationProcessFeasibilityParameters.Load(db, scope, set.ID);
            foreach (var timing in timings.Values)
                if (timing.OperationTimeSeconds is double seconds && !double.IsFinite(seconds)) timing.OperationTimeSeconds = null;
            var catalog = BuildCatalog(layout.Nodes.Select(x => new ProcessCatalogNode { Id = x.Id, Name = x.Name }), routes);
            var context = new ProcessAgentContext {
                InstanceID = scope.InstanceID, InstanceName = scheme.InstanceName, StationSchemeID = scope.StationSchemeID, StationSchemeName = scheme.Name ?? scope.StationSchemeID,
                SchemeStationType = ReadSchemeStationType(scheme.LayoutMetadata),
                Layout = layout, Catalog = catalog, References = ProcessAgentReferences.Load(db, scope, catalog),
                ParameterSets = sets.Select(x => new ProcessAgentParameterSet(x.ID, x.Name, x.IsDefault)).ToList(),
                CalculationParameterSetID = set?.ID ?? "", RouteTimings = new SortedDictionary<string, ProcessRouteTiming>(timings, StringComparer.Ordinal)
            };
            context.ContextVersion = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(context, JsonOptions)));
            return context;
        }
        finally { db.Rollback(); }
    }

    private sealed class AgentSchemeRow
    {
        public string? InstanceName { get; set; }
        public string? Name { get; set; }
        public string? LayoutMetadata { get; set; }
    }

    private static string? ReadSchemeStationType(string? metadata)
    {
        if (string.IsNullOrWhiteSpace(metadata)) return null;
        try
        {
            using var document = JsonDocument.Parse(metadata);
            if (document.RootElement.ValueKind == JsonValueKind.Object &&
                document.RootElement.TryGetProperty("stationType", out var value) && value.ValueKind == JsonValueKind.String)
            {
                var type = value.GetString();
                return ProcessAgentStationType.IsSupported(type) ? type : null;
            }
        }
        catch (JsonException) { /* Historical layouts can have unstructured metadata. */ }
        return null;
    }

    private sealed class AgentNodeRow
    {
        public string ID { get; set; } = "";
        public double X { get; set; }
        public double Y { get; set; }
        public double? ActualX { get; set; }
        public string? ExtraProperties { get; set; }
    }

    private static string? NodeName(string? properties)
    {
        if (string.IsNullOrWhiteSpace(properties)) return null;
        try
        {
            using var doc = JsonDocument.Parse(properties);
            if (doc.RootElement.ValueKind == JsonValueKind.Object)
                foreach (var key in new[] { "name", "Name", "description", "Description" })
                    if (doc.RootElement.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String
                        && !string.IsNullOrWhiteSpace(value.GetString())) return value.GetString();
        }
        catch (JsonException) { /* Older layouts can have unstructured extra properties. */ }
        return null;
    }
}
