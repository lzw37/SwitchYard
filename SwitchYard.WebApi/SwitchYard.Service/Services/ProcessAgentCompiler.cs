using System.Text.RegularExpressions;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Compiles any v1 agent's intent against the authorized host catalog, without persisting anything.</summary>
public static partial class ProcessAgentCompiler
{
    [GeneratedRegex(@"\A[A-Za-z][A-Za-z0-9_-]{0,63}\z", RegexOptions.CultureInvariant)]
    private static partial Regex ActivityKey();

    public static ProcessAgentDraftResult Compile(ProcessAgentIntent intent, ProcessScope scope, ProcessCatalog catalog)
    {
        var result = new ProcessAgentDraftResult { Intent = intent };
        if (intent.Questions is null || intent.Activities is null || intent.Precedences is null ||
            intent.Questions.Any(string.IsNullOrWhiteSpace) || intent.Activities.Any(a => a is null) ||
            intent.Precedences.Any(p => p is null))
        {
            result.Diagnostics.Add("activities、precedences 和 questions 必须是有效数组。");
            return result;
        }
        result.Questions.AddRange(intent.Questions.Distinct(StringComparer.Ordinal));
        if (result.Questions.Count > 0) return result;

        if (intent.Activities.Count == 0 || intent.Activities.Count > 2000 || intent.Precedences.Count > 10000)
        {
            result.Diagnostics.Add("作业过程需要 1–2000 项活动，最多包含 10000 条次序。");
            return result;
        }
        var template = NewTemplate(intent, scope);
        var eventIDs = new Dictionary<string, string?>(StringComparer.Ordinal);
        for (var i = 0; i < intent.Activities.Count; i++)
        {
            var activity = intent.Activities[i];
            var id = $"activity-{i + 1}";
            var start = $"{id}-start";
            var end = $"{id}-end";
            if (activity.Key is null || !ActivityKey().IsMatch(activity.Key))
            {
                result.Diagnostics.Add($"第 {i + 1} 个活动的 key 必须以英文字母开头，仅含字母、数字、下划线或连字符，最长 64 个字符。");
            }
            else if (!eventIDs.TryAdd($"{activity.Key}.start", start))
            {
                result.Diagnostics.Add($"活动 key“{activity.Key}”重复。");
            }
            else eventIDs.Add($"{activity.Key}.end", end);
            if (string.IsNullOrWhiteSpace(activity.SourceText))
                result.Diagnostics.Add($"活动 {activity.Key} 缺少对应的原文片段。");
            if (!activity.MinDuration.HasValue || !activity.MaxDuration.HasValue)
            {
                var missing = (activity.MinDuration.HasValue, activity.MaxDuration.HasValue) switch
                {
                    (true, false) => "最长", (false, true) => "最短", _ => "最短和最长"
                };
                result.Questions.Add($"“{activity.Name}”的{missing}持续时间是多少分钟？");
            }
            if (activity.RouteIDs is null || activity.RouteIDs.Count == 0)
                result.Questions.Add($"“{activity.Name}”允许使用当前站场的哪些进路？");
            if (string.IsNullOrWhiteSpace(activity.Type))
                result.Questions.Add($"“{activity.Name}”属于哪种作业活动？");
            AppendActivity(template, activity, id, start, end, activity.MinDuration.GetValueOrDefault(), activity.MaxDuration.GetValueOrDefault());
        }

        var seenPrecedences = new HashSet<(string, string, double, bool)>();
        for (var i = 0; i < intent.Precedences.Count; i++)
        {
            var link = intent.Precedences[i];
            var label = $"第 {i + 1} 条次序";
            if (string.IsNullOrWhiteSpace(link.SourceText))
                result.Diagnostics.Add($"{label}缺少对应的原文片段。");
            if (eventIDs.GetValueOrDefault(link.LeadingEvent ?? "") is not string from ||
                eventIDs.GetValueOrDefault(link.FollowingEvent ?? "") is not string to)
            {
                result.Diagnostics.Add($"{label}引用了未知事件“{link.LeadingEvent} → {link.FollowingEvent}”，请使用已有活动的 key.start 或 key.end。");
                continue;
            }
            if (link.Interval is not double interval || link.IsExact is not bool exact)
            {
                result.Diagnostics.Add($"{label}须明确填写 interval（分钟）和 isExact（严格等于或至少）。");
                continue;
            }
            if (!seenPrecedences.Add((from, to, interval, exact)))
                result.Diagnostics.Add($"{label}与已有次序重复。");
            template.Precedences.Add(new()
            {
                Id = $"precedence-{i + 1}", LeadingEvent = from, FollowingEvent = to,
                Interval = interval, IsExact = exact
            });
        }
        if (result.Questions.Count > 0) return result;

        if (BindDwellingAnchors(template, intent.EventAnchorBindings, eventIDs) is string anchorError)
            result.Diagnostics.Add(anchorError);
        result.Diagnostics.AddRange(OperationProcessValidator.Validate(template, catalog));
        if (result.Diagnostics.Count > 0) return result;
        ArrangeActivities(template, catalog);
        result.Template = template;
        return result;
    }

    // Project the model's intent into editor fields. The caller always retains the original intent.
    // Missing fields that the editor cannot represent stay in the original instead of becoming zero.
    public static OperationProcessTemplate? ToEditorTemplate(ProcessAgentIntent intent, ProcessScope scope, ProcessCatalog catalog)
    {
        if (intent.Activities == null || intent.Precedences == null) return null;
        var template = NewTemplate(intent, scope);
        var targets = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var activity in intent.Activities)
        {
            if (activity == null || activity.MinDuration is not double minimum || activity.MaxDuration is not double maximum ||
                activity.Name == null || activity.Type == null || activity.RouteIDs == null || activity.RouteIDs.Any(id => id == null))
                return null;
            var id = $"activity-{template.Activities.Count + 1}";
            var start = id + "-start";
            var end = id + "-end";
            AppendActivity(template, activity, id, start, end, minimum, maximum);
            if (activity.Key == null) continue;
            // Duplicate keys only prevent drawing a link when that link needs the ambiguous key.
            if (!targets.TryAdd(activity.Key + ".start", start)) targets[activity.Key + ".start"] = null;
            if (!targets.TryAdd(activity.Key + ".end", end)) targets[activity.Key + ".end"] = null;
        }
        foreach (var link in intent.Precedences)
        {
            if (link?.LeadingEvent == null || link.FollowingEvent == null || link.Interval is not double gap || link.IsExact is not bool exact ||
                targets.GetValueOrDefault(link.LeadingEvent) is not string from || targets.GetValueOrDefault(link.FollowingEvent) is not string to)
                return null;
            template.Precedences.Add(new() { Id = $"precedence-{template.Precedences.Count + 1}", LeadingEvent = from,
                FollowingEvent = to, Interval = gap, IsExact = exact });
        }
        if (BindDwellingAnchors(template, intent.EventAnchorBindings, targets) != null) return null;
        ArrangeActivities(template, catalog);
        return template;
    }

    private static string? BindDwellingAnchors(OperationProcessTemplate template, List<ProcessAgentEventAnchorBinding>? bindings,
        IReadOnlyDictionary<string, string?> eventIDs)
    {
        OperationProcessDwellingAnchors.Refresh(template);
        if (bindings is not { Count: > 0 }) return null;

        var activities = template.Activities.ToDictionary(activity => activity.Id);
        var events = template.Events.ToDictionary(ev => ev.Id);
        var dwellingAnchors = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var anchor in template.Anchors)
        {
            var dwelling = activities[anchor.DwellingActivityID!];
            dwellingAnchors[dwelling.StartEvent] = anchor.Id;
            dwellingAnchors[dwelling.EndEvent] = anchor.Id;
        }
        foreach (var binding in bindings)
        {
            if (binding?.Event is not { Length: > 0 } reference || eventIDs.GetValueOrDefault(reference) is not string eventID)
                return $"共锚引用了未知或不唯一的事件“{binding?.Event}”。";
            if (string.IsNullOrEmpty(binding.DwellingKey) || eventIDs.GetValueOrDefault(binding.DwellingKey + ".start") is not string start ||
                !dwellingAnchors.TryGetValue(start, out var anchorID))
                return $"事件“{reference}”引用的“{binding.DwellingKey}”必须是本作业中唯一的停留活动。";
            if (dwellingAnchors.TryGetValue(eventID, out var owned))
            {
                if (owned != anchorID) return $"停留事件“{reference}”须使用自身活动的锚。";
                continue;
            }
            var target = events[eventID];
            if (target.AnchorList.Any(id => id != anchorID && !target.AutomaticAnchorIDs.Contains(id)))
                return $"事件“{reference}”绑定了多个不同的停留活动。";
            // An explicit spatial binding is an editor-managed choice and survives recomputing temporal adjacency.
            target.AnchorList = [anchorID];
            target.AutomaticAnchorIDs.Clear();
        }
        return null;
    }

    private static OperationProcessTemplate NewTemplate(ProcessAgentIntent intent, ProcessScope scope)
    {
        return new OperationProcessTemplate
        {
            Id = $"process-{Guid.NewGuid():N}",
            InstanceID = scope.InstanceID,
            StationSchemeID = scope.StationSchemeID,
            Name = intent.Name,
            Description = intent.Description ?? ""
        };
    }

    private static void AppendActivity(OperationProcessTemplate template, ProcessAgentActivity activity,
        string id, string start, string end, double minimum, double maximum)
    {
        template.Activities.Add(new ProcessActivity
        {
            Id = id, Name = activity.Name, Type = activity.Type, StartEvent = start, EndEvent = end,
            MinDuration = minimum, MaxDuration = maximum,
            RouteList = activity.RouteIDs?.ToList() ?? []
        });
        // Event labels add two characters to activity names. Keep the domain's 200-character limit.
        var label = activity.Name ?? "";
        if (label.Length > 198) label = label[..(char.IsHighSurrogate(label[197]) ? 197 : 198)];
        template.Events.Add(new() { Id = start, Name = $"{label}开始", Time = activity.StartTime });
        template.Events.Add(new() { Id = end, Name = $"{label}结束", Time = activity.EndTime });
    }

    // Use event dependencies for the visual layout. Activity edges advance a column; precedence edges preserve it.
    // Independent or simultaneous activities occupy separate rows without introducing any time constraints.
    private static void ArrangeActivities(OperationProcessTemplate template, ProcessCatalog catalog)
    {
        var successors = template.Events.ToDictionary(e => e.Id, _ => new List<(string Target, int Width)>());
        var incoming = template.Events.ToDictionary(e => e.Id, _ => 0);
        var columns = template.Events.ToDictionary(e => e.Id, _ => 0);
        void Connect(string from, string to, int width)
        {
            successors[from].Add((to, width));
            incoming[to]++;
        }
        foreach (var activity in template.Activities) Connect(activity.StartEvent, activity.EndEvent, 1);
        foreach (var link in template.Precedences) Connect(link.LeadingEvent, link.FollowingEvent, 0);
        var ready = new Queue<string>(incoming.Keys.Where(id => incoming[id] == 0));
        while (ready.TryDequeue(out var from))
        {
            foreach (var (target, width) in successors[from])
            {
                columns[target] = Math.Max(columns[target], columns[from] + width);
                if (--incoming[target] == 0) ready.Enqueue(target);
            }
        }
        var names = catalog.Routes.ToDictionary(r => r.Id, r => r.Name);
        var nextY = new Dictionary<int, int>();
        foreach (var activity in template.Activities)
        {
            var column = columns[activity.StartEvent];
            var rowY = nextY.GetValueOrDefault(column, 70);
            activity.X = 70 + column * 310;
            activity.Y = rowY;
            var characters = 7 + activity.RouteList.Sum(routeID => (names.GetValueOrDefault(routeID) ?? routeID).Length + 1);
            nextY[column] = rowY + 170 + ((characters + 12) / 13) * 18;
        }
    }
}
