using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Bounded route search plus exact difference constraints and resource-order branching.
/// A success includes a witness; infeasible is returned only after exhausting all complete choices.</summary>
public static class OperationProcessFeasibility
{
    public static ProcessFeasibilityResult Check(OperationProcessTemplate source, ProcessCatalog catalog,
        IReadOnlyDictionary<string, ProcessRouteTiming> timings, CancellationToken cancellationToken = default,
        TimeSpan? timeLimit = null) => new Search(source, catalog, timings, cancellationToken,
            timeLimit ?? TimeSpan.FromSeconds(10)).Run();

    private sealed record Edge(int From, int To, double Minimum, ProcessFeasibilityIssue Issue);
    private sealed record Option(ProcessActivity Activity, ProcessCatalogRoute Route, ProcessRouteTiming Timing,
        HashSet<string> Starts, HashSet<string> Ends);
    private sealed record Occupation(Option Option, ProcessOccupationTiming Timing);
    private sealed class SearchLimit : Exception;

    private sealed class Search(OperationProcessTemplate source, ProcessCatalog catalog,
        IReadOnlyDictionary<string, ProcessRouteTiming> timings, CancellationToken cancellationToken, TimeSpan limit)
    {
        private const double Epsilon = 1e-7;
        private readonly Stopwatch watch = Stopwatch.StartNew();
        private readonly ProcessFeasibilityResult result = new();
        private readonly List<ProcessFeasibilityIssue> failures = new();
        private readonly List<ProcessFeasibilityIssue> warnings = new();
        private readonly List<Edge> edges = new();
        private readonly List<List<Option>> options = new();
        private readonly List<Option> chosen = new();
        private OperationProcessTemplate template = null!;
        private Dictionary<string, int> events = new();
        private int work;
        private bool incomplete;

        private void Tick()
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (++work > 2_000_000 || watch.Elapsed >= limit) throw new SearchLimit();
        }

        public ProcessFeasibilityResult Run()
        {
            try
            {
                var invalid = OperationProcessValidator.ValidateForStorage(source);
                if (invalid.Count > 0) return Finish("invalid", "模板结构需要完善。", invalid.Select(message => Issue("structure", message)));
                template = JsonSerializer.Deserialize<OperationProcessTemplate>(JsonSerializer.Serialize(source))!;
                if (template.Activities.Count == 0) return Finish("invalid", "请先添加活动。", [Issue("structure", "当前模板没有活动。")]);
                if (template.Activities.Count > 100 || template.Events.Count > 250 || template.Precedences.Count > 1000 ||
                    template.Activities.Sum(a => a.RouteList.Count) > 2000)
                    return Finish("unknown", "模板规模超过本次交互检测范围，请拆分模板或缩小备选范围。", []);
                Tick();
                OperationProcessDwellingAnchors.Refresh(template);
                OperationProcessEventNodes.Refresh(template, catalog);
                events = template.Events.Select((ev, index) => (ev.Id, Index: index + 1)).ToDictionary(x => x.Id, x => x.Index);
                invalid = ValidateReferences();
                if (invalid.Count > 0) return Finish("invalid", "模板引用或时间参数需要完善。", invalid.Select(message => Issue("structure", message)));
                AddTimeConstraints();
                if (!SolveTimes(out _)) return Finish("infeasible", "活动持续时间、固定时刻与间隔约束之间存在矛盾。", failures);
                PrepareOptions();
                if (options.Any(list => list.Count == 0))
                    return Finish(incomplete ? "unknown" : "infeasible", incomplete ? "部分进路缺少时间参数，暂时无法判定。" : "有活动没有可用的备选进路。", failures);
                options.Sort((left, right) => left.Count.CompareTo(right.Count));
                var locations = OperationProcessResourceLocations.StandaloneEvents(template, catalog);
                var anchors = template.Anchors.ToDictionary(a => a.Id, a => a.RouteIDs.ToHashSet(StringComparer.Ordinal));
                if (ChooseRoutes(0, locations, anchors))
                    return Finish("feasible", "存在满足时间、空间及资源占用约束的编排。", []);
                if (failures.Count == 0) Remember(Issue("space", "在已检查的进路组合中，未找到一组满足相关共享事件地点和同一锚选择的方案；检测只要求存在一组可行选择。",
                    template.Activities.Select(a => a.Id)));
                return Finish(incomplete ? "unknown" : "infeasible", incomplete
                    ? "已配置完整的进路组合未通过，其他候选缺少参数，暂时无法判定整体可行性。"
                    : "所有备选进路组合均无法同时满足时间、空间和资源占用约束。以下列出检测到的冲突。", failures);
            }
            catch (SearchLimit) { return Finish("unknown", "检测达到时间或搜索规模上限，尚未判定；请缩小备选范围后重试。", failures); }
            catch (ArgumentException ex) when (ex.Message.Contains("锚的备选地点组合较复杂"))
            { return Finish("unknown", ex.Message, failures); }
        }

        private ProcessFeasibilityResult Finish(string status, string summary, IEnumerable<ProcessFeasibilityIssue> issues)
        {
            result.Status = status;
            result.Summary = summary;
            result.Issues = issues.Concat(warnings).DistinctBy(i => i.Message).Take(50).ToList();
            if (status == "unknown") foreach (var issue in result.Issues) issue.Severity = "warning";
            result.ElapsedMilliseconds = watch.ElapsedMilliseconds;
            return result;
        }

        private List<string> ValidateReferences()
        {
            var errors = new List<string>();
            var anchors = template.Anchors.Select(a => a.Id).ToHashSet();
            var nodes = catalog.Nodes.Select(n => n.Id).ToHashSet();
            foreach (var ev in template.Events)
            {
                if (ev.Time is double time && !SecondsValid(time)) errors.Add($"事件“{ev.Name}”时刻必须为非负有限分钟数。");
                if (ev.NodeID is not null && !nodes.Contains(ev.NodeID)) errors.Add($"事件“{ev.Name}”指定的节点不存在。");
                if (ev.AnchorList.Any(id => !anchors.Contains(id)) || (ev.SelectedAnchor is not null && !ev.AnchorList.Contains(ev.SelectedAnchor)))
                    errors.Add($"事件“{ev.Name}”的锚引用不存在或选定锚不在备选列表中。");
            }
            foreach (var a in template.Activities)
            {
                if (!events.ContainsKey(a.StartEvent) || !events.ContainsKey(a.EndEvent) || a.StartEvent == a.EndEvent)
                    errors.Add($"活动“{a.Name}”的起止事件不存在或重复。");
                if (!SecondsValid(a.MinDuration) || !SecondsValid(a.MaxDuration) || a.MinDuration > a.MaxDuration)
                    errors.Add($"活动“{a.Name}”持续时间必须满足 0 ≤ 最小值 ≤ 最大值。");
                if (a.SelectedRoute is not null && !a.RouteList.Contains(a.SelectedRoute)) errors.Add($"活动“{a.Name}”的选定进路不在备选列表中。");
            }
            foreach (var p in template.Precedences)
                if (!events.ContainsKey(p.LeadingEvent) || !events.ContainsKey(p.FollowingEvent) || !SecondsValid(p.Interval))
                    errors.Add($"间隔约束 {p.Id} 的事件引用或间隔无效。");
            return errors;
        }

        private void AddTimeConstraints()
        {
            foreach (var ev in template.Events)
            {
                Add(0, events[ev.Id], 0, Issue("time", $"事件“{ev.Name}”不得早于模板起点。", eventIDs: [ev.Id]));
                if (ev.Time is double time)
                {
                    var issue = Issue("time", $"事件“{ev.Name}”固定在 {N(time * 60)} 秒。", eventIDs: [ev.Id]);
                    Add(0, events[ev.Id], time * 60, issue);
                    Add(events[ev.Id], 0, -time * 60, issue);
                }
            }
            foreach (var a in template.Activities)
            {
                Add(events[a.StartEvent], events[a.EndEvent], a.MinDuration * 60,
                    Issue("time", $"活动“{a.Name}”持续时间 ≥ {N(a.MinDuration * 60)} 秒。", [a.Id], eventIDs: [a.StartEvent, a.EndEvent]));
                Add(events[a.EndEvent], events[a.StartEvent], -a.MaxDuration * 60,
                    Issue("time", $"活动“{a.Name}”持续时间 ≤ {N(a.MaxDuration * 60)} 秒。", [a.Id], eventIDs: [a.StartEvent, a.EndEvent]));
            }
            foreach (var p in template.Precedences)
            {
                var leading = template.Events.First(e => e.Id == p.LeadingEvent);
                var following = template.Events.First(e => e.Id == p.FollowingEvent);
                var issue = Issue("time", $"“{following.Name}” − “{leading.Name}” {(p.IsExact ? "=" : "≥")} {N(p.Interval * 60)} 秒。",
                    template.Activities.Where(a => a.StartEvent == p.FollowingEvent || a.EndEvent == p.LeadingEvent).Select(a => a.Id), eventIDs: [p.LeadingEvent, p.FollowingEvent]);
                Add(events[p.LeadingEvent], events[p.FollowingEvent], p.Interval * 60, issue);
                if (p.IsExact) Add(events[p.FollowingEvent], events[p.LeadingEvent], -p.Interval * 60, issue);
            }
        }

        private void PrepareOptions()
        {
            var routes = catalog.Routes.ToDictionary(r => r.Id);
            var shared = template.Activities.SelectMany(a => new[] { a.StartEvent, a.EndEvent }).GroupBy(id => id)
                .Where(group => group.Count() > 1).Select(group => group.Key).ToHashSet();
            foreach (var a in template.Activities)
            {
                var choices = new List<Option>();
                foreach (var id in a.SelectedRoute is null ? a.RouteList.Distinct() : new[] { a.SelectedRoute })
                {
                    Tick();
                    if (!routes.TryGetValue(id, out var route) || !string.Equals(route.Type, a.Type, StringComparison.OrdinalIgnoreCase))
                    { Warn(Issue("space", $"活动“{a.Name}”的备选进路 {id} 不存在或类别不符，已排除此候选。", [a.Id], [id])); continue; }
                    if (route.StartNodeID is null || route.EndNodeID is null ||
                        !catalog.Nodes.Any(node => node.Id == route.StartNodeID) || !catalog.Nodes.Any(node => node.Id == route.EndNodeID))
                    {
                        incomplete = true;
                        Warn(Issue("parameters", $"活动“{a.Name}”的进路“{route.Name}”缺少有效的起终点节点，无法验证空间可行性。", [a.Id], [id]));
                        continue;
                    }
                    var starts = Locations(true); var ends = Locations(false);
                    if (starts.Count == 0 || ends.Count == 0)
                    { Warn(Issue("space", $"活动“{a.Name}”的进路“{route.Name}”不满足事件地点或锚约束，已排除此候选。", [a.Id], [id])); continue; }
                    if (!timings.TryGetValue(id, out var timing) || timing.MissingParameters.Count > 0 ||
                        timing.OperationTimeSeconds is not double operationTime || !double.IsFinite(operationTime) || operationTime < 0 ||
                        timing.Occupations.Any(o => !double.IsFinite(o.StartSeconds) || !double.IsFinite(o.EndSeconds)))
                    {
                        incomplete = true;
                        Warn(Issue("parameters", $"活动“{a.Name}”、进路“{route.Name}”：{string.Join("；", timing?.MissingParameters ?? ["缺少进路作业时间或资源占用参数"])}。", [a.Id], [id]));
                        continue;
                    }
                    choices.Add(new(a, route, timing, starts, ends));
                    HashSet<string> Locations(bool start) => OperationProcessResourceLocations.Get(template, catalog, a, id, start)
                        .Where(token => !shared.Contains(start ? a.StartEvent : a.EndEvent) || OperationProcessResourceLocations.HasNode(token)).ToHashSet(StringComparer.Ordinal);
                }
                if (choices.Count == 0) Remember(Issue("space", $"活动“{a.Name}”没有通过空间检查且时间参数完整的备选进路。", [a.Id], a.RouteList));
                options.Add(choices);
            }
        }

        private bool ChooseRoutes(int index, Dictionary<string, HashSet<string>> locations, Dictionary<string, HashSet<string>> anchors)
        {
            Tick();
            if (index == options.Count)
            {
                result.CheckedCombinations++;
                var occupations = chosen.SelectMany(option => option.Timing.Occupations.Select(timing => new Occupation(option, timing)))
                    .GroupBy(o => o.Timing.CellID).Select(group => group.ToList()).ToList();
                return OrderResources(occupations, 0);
            }
            foreach (var option in options[index])
            {
                var a = option.Activity;
                var next = new Dictionary<string, HashSet<string>>(locations);
                var nextAnchors = new Dictionary<string, HashSet<string>>(anchors);
                foreach (var anchor in template.Anchors.Where(anchor => anchor.DwellingActivityID == a.Id))
                    nextAnchors[anchor.Id] = anchor.RouteIDs.Contains(option.Route.Id) ? [option.Route.Id] : [];
                foreach (var (id, values) in new[] { (a.StartEvent, option.Starts), (a.EndEvent, option.Ends) })
                    next[id] = next.TryGetValue(id, out var old) ? old.Intersect(values).ToHashSet(StringComparer.Ordinal) : values;
                // This is only one hypothetical combination. Rejecting it is normal backtracking,
                // not a defect in the activity or evidence that all of its alternatives must agree.
                if (!OperationProcessResourceLocations.Compatible(next, nextAnchors, Tick)) continue;
                var count = edges.Count;
                Add(events[a.StartEvent], events[a.EndEvent], option.Timing.OperationTimeSeconds!.Value,
                    Issue("time", $"活动“{a.Name}”采用进路“{option.Route.Name}”至少需要 {N(option.Timing.OperationTimeSeconds.Value)} 秒。", [a.Id], [option.Route.Id]));
                foreach (var window in option.Timing.Occupations)
                    Add(events[a.StartEvent], events[a.EndEvent], window.StartSeconds - window.EndSeconds,
                        Issue("resource", $"活动“{a.Name}”在资源“{window.CellName}”上的占用区间不得为负。", [a.Id], [option.Route.Id], cellIDs: [window.CellID]));
                chosen.Add(option);
                if (SolveTimes(out _) && ChooseRoutes(index + 1, next, nextAnchors)) return true;
                chosen.RemoveAt(chosen.Count - 1);
                edges.RemoveRange(count, edges.Count - count);
            }
            return false;
        }

        private bool OrderResources(List<List<Occupation>> resources, int depth)
        {
            Tick();
            if (depth > 400) throw new SearchLimit();
            if (!SolveTimes(out var times)) return false;
            foreach (var occupations in resources)
                for (var i = 0; i < occupations.Count; i++)
                    for (var j = i + 1; j < occupations.Count; j++)
                    {
                        Tick();
                        var a = occupations[i]; var b = occupations[j];
                        var aStart = times[events[a.Option.Activity.StartEvent]] + a.Timing.StartSeconds;
                        var aEnd = times[events[a.Option.Activity.EndEvent]] + a.Timing.EndSeconds;
                        var bStart = times[events[b.Option.Activity.StartEvent]] + b.Timing.StartSeconds;
                        var bEnd = times[events[b.Option.Activity.EndEvent]] + b.Timing.EndSeconds;
                        if (aEnd <= bStart + Epsilon || bEnd <= aStart + Epsilon) continue;
                        // Explore both orders instead of freezing an arbitrary initial schedule.
                        foreach (var (first, second) in new[] { (a, b), (b, a) })
                        {
                            var gap = first.Timing.EndSeconds - second.Timing.StartSeconds;
                            var leading = first.Option.Activity; var following = second.Option.Activity;
                            var count = edges.Count;
                            Add(events[leading.EndEvent], events[following.StartEvent], gap,
                                Issue("resource", $"资源“{first.Timing.CellName}”（{first.Timing.CellID}）：活动“{following.Name}”开始 − “{leading.Name}”结束 ≥ {N(gap)} 秒（进路 {first.Option.Route.Name} → {second.Option.Route.Name}）。",
                                    [leading.Id, following.Id], [first.Option.Route.Id, second.Option.Route.Id],
                                    [leading.EndEvent, following.StartEvent], [first.Timing.CellID]));
                            if (OrderResources(resources, depth + 1)) return true;
                            edges.RemoveRange(count, edges.Count - count);
                        }
                        return false;
                    }
            result.Schedule = chosen.Select(option => new ProcessFeasibilityActivity {
                ActivityID = option.Activity.Id, Name = option.Activity.Name, RouteID = option.Route.Id, RouteName = option.Route.Name,
                StartSeconds = times[events[option.Activity.StartEvent]] - times[0], EndSeconds = times[events[option.Activity.EndEvent]] - times[0]
            }).OrderBy(a => a.StartSeconds).ToList();
            return true;
        }

        // t[to] >= t[from] + minimum. A positive cycle proves contradictory lower/upper bounds.
        private bool SolveTimes(out double[] times)
        {
            times = new double[events.Count + 1];
            var previous = new Edge?[times.Length];
            var changed = -1;
            for (var iteration = 0; iteration < times.Length; iteration++)
            {
                Tick(); changed = -1;
                foreach (var edge in edges)
                {
                    var value = times[edge.From] + edge.Minimum;
                    if (value <= times[edge.To] + Epsilon) continue;
                    times[edge.To] = value; previous[edge.To] = edge; changed = edge.To;
                }
                if (changed < 0) return true;
            }
            for (var i = 0; i < times.Length; i++) changed = previous[changed]!.From;
            var cycle = new List<ProcessFeasibilityIssue>();
            var start = changed;
            do { var edge = previous[changed]!; cycle.Add(edge.Issue); changed = edge.From; } while (changed != start);
            Remember(Issue(cycle.Any(i => i.Category == "resource") ? "resource" : "time",
                "以下约束不能同时满足：" + string.Join(" ", cycle.DistinctBy(i => i.Message).Select(i => i.Message)),
                cycle.SelectMany(i => i.ActivityIDs), cycle.SelectMany(i => i.RouteIDs), cycle.SelectMany(i => i.EventIDs), cycle.SelectMany(i => i.CellIDs)));
            return false;
        }

        private void Add(int from, int to, double minimum, ProcessFeasibilityIssue issue) => edges.Add(new(from, to, minimum, issue));
        private void Remember(ProcessFeasibilityIssue issue) { if (failures.Count < 12 && !failures.Any(i => i.Message == issue.Message)) failures.Add(issue); }
        private void Warn(ProcessFeasibilityIssue issue) { issue.Severity = "warning"; if (warnings.Count < 40) warnings.Add(issue); }
        private static bool SecondsValid(double value) => value >= 0 && double.IsFinite(value * 60);
        private static string N(double value) => value.ToString("0.#######", CultureInfo.InvariantCulture);
        private static ProcessFeasibilityIssue Issue(string category, string message, IEnumerable<string>? activityIDs = null,
            IEnumerable<string>? routeIDs = null, IEnumerable<string>? eventIDs = null, IEnumerable<string>? cellIDs = null) => new() {
                Category = category, Message = message, ActivityIDs = activityIDs?.Distinct().ToList() ?? [],
                RouteIDs = routeIDs?.Distinct().ToList() ?? [], EventIDs = eventIDs?.Distinct().ToList() ?? [], CellIDs = cellIDs?.Distinct().ToList() ?? []
            };
    }
}
