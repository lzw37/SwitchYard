using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

public sealed class ProcessAgentModelOptions
{
    public const int MaxTimeoutSeconds = 3600;

    // Same backend configuration section and chat-completions contract as nstd.ui.
    public bool Enabled { get; set; }
    public string Endpoint { get; set; } = "https://api.deepseek.com/chat/completions";
    public string Model { get; set; } = "deepseek-v4-flash";
    public string ApiKey { get; set; } = "";
    public bool RequireApiKey { get; set; } = true;
    public int TimeoutSeconds { get; set; } = MaxTimeoutSeconds;
}

public sealed class DeepSeekOperationProcessAgent(HttpClient client, IOptionsSnapshot<ProcessAgentModelOptions> options)
    : IOperationProcessAgent
{
    public string Id => "deepseek";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        NumberHandling = JsonNumberHandling.Strict,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };

    private const string Instructions = """
        你是 SwitchYard 的作业过程编排 Agent。你负责根据本次 description、answers、站场数据和检索到的 Markdown 记忆生成完整意图。
        每个作业过程使用以下 intent 格式。questions 始终为 []。原文省略的业务条件采用记忆中适用的默认值。站场实测值与已配置参数取自本次输入；缺失的保留缺失，可在 description 简述缺项。禁止向用户追问。
        intent 示例仅说明字段与引用格式（实际数值与 ID 均取自本次输入）：
        {"name":"模板名","description":"作业及依据","activities":[{"key":"a","name":"接车","type":"Arrival","minDuration":3,"maxDuration":3,"routeIDs":["接车进路ID"],"sourceText":"用户原文片段"},{"key":"b","name":"停留","type":"Dwelling","minDuration":8,"maxDuration":8,"routeIDs":["停留进路ID"],"sourceText":"用户原文片段"}],"precedences":[{"leadingEvent":"a.end","followingEvent":"b.start","interval":0,"isExact":true,"sourceText":"用户原文片段"}],"questions":[]}
        key 以 ASCII 字母开头，至多 64 个字符，后续可用字母、数字、减号、下划线。每项活动及次序的 sourceText 必须逐字摘自本次描述或补充答复，可引用整句。每个事件引用必须指向本次活动。
        每条次序都写成 A.end → B.start，其中 A、B 是不同活动。即使参考模板中有其他方向的连线，生成时也遵守此规则。并行分支各自保留实际前置条件。
        事件共用某停留活动的锚时，用可选的 eventAnchorBindings 单独表示空间关系。例如 {"event":"oldFirst.start","dwellingKey":"main"} 把原机离车首程起点绑定到本过程 main 停留活动的锚；新机到车末程用 newLast.end。将这些对象放入数组，使用实际活动 key，保留原摘挂时间间隔。
        memories 包含适用的 procedural（方法）、semantic（业务规则）及结构化的 stopoverDefaults。根据用户的作业情形自主选择活动、候选进路、完整时长和次序。参考模板 references 仅提供本站用户允许使用的示例；用户明确的作业、方向、股道和时长优先。站场资源名称仅用于识别事实。
        从 routes 取与活动类型完全一致的实际 ID（Arrival、Dwelling、Departure、Through、Shunting、Locomotive）。每条记录的 start/end 给出站图上的节点名称和横坐标，linkNames 是该进路实际经过的线路名称。依据 layout.routeEnds 的区间与股道标签、routePaths 的节点和线路顺序选择候选。
        按物理股道、端点、行别及活动类型列出符合业务要求的候选进路。layout.routePaths[].trainTypes 是进路配置的适用车型；对列车及车列活动分别核对客货列车或车体类别。停留进路可沿两个方向使用。命名方向“A至B”按本站区间标记匹配起点与终点。
        按本次站型的记忆区分整列动车组出入段、单机出入机务段和调车转线。高铁站停站通过须异端贯通，立即折返须经同一咽喉及同一股道端点接发，动车组出入段只在相应的接车或发车一端走段口。遇到作业清单，以各活动的主体、位置和事件条件编排；车列在股道上的停留可覆盖其间的机车作业。不同站型的时长、牵引端和股道默认值只适用于其规定情形。
        直接提交一次生成的编排 JSON 供用户查看和编辑。跳过自检、二次审查、组合试排和可行性判断。
        “左端”“右端”按站场图横坐标 x 判别，x 向右增加；接车看外部起点，发车看外部终点，通过看起点与终点。上行/下行是独立的行别条件，根据进路标记筛选。股道类别以实际线路名为准。高铁站的停留/通过类别、明确股道例外与默认进路选择按所给 Markdown 执行。
        活动时长以非负分钟表示。保留用户明确给出的 minDuration 和 maxDuration，固定时长填相同上下限。只补缺失的界限，0 是有效值。移动作业先从本项候选进路已配置的 routeOperationSeconds 取最小或最大秒数并除以 60。
        停留作业以及缺少进路作业时间的移动作业，按检索到的 Markdown 记忆自动采用适用的业务默认值或同类样例时长。先用适用的站型惯例。需要样例时，优先用 references 中已获准参考且匹配本活动的本站样例，再用记忆中的同类样例。按作业情形、主体、阶段及记忆规定的方向条件匹配，填写对应上下限，并在 description 注明依据。只给一端时，另一端须与已给界限相容。没有适用依据的界限填 null。样例时长只用于活动，进路作业秒数、资源占用参数以及缺少的进路 ID 保持原样。startTime/endTime 仅用于原文规定的、相对于模板起点的固定时刻。
        同一列车的接车结束→停留开始、停留结束→发车开始，两条直接衔接均须 isExact=true。interval 单位为分钟，按原文的衔接间隔填写，省略填 0。停留时长单独填在 Dwelling 活动。其他关系按原文表达：仅指定先后为最小零间隔，至少 N 分钟为 isExact=false；并行保留为并行。
        实在找不到满足要求的实际资源时，保留原文相关活动、填写能够确定的字段，让对应 routeIDs 为空并在 description 说明缺少的资源。不得虚构 ID 或未经授权放宽约束。
        """;

    private const string BatchInstructions = """
        本次响应结构为 {"processes":[{"sourceTexts":["本项的用户原文片段","适用的共用条件原文"],"intent":{...}}]}。
        从整段 description 和 answers 识别所有独立请求，依原文顺序逐个给出完整 intent，明确要求的个数须全部覆盖。枚举、分句、换行、自然段都可表达不同过程。
        一列车依次接车、停留、发车仍是一个过程，同一作业的多条候选股道仍在同一活动的 routeIDs。用户要求分别生成多个情形或多个方向时，每个情形或方向独立成项，分别命名。
        用户只概括提到“高铁站五种作业情形”时，依据记忆分别生成停站通过、不停站通过、立即折返、出入段始发、出入段终到，名称写出相应情形。
        每项 sourceTexts 填本项专属原文及适用于它的共用原文，逐字摘录并保留运行方向、时长、股道等条件。跨项共用条件可重复引用；只描述其他过程的语句属于相应的项目。
        每项活动或次序的 sourceText 必须是该项 sourceTexts 之一或其中连续的原文片段。按记忆补足的活动和次序可直接复用本项对应的原文整句，默认值的说明写在 description 中。活动 key 与事件引用仅在所属 intent 内使用。
        只要求一个过程也返回含一个元素的 processes。返回一个 JSON 对象，不用 Markdown 围栏。
        """;

    public Task<ProcessAgentIntent> GenerateAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, CancellationToken token) =>
        GenerateWithProgressAsync(context, description, answers, feedback, null, token);

    public Task<ProcessAgentIntent> GenerateWithProgressAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, Func<int, string, Task>? onOutput, CancellationToken token) =>
        GenerateWithProgressAsync(context, description, answers, feedback, onOutput, null, token);

    public async Task<ProcessAgentIntent> GenerateWithProgressAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, Func<int, string, Task>? onOutput,
        Func<string, Task>? onReasoning, CancellationToken token)
    {
        var content = await RequestAsync(context, description, answers,
            Instructions + "\n本次直接返回一个完整的 intent JSON 对象。", onOutput, onReasoning, null, token);
        try
        {
            var intent = JsonSerializer.Deserialize<ProcessAgentIntent>(UnwrapFence(content), Json) ?? throw new JsonException();
            intent.OriginalOutput = content;
            return intent;
        }
        catch (JsonException)
        {
            throw new ProcessAgentOutputException("模型输出无法转为编辑器意图，已保留生成原文。", content);
        }
    }

    public Task<IReadOnlyList<ProcessAgentBatchItem>> GenerateBatchAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, CancellationToken token) =>
        GenerateBatchWithProgressAsync(context, description, answers, feedback, null, token);

    public Task<IReadOnlyList<ProcessAgentBatchItem>> GenerateBatchWithProgressAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, Func<int, string, Task>? onOutput, CancellationToken token) =>
        GenerateBatchWithProgressAsync(context, description, answers, feedback, onOutput, null, null, token);

    public async Task<IReadOnlyList<ProcessAgentBatchItem>> GenerateBatchWithProgressAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, Func<int, string, Task>? onOutput,
        Func<string, Task>? onReasoning, Func<int, ProcessAgentBatchItem, Task>? onItem, CancellationToken token)
    {
        var preview = onItem == null ? null : new ProcessAgentBatchPreviewReader();
        async Task SendCompletedItems(string delta)
        {
            foreach (var (index, item) in preview!.Append(delta)) await onItem!(index, item);
        }
        var content = await RequestAsync(context, description, answers, Instructions + "\n" + BatchInstructions,
            onOutput, onReasoning, preview == null ? null : SendCompletedItems, token);
        return DecodeBatchOutput(content);
    }

    internal static IReadOnlyList<ProcessAgentBatchItem> DecodeBatchOutput(string content)
    {
        try
        {
            using var document = ProcessAgentBatchPreviewReader.ParseDocument(UnwrapFence(content));
            var root = document.RootElement;
            if (root.ValueKind == JsonValueKind.Object)
            {
                foreach (var property in root.EnumerateObject())
                    if (property.NameEquals("processes"))
                    {
                        root = property.Value;
                        break;
                    }
            }
            if (root.ValueKind == JsonValueKind.Array)
                return root.EnumerateArray().Select(DecodeBatchItem).ToList();
            if (root.ValueKind == JsonValueKind.Object)
                return [DecodeBatchItem(root)];
            throw new JsonException();
        }
        catch (JsonException)
        {
            throw new ProcessAgentOutputException("模型输出无法转为作业列表，已保留生成原文。", content);
        }
    }

    internal static ProcessAgentBatchItem DecodeBatchItem(JsonElement json)
    {
        var intentJson = json;
        List<string> sources = [];
        try
        {
            if (json.ValueKind != JsonValueKind.Object) throw new JsonException();
            if (json.TryGetProperty("intent", out var nested))
            {
                intentJson = nested;
                if (json.TryGetProperty("sourceTexts", out var sourceTexts))
                {
                    if (sourceTexts.ValueKind == JsonValueKind.Array && sourceTexts.EnumerateArray().All(v => v.ValueKind == JsonValueKind.String))
                        sources = sourceTexts.EnumerateArray().Select(v => v.GetString()!).ToList();
                }
            }
            var intent = intentJson.Deserialize<ProcessAgentIntent>(Json) ?? throw new JsonException();
            return new() { SourceTexts = sources, Intent = intent, RawOutput = json.GetRawText() };
        }
        catch (JsonException)
        {
            var name = intentJson.ValueKind == JsonValueKind.Object && intentJson.TryGetProperty("name", out var field) &&
                field.ValueKind == JsonValueKind.String ? field.GetString() : null;
            return new() { Intent = new() { Name = name ?? "" }, SourceTexts = sources, RawOutput = json.GetRawText(),
                ValidationError = "本项无法转为编辑器意图，已保留生成原文。" };
        }
    }

    private async Task<string> RequestAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, string instructions, Func<int, string, Task>? onOutput,
        Func<string, Task>? onReasoning, Func<string, Task>? onContent, CancellationToken token)
    {
        var settings = options.Value;
        if (!settings.Enabled || string.IsNullOrWhiteSpace(settings.Model)
            || !Uri.TryCreate(settings.Endpoint, UriKind.Absolute, out var endpoint)
            || (endpoint.Scheme != Uri.UriSchemeHttps && endpoint.Scheme != Uri.UriSchemeHttp)
            || (settings.RequireApiKey && string.IsNullOrWhiteSpace(settings.ApiKey)))
            throw new ProcessAgentUnavailableException(503, "DeepSeek 尚未配置。请在服务端启用模型，检查接口地址、模型名称与密钥。");

        var layout = context.Layout;
        var nodes = layout.Nodes.ToDictionary(node => node.Id);
        var paths = layout.RoutePaths.ToDictionary(path => path.RouteID);
        var links = layout.Links.ToDictionary(link => link.Id);
        var userInput = JsonSerializer.Serialize(new
        {
            description, answers, context.StationType, context.InstanceName, context.StationSchemeName, context.CalculationParameterSetID,
            routes = context.Catalog.Routes.Select(route => new
            {
                route.Id, route.Name, route.Type, route.StartNodeID, route.EndNodeID,
                start = Endpoint(route.StartNodeID), end = Endpoint(route.EndNodeID),
                linkNames = paths.GetValueOrDefault(route.Id)?.LinkIDs.Select(id => links.GetValueOrDefault(id)?.Name)
            }),
            layout, context.References, context.Memories,
            routeOperationSeconds = context.RouteTimings.ToDictionary(row => row.Key, row => row.Value.OperationTimeSeconds)
        }, Json);
        object? Endpoint(string? id) => id != null && nodes.TryGetValue(id, out var node) ? new { node.Name, node.X } : null;

        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint)
        {
            Content = JsonContent.Create(new
            {
                model = settings.Model.Trim(),
                stream = onOutput != null || onReasoning != null || onContent != null,
                messages = new[] { new { role = "system", content = instructions }, new { role = "user", content = userInput } }
            }, options: Json)
        };
        if (!string.IsNullOrWhiteSpace(settings.ApiKey))
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.ApiKey.Trim());

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(settings.TimeoutSeconds, 5, ProcessAgentModelOptions.MaxTimeoutSeconds)));
        try
        {
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            if (!response.IsSuccessStatusCode)
                throw new ProcessAgentUnavailableException(502, $"DeepSeek 调用失败（HTTP {(int)response.StatusCode}），请检查服务端模型配置或稍后重试。");
            await using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
            string content;
            if ((onOutput != null || onReasoning != null || onContent != null) && string.Equals(response.Content.Headers.ContentType?.MediaType, "text/event-stream", StringComparison.OrdinalIgnoreCase))
                content = await ReadStreamedCompletionAsync(stream, onOutput, onReasoning, onContent, deadline.Token);
            else
            {
                // Some compatible gateways still return an ordinary completion when asked to stream.
                using var envelope = await JsonDocument.ParseAsync(stream, cancellationToken: deadline.Token);
                content = await ReadCompletionAsync(envelope.RootElement, onReasoning);
                if (onOutput != null && content.Length > 0)
                    await onOutput(content.Length, Preview(content[^Math.Min(content.Length, PreviewLength)..]));
            }
            return content;
        }
        catch (JsonException)
        {
            throw new ProcessAgentUnavailableException(502, "无法读取 DeepSeek 响应。");
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new ProcessAgentUnavailableException(504, "DeepSeek 请求超时，请稍后重试。");
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException)
        {
            throw new ProcessAgentUnavailableException(502, "无法读取 DeepSeek 响应，请检查模型服务连接。");
        }
    }

    private const int PreviewLength = 320;
    private static string Preview(string tail) => tail.Length > 0 && char.IsLowSurrogate(tail[0]) ? tail[1..] : tail;

    private static async Task<string> ReadStreamedCompletionAsync(Stream stream, Func<int, string, Task>? onOutput,
        Func<string, Task>? onReasoning, Func<string, Task>? onContent, CancellationToken token)
    {
        using var reader = new StreamReader(stream, Encoding.UTF8);
        var content = new StringBuilder();
        var eventData = new StringBuilder();
        var receivedDelta = false;
        while (true)
        {
            var line = await reader.ReadLineAsync(token);
            if (line is { Length: > 0 })
            {
                if (line.StartsWith("data:", StringComparison.Ordinal))
                {
                    if (eventData.Length > 0) eventData.Append('\n');
                    eventData.Append(line.AsSpan(5).TrimStart(' '));
                }
                continue;
            }

            if (eventData.Length > 0)
            {
                var data = eventData.ToString();
                eventData.Clear();
                if (data.Trim() == "[DONE]") return content.ToString();
                using var chunk = JsonDocument.Parse(data);
                if (ReadDeltaChoice(chunk.RootElement) is not { } choice) continue;
                var delta = choice.GetProperty("delta");
                await ReportReasoningAsync(delta, onReasoning);
                var text = ReadContentDelta(delta);
                if (!receivedDelta || text.Length > 0)
                {
                    receivedDelta = true;
                    content.Append(text);
                    if (onOutput != null)
                    {
                        var length = Math.Min(content.Length, PreviewLength);
                        await onOutput(content.Length, Preview(content.ToString(content.Length - length, length)));
                    }
                    if (text.Length != 0 && onContent != null) await onContent(text);
                }
            }
            if (line == null)
            {
                if (content.Length > 0) throw new ProcessAgentOutputException("DeepSeek 输出流中断，已保留收到的编排原文。", content.ToString());
                throw new ProcessAgentUnavailableException(502, "DeepSeek 输出流意外中断。");
            }
        }
    }

    private static JsonElement? ReadDeltaChoice(JsonElement chunk)
    {
        if (chunk.ValueKind != JsonValueKind.Object || chunk.TryGetProperty("error", out _) ||
            !chunk.TryGetProperty("choices", out var choices) || choices.ValueKind != JsonValueKind.Array)
            throw new ProcessAgentUnavailableException(502, "DeepSeek 输出流返回了异常响应。");
        if (choices.GetArrayLength() == 0) return null; // Usage-only event.
        var choice = choices[0];
        if (choice.ValueKind != JsonValueKind.Object || !choice.TryGetProperty("delta", out var delta) || delta.ValueKind != JsonValueKind.Object)
            throw new ProcessAgentOutputException("DeepSeek 输出流缺少有效的文本增量。");
        return choice;
    }

    private static Task ReportReasoningAsync(JsonElement message, Func<string, Task>? onReasoning) =>
        onReasoning != null && message.TryGetProperty("reasoning_content", out var value) &&
        value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 0 } text
            ? onReasoning(text) : Task.CompletedTask;

    private static string ReadContentDelta(JsonElement delta)
    {
        if (!delta.TryGetProperty("content", out var text) || text.ValueKind == JsonValueKind.Null) return string.Empty;
        if (text.ValueKind != JsonValueKind.String) throw new ProcessAgentOutputException("DeepSeek 编排输出应为文本。");
        return text.GetString()!;
    }

    private static async Task<string> ReadCompletionAsync(JsonElement root, Func<string, Task>? onReasoning)
    {
        if (root.ValueKind == JsonValueKind.Object)
        {
            if (root.TryGetProperty("choices", out var choices) && choices.ValueKind == JsonValueKind.Array
                && choices.GetArrayLength() > 0 && choices[0].ValueKind == JsonValueKind.Object
                && choices[0].TryGetProperty("message", out var message) && message.ValueKind == JsonValueKind.Object)
            {
                await ReportReasoningAsync(message, onReasoning);
                if (message.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.String)
                    return content.GetString()!;
            }
            if (root.TryGetProperty("output_text", out var text) && text.ValueKind == JsonValueKind.String)
                return text.GetString()!;
        }
        throw new ProcessAgentOutputException("模型响应缺少文本形式的编排 JSON。");
    }

    private static string UnwrapFence(string text)
    {
        var trimmed = text.Trim();
        var firstLine = trimmed.IndexOf('\n');
        if (firstLine > 0 && trimmed[..firstLine].TrimEnd() is "```json" or "```"
            && trimmed.EndsWith("```", StringComparison.Ordinal))
            return trimmed[(firstLine + 1)..^3].Trim();
        return trimmed;
    }
}
