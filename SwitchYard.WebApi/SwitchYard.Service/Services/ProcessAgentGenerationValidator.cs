using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Checks a model-authored proposal against the request, retrieved conventions and station facts.</summary>
public static class ProcessAgentGenerationValidator
{
    private static readonly (string Type, string Label, string Words)[] Activities =
    [
        ("Arrival", "接车", @"接车|接入|进站|到达|arriv(?:e|al|ing)"),
        ("Dwelling", "停留", @"停留|停站|停车|停靠|dwell(?:ing)?|stopover"),
        ("Departure", "发车", @"发车|发出|出发|离站|开往|发往|depart(?:ure|ing)?"),
        ("Through", "通过", @"通过|不停站|通过作业|through|non[- ]?stop"),
        ("Shunting", "调车", @"调车|shunt(?:ing)?"),
        ("Locomotive", "机车出入段", @"机车出入段|机车作业|locomotive")
    ];

    private const RegexOptions IgnoreCase = RegexOptions.CultureInvariant | RegexOptions.IgnoreCase;
    private const string Number = @"(?:[+\-]?(?:[0-9]+(?:\.[0-9]+)?(?:e[+\-]?[0-9]+)?|NaN|Infinity)|[零〇一二两三四五六七八九十百千半]+)";
    private const string Unit = @"(?:分钟|分(?!钟)|秒钟?|小时|天|minutes?\b|mins?\b|seconds?\b|secs?\b|hours?\b|days?\b)";
    private const string Bound = @"至少|最少|最短|下限|不低于|不少于|最多|最长|上限|至多|不超过|at least|at most|no more than";
    private const string Duration =
        @"\s*(?:作业|时间|时长|用时|耗时|用|各用|各|for|takes?)?\s*(?<bound2>" + Bound + @")?\s*为?\s*(?<n>" + Number +
        @")\s*(?:(?<firstUnit>" + Unit + @")\s*)?(?:(?:到|至|[-–—~～]|to)\s*(?<high>" + Number + @")\s*)?(?<unit>" + Unit + @")?";

    public static List<string> Validate(ProcessAgentContext context, string description, IReadOnlyList<string> answers,
        ProcessAgentIntent intent, string? batchScenario = null)
    {
        var errors = new List<string>();
        if (intent.Activities is null || intent.Precedences is null || intent.Questions is null ||
            intent.Activities.Any(a => a is null) || intent.Precedences.Any(p => p is null))
            return ["活动、次序和 questions 必须为有效数组。"];
        if (intent.Activities.Count == 0) return ["缺少模型编排的活动。请根据描述、站场和记忆提交完整活动及次序。"];
        if (intent.Activities.Count > 2000 || intent.Precedences.Count > 10000) return ["编排超过活动或次序数量限制。"];
        if (intent.Questions.Count != 0 || IsPrompt(intent.Name) || IsPrompt(intent.Description))
            errors.Add("请使用记忆中的默认值直接生成草稿，questions 为空，名称及说明采用陈述句。");

        var text = string.Join("。", answers.Select(a => a.Split('\n', 2)[^1]).Prepend(description));
        if (batchScenario != null && HighSpeedProcessBatch.IsScenario(batchScenario))
        {
            // Only the fixed family member is evidence here. Text added by the model to its name
            // (e.g. "在Ⅱ道停留45分钟") cannot authorize a new track, direction or duration.
            text += "。" + batchScenario;
            if (HighSpeedProcessBatch.ScenarioFromName(intent.Name) != batchScenario)
                errors.Add($"本项应对应“{batchScenario}”，请保留此情形并在名称中标明。");
        }
        var rule = context.Memories.Select(m => m.StopoverDefaults).FirstOrDefault(r => r != null) ?? ProcessAgentStopoverDefaults.Standard;
        var byType = intent.Activities.ToLookup(a => a.Type);
        foreach (var activity in intent.Activities)
        {
            if (string.IsNullOrWhiteSpace(activity.Key) || string.IsNullOrWhiteSpace(activity.Type) || string.IsNullOrWhiteSpace(activity.Name))
                errors.Add("每项活动必须给出 key、type 和 name。");
            if (IsPrompt(activity.Name)) errors.Add("活动名称应为作业名称，不能向用户追问。");
            if (activity.RouteIDs is not { Count: > 0 }) errors.Add($"活动 {activity.Key} 缺少真实可用的候选进路。");
            if (activity.MinDuration == null || activity.MaxDuration == null)
                errors.Add($"活动 {activity.Key} 缺少时长，请根据用户描述、记忆或进路作业时间填写最短和最长分钟数。");
            else if (activity.RouteIDs is { Count: > 0 })
            {
                var source = byType[activity.Type].Count() == 1 ? text : activity.SourceText ?? "";
                var specified = ReadDuration(activity.Type, source);
                if (specified.Invalid) errors.Add($"活动 {activity.Key} 的时长超出可表示范围。");
                // Check an unambiguous request or a published default. A duration given in another
                // wording can still be interpreted by the model (e.g. “办理换端共一刻钟”).
                var local = Activities.Any(a => a.Type == activity.Type) ? ApplicableClause(activity.Type, source) : "";
                bool unparsedTime = !specified.Min.HasValue && !specified.Max.HasValue &&
                    (Regex.IsMatch(local, Number + @"\s*" + Unit + @"|刻钟", IgnoreCase) ||
                     Regex.IsMatch(source, @"(?:所有|全部|各项|各个|每项|每个|各道)(?:活动|作业|环节|工序).{0,12}" + Number + @"\s*" + Unit, IgnoreCase));
                if (!unparsedTime && (specified.Min != null || specified.Max != null || byType[activity.Type].Count() == 1))
                {
                    var (defaultMin, defaultMax) = TimeRange(context, rule, activity, text);
                    double min = specified.Min ?? Math.Min(defaultMin, specified.Max ?? defaultMin);
                    double max = specified.Max ?? Math.Max(defaultMax, min);
                    if (!Close(activity.MinDuration.Value, min) || !Close(activity.MaxDuration.Value, max))
                        errors.Add($"活动 {activity.Key} 的时长与用户或记忆规则不符：请核对 {min:G6}–{max:G6} 分钟。");
                }
            }
        }
        var ends = intent.Activities.ToLookup(a => a.Key + ".end", a => a.Type);
        var starts = intent.Activities.ToLookup(a => a.Key + ".start", a => a.Type);
        foreach (var p in intent.Precedences)
        {
            var pair = (ends[p.LeadingEvent].FirstOrDefault(), starts[p.FollowingEvent].FirstOrDefault());
            if (pair is ("Arrival", "Dwelling") or ("Dwelling", "Departure"))
            {
                if (p.IsExact != true) errors.Add($"次序 {p.LeadingEvent} → {p.FollowingEvent} 须按停留衔接规则设为严格等于。");
                var gap = ReadHandoffGap(text, pair.Item1 == "Arrival" ? "接车" : "停留", pair.Item2 == "Dwelling" ? "停留" : "发车");
                if (gap is double specified && (p.Interval == null || !Close(p.Interval.Value, specified)))
                    errors.Add($"次序 {p.LeadingEvent} → {p.FollowingEvent} 的衔接间隔应等于用户指定的 {specified:G6} 分钟。");
                else if (gap == null && p.Interval is > 0 && !Regex.IsMatch(text,
                    @"间隔|相隔|等待|等候|结束.{0,12}" + Number + @"\s*" + Unit + @"|gap|wait|after.{0,12}end", IgnoreCase))
                    errors.Add($"次序 {p.LeadingEvent} → {p.FollowingEvent} 的衔接间隔缺省为 0 分钟，停留时长应放在活动上。");
            }
        }
        var nonstop = Regex.IsMatch(text, @"不停站|不停靠|不停留|不停车|直接通过|non[- ]?stop|without stopping", IgnoreCase);
        bool named = NamedStopoverProcess.UsesNamedStopoverDefaults(description);
        bool standardService = context.StationType == "high-speed" &&
            (!Regex.IsMatch(text, "调车|机车|shunt|locomotive", IgnoreCase) || Regex.IsMatch(text, "列车|停站|始发|终到|passenger", IgnoreCase));
        bool stopping = named || (standardService && Regex.IsMatch(text, @"停站列车|停站通过|通过列车|折返|出入段始发|出入段终到|stopping train|turnaround", IgnoreCase));
        if (nonstop && !named && (!byType["Through"].Any() || byType["Dwelling"].Any() ||
            (standardService && !Regex.IsMatch(text, "另|额外|并行|同时|additional|parallel", IgnoreCase) && intent.Activities.Count != 1)))
            errors.Add("不停站通过须使用 Through 活动。");
        else if (stopping && !nonstop && (!byType["Arrival"].Any() || !byType["Dwelling"].Any() || !byType["Departure"].Any()))
            errors.Add("该停站、折返或出入段情形须完整表达接车、停留、发车。");
        var simpleStop = intent.Activities.Count == 3 &&
            byType["Arrival"].Count() == 1 && byType["Dwelling"].Count() == 1 && byType["Departure"].Count() == 1;
        if (simpleStop && (stopping || !Regex.IsMatch(text, @"并行|同时|parallel|simultaneous", IgnoreCase)))
        {
            foreach (var (from, to) in new[] { ("Arrival", "Dwelling"), ("Dwelling", "Departure") })
            {
                var end = byType[from].First().Key + ".end";
                var start = byType[to].First().Key + ".start";
                if (!intent.Precedences.Any(p => p.LeadingEvent == end && p.FollowingEvent == start))
                    errors.Add($"缺少结束到开始的直接衔接：{end} → {start}。");
            }
        }
        CheckRoutes(context, description, text, intent, rule, simpleStop, errors);
        return errors;
    }

    private static bool Close(double a, double b) => Math.Abs(a - b) <= 0.000001;

    private static double? ReadHandoffGap(string text, string from, string to)
    {
        var duration = @"\s*(?<n>" + Number + @")\s*(?<u>" + Unit + @")";
        var gap = Regex.Match(text, from + @"(?:作业)?(?:结束|完成)(?:后)?\s*(?:等待|间隔|相隔)?" + duration + @"\s*(?:后|再|开始|办理|进行|立即|\s)*" + to, IgnoreCase);
        if (!gap.Success)
            gap = Regex.Match(text, from + @"(?:作业)?(?:结束)?\s*(?:与|和|至|到|→)\s*" + to +
                @"(?:作业)?(?:开始)?(?:之间|的)?\s*(?:间隔|相隔)\s*(?:为|等于)?" + duration, IgnoreCase);
        return gap.Success ? Minutes(gap.Groups["n"].Value, gap.Groups["u"].Value) : null;
    }

    private static void CheckRoutes(ProcessAgentContext context, string description, string text, ProcessAgentIntent intent,
        ProcessAgentStopoverDefaults rule, bool simpleStop, List<string> errors)
    {
        var catalog = context.Catalog.Routes.ToLookup(r => r.Type);
        var paths = context.Layout.RoutePaths.ToDictionary(p => p.RouteID);
        var links = context.Layout.Links.ToDictionary(l => l.Id);
        var nodes = context.Layout.Nodes.ToDictionary(n => n.Id);
        var ends = context.Layout.RouteEnds.Where(e => e.BindingNodeID != null).ToLookup(e => e.BindingNodeID!);
        var trackMatcher = new DwellingTrackMatcher(context.Layout);
        var (include, exclude) = DwellingTrackChoices(text);
        var explicitRoutes = Regex.Matches(text, @"(?:进路(?:编号|ID)?\s*[:：]?\s*|\broute\s+)(?<id>[A-Za-z0-9][A-Za-z0-9_.-]*)", IgnoreCase)
            .Select(m => m.Groups["id"].Value).ToHashSet(StringComparer.OrdinalIgnoreCase);
        bool named = NamedStopoverProcess.TryGetDirectionRoutes(context, description, true, out var namedArrivals);
        NamedStopoverProcess.TryGetDirectionRoutes(context, description, false, out var namedDepartures);
        bool turn = IsTurnaround(text);
        var depotText = text.Replace("出入段", "", StringComparison.Ordinal);
        bool fromDepot = !turn && (Regex.IsMatch(depotText, "出段|段出|depot.{0,16}(origin|depart)", IgnoreCase) ||
            (depotText.Contains("始发") && !depotText.Contains("终到")));
        bool toDepot = !turn && Regex.IsMatch(depotText, "入段|回段|终到|to (the )?depot", IgnoreCase);
        var highSpeed = context.StationType == "high-speed";
        var allowed = new Dictionary<string, List<ProcessCatalogRoute>>();
        foreach (var type in intent.Activities.Select(a => a.Type).Distinct())
        {
            if (type is not ("Arrival" or "Dwelling" or "Departure" or "Through")) continue;
            var options = catalog[type].AsEnumerable();
            if (catalog[type].Any(r => explicitRoutes.Contains(r.Id))) options = options.Where(r => explicitRoutes.Contains(r.Id));
            if (type == "Dwelling")
            {
                if (highSpeed || include.Count > 0 || exclude.Count > 0)
                    options = options.Where(r => trackMatcher.Matches(r, name => {
                        var numbers = NumbersInName(name);
                        if (numbers.Overlaps(exclude)) return false;
                        if (include.Count > 0) return numbers.Overlaps(include);
                        return !highSpeed || explicitRoutes.Contains(r.Id) || rule.MatchesTrackName(name);
                    }));
            }
            else
            {
                var local = ApplicableClause(type, text);
                var legTracks = TrackNumbers(local);
                var direction = OneOf(local, "上行", "下行") ??
                    (!turn && !fromDepot && !toDepot ? OneOf(text, "上行", "下行") : null);
                var side = OneOf(local.Replace("咽喉", "端"), "左端", "右端");
                if (type == "Through" && side == null)
                {
                    var from = Regex.Match(local, @"(?:自|从|由)\s*(左|右)端");
                    if (from.Success) side = from.Groups[1].Value + "端";
                }
                if (direction != null) options = options.Where(r => Direction(r) == direction);
                if (side != null) options = options.Where(r => Side(r, type == "Departure") == (side == "左端" ? -1 : 1));
                if (type == "Through" && (highSpeed || legTracks.Count > 0))
                    options = options.Where(r => PathMatches(r, legTracks));
                if (type is "Arrival" or "Departure")
                {
                    bool entering = type == "Arrival";
                    if (named) options = options.Where(r => (entering ? namedArrivals : namedDepartures).Contains(r.Id));
                    if (legTracks.Count > 0)
                    {
                        var trackEnds = catalog["Dwelling"].Where(r => trackMatcher.Matches(r, n => NumbersInName(n).Overlaps(legTracks)))
                            .SelectMany(r => new[] { r.StartNodeID, r.EndNodeID }).ToHashSet();
                        options = options.Where(r => PathMatches(r, legTracks) || trackEnds.Contains(entering ? r.EndNodeID : r.StartNodeID));
                    }
                    if ((entering && fromDepot) || (!entering && toDepot)) options = options.Where(r => IsDepot(r, entering));
                    else if (simpleStop && highSpeed) options = options.Where(r => !IsDepot(r, entering));
                }
            }
            allowed.Add(type, options.ToList());
        }
        var selected = new Dictionary<string, List<ProcessCatalogRoute>>();
        foreach (var a in intent.Activities)
        {
            if (!allowed.TryGetValue(a.Type ?? "", out var eligible) || a.RouteIDs == null) continue;
            var proposed = a.RouteIDs.ToHashSet(StringComparer.Ordinal);
            var eligibleIDs = eligible.Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
            var wrong = proposed.Where(id => !eligibleIDs.Contains(id)).Take(10).ToList();
            if (wrong.Count > 0)
                errors.Add($"活动 {a.Key} 的候选 {string.Join("、", wrong)} 不符合本站进路类型、股道、来去向或端点约束。");
            if (simpleStop) selected[a.Type!] = eligible.Where(r => proposed.Contains(r.Id)).ToList();
        }
        if (!simpleStop || selected.Count != 3) return;
        var supported = Supported(selected, reportMixed: true);
        foreach (var (type, proposed) in selected)
        {
            var disconnected = proposed.Where(r => !supported[type].Contains(r.Id)).Take(10).ToList();
            if (disconnected.Count > 0)
                errors.Add($"{type} 的 {string.Join("、", disconnected.Select(r => r.Id))} 无法在已提交候选内衔接完整接停发作业，请核对直接相邻的进路端点。");
        }
        // The unqualified named request asks for every connected alternative. Check coverage against
        // the current catalog without filling any missing ID into the proposal.
        if (NamedStopoverProcess.IsUnqualified(description) && string.Equals(description, text, StringComparison.Ordinal))
        {
            if (Supported(allowed)["Dwelling"].Except(supported["Dwelling"]).Any())
                errors.Add("Dwelling 漏选了可衔接指定方向的停留股道。");
            foreach (var leg in new[] { "Arrival", "Departure" })
            {
                // Additional routes on the same leg are required only if they can be combined
                // with the submitted opposite leg on every shared candidate platform.
                var extended = new Dictionary<string, List<ProcessCatalogRoute>>(selected) { [leg] = allowed[leg] };
                if (Supported(extended, excludeUnsafeLeg: leg)[leg].Except(supported[leg]).Any())
                    errors.Add($"{leg} 漏选了符合来向、去向及股道要求的备选进路。请核对本站全部可衔接的候选。");
            }
        }

        Dictionary<string, HashSet<string>> Supported(Dictionary<string, List<ProcessCatalogRoute>> routes,
            bool reportMixed = false, string? excludeUnsafeLeg = null)
        {
            var valid = routes.Keys.ToDictionary(type => type, _ => new HashSet<string>(StringComparer.Ordinal));
            var unsafeRoutes = new HashSet<string>(StringComparer.Ordinal);
            var entries = routes["Arrival"].GroupBy(r => (r.EndNodeID, Outer: r.StartNodeID, Side: Side(r, false))).ToLookup(g => g.Key.EndNodeID);
            var exits = routes["Departure"].GroupBy(r => (r.StartNodeID, Outer: r.EndNodeID, Side: Side(r, true))).ToLookup(g => g.Key.StartNodeID);
            foreach (var dwell in routes["Dwelling"])
            {
                if (dwell.StartNodeID == null || dwell.EndNodeID == null || dwell.StartNodeID == dwell.EndNodeID) continue;
                foreach (var (entry, opposite) in new[] { (dwell.StartNodeID, dwell.EndNodeID), (dwell.EndNodeID, dwell.StartNodeID) })
                {
                    foreach (var incoming in entries[entry])
                    foreach (var outgoing in exits[entry].Concat(exits[opposite]))
                    {
                        bool wrongPlatformEnd = outgoing.Key.StartNodeID != (turn ? entry : opposite);
                        bool wrongThroat = !named && incoming.Key.Side != 0 && outgoing.Key.Side != 0 &&
                            (incoming.Key.Side == outgoing.Key.Side) != turn;
                        bool sameBoundary = incoming.Key.Outer != null && incoming.Key.Outer == outgoing.Key.Outer;
                        if (!fromDepot && !toDepot && (wrongPlatformEnd || wrongThroat || (!turn && sameBoundary)))
                        {
                            if (reportMixed)
                            {
                                errors.Add($"停留进路 {dwell.Id} 上，接车 {incoming.First().Id} 与发车 {outgoing.First().Id} 可以被同时选中，却不符合{(turn ? "同端折返" : "异端贯通")}。每条停留股道请选定一种接发方向，收窄 routeIDs，保证保留的任意接发组合均符合该情形。");
                                reportMixed = false; // One concrete counterexample is sufficient for model feedback.
                            }
                            if (excludeUnsafeLeg == "Arrival") unsafeRoutes.UnionWith(incoming.Select(r => r.Id));
                            if (excludeUnsafeLeg == "Departure") unsafeRoutes.UnionWith(outgoing.Select(r => r.Id));
                            continue;
                        }
                        valid["Arrival"].UnionWith(incoming.Select(r => r.Id));
                        valid["Dwelling"].Add(dwell.Id);
                        valid["Departure"].UnionWith(outgoing.Select(r => r.Id));
                    }
                }
            }
            if (excludeUnsafeLeg != null) valid[excludeUnsafeLeg].ExceptWith(unsafeRoutes);
            return valid;
        }

        string? Direction(ProcessCatalogRoute r)
        {
            var tags = new[] { r.StartNodeID, r.EndNodeID }.OfType<string>().SelectMany(id => ends[id])
                .Select(e => e.SegmentTag + " " + e.SidingTag);
            return OneOf(r.Name, "上行", "下行") ?? OneOf(string.Join(' ', tags), "上行", "下行");
        }

        int Side(ProcessCatalogRoute r, bool departure)
        {
            if (r.StartNodeID == null || r.EndNodeID == null || !nodes.TryGetValue(r.StartNodeID, out var start) ||
                !nodes.TryGetValue(r.EndNodeID, out var end)) return 0;
            return departure ? end.X.CompareTo(start.X) : start.X.CompareTo(end.X);
        }

        bool IsDepot(ProcessCatalogRoute r, bool arrival)
        {
            var id = arrival ? r.StartNodeID : r.EndNodeID;
            return id != null && Regex.IsMatch(nodes.GetValueOrDefault(id)?.Name + " " +
                string.Join(' ', ends[id].Select(e => e.SegmentTag)) + " " + r.Name, @"动车段|车辆段|出段|入段|回段|depot", IgnoreCase);
        }

        bool PathMatches(ProcessCatalogRoute route, HashSet<string> required)
        {
            if (!paths.TryGetValue(route.Id, out var path)) return false;
            return path.LinkIDs.Any(id => links.TryGetValue(id, out var link) && !string.IsNullOrWhiteSpace(link.Name) &&
                (required.Count > 0 ? NumbersInName(link.Name).Overlaps(required) :
                    NumbersInName(link.Name).Any(n => Regex.IsMatch(n, "^[IVXLCDM]+$", IgnoreCase))));
        }
    }

    private static HashSet<string> NumbersInName(string name)
    {
        var normalized = name.Normalize(NormalizationForm.FormKC).Trim();
        var numbers = TrackNumbers(normalized);
        if (Regex.IsMatch(normalized, "^" + TrackNumber + "$", IgnoreCase)) numbers.Add(normalized);
        return numbers;
    }

    private static bool IsPrompt(string? value) => !string.IsNullOrWhiteSpace(value) && Regex.IsMatch(value,
        @"[?？]\s*$|(?:请|还需|需要您)(?:您)?(?:确认|告知|说明|提供|补充|指定|选择)|(?:please|could you|can you)\s+(?:confirm|specify|provide|clarify|choose)", IgnoreCase);

    private static (double? Min, double? Max, bool Invalid) ReadDuration(string type, string text)
    {
        var words = Activities.FirstOrDefault(a => a.Type == type).Words;
        if (words == null) return (null, null, false);
        // “接车和发车各3分钟” expresses the same duration for both movements.
        if (type is "Arrival" or "Departure")
            words = @"(?:接车(?:和|与|、)发车|发车(?:和|与|、)接车)|" + words;
        if (type == "Dwelling") words += "|停";
        var matches = Regex.Matches(text, @"(?<bound1>" + Bound + @")?\s*(?:" + words + ")" + Duration, IgnoreCase);
        double? min = null, max = null;
        foreach (Match match in matches)
        {
            string unit = match.Groups["unit"].Value;
            string first = match.Groups["firstUnit"].Value;
            if (unit.Length == 0 && first.Length == 0) continue;
            var bound = match.Groups["bound2"].Success ? match.Groups["bound2"].Value : match.Groups["bound1"].Value;
            var value = Minutes(match.Groups["n"].Value, first.Length > 0 ? first : unit);
            if (value == null) return (min, max, true);
            if (match.Groups["high"].Success)
            {
                min = value;
                max = Minutes(match.Groups["high"].Value, unit.Length > 0 ? unit : first);
                if (max == null) return (min, null, true);
            }
            else if (Regex.IsMatch(bound, "至少|最少|最短|下限|不低于|不少于|at least", IgnoreCase)) min = value;
            else if (bound.Length > 0) max = value;
            else min = max = value;
        }
        return (min, max, false);
    }

    private static double? Minutes(string number, string unit)
    {
        if (!double.TryParse(number, NumberStyles.Float, CultureInfo.InvariantCulture, out double n))
        {
            if (number == "半") n = 0.5;
            else
            {
                double digits = 0;
                n = 0;
                foreach (char c in number.Replace('两', '二').Replace('〇', '零'))
                {
                    int digit = "零一二三四五六七八九".IndexOf(c);
                    if (digit >= 0) { digits = digits * 10 + digit; continue; }
                    int place = c switch { '十' => 10, '百' => 100, '千' => 1000, _ => 0 };
                    if (place == 0) return null;
                    n += Math.Max(1, digits) * place;
                    digits = 0;
                }
                n += digits;
            }
        }
        if (n < 0) return null;
        double minutes = Regex.IsMatch(unit, "秒|sec", IgnoreCase) ? n / 60 :
            Regex.IsMatch(unit, "小时|hour", IgnoreCase) ? n * 60 : Regex.IsMatch(unit, "天|day", IgnoreCase) ? n * 1440 : n;
        return double.IsFinite(minutes * 60) ? minutes : null;
    }

    private static (double Min, double Max) TimeRange(ProcessAgentContext context,
        ProcessAgentStopoverDefaults rule, ProcessAgentActivity a, string text)
    {
        if (a.Type == "Dwelling")
        {
            if (IsTurnaround(text))
                return (rule.MinTurnaroundMinutes, rule.MaxTurnaroundMinutes);
            if (Regex.IsMatch(text, @"出入段|动车段|始发|终到|depot", IgnoreCase))
                return (rule.MinDepotMinutes, rule.MaxDepotMinutes);
            return (rule.MinDwellMinutes, rule.MaxDwellMinutes);
        }
        var minutes = a.RouteIDs.Where(id => !string.IsNullOrWhiteSpace(id)).Select(id => context.RouteTimings.GetValueOrDefault(id)?.OperationTimeSeconds)
            .OfType<double>().Where(s => s >= 0 && double.IsFinite(s)).Select(s => s / 60).ToArray();
        return minutes.Length > 0 ? (minutes.Min(), minutes.Max())
            : (ProcessAgentStopoverDefaults.MinMovementMinutes, ProcessAgentStopoverDefaults.MaxMovementMinutes);
    }

    private const string TrackNumber = @"(?:[0-9]+|[IVXLCDM]+)";
    private const string ClauseBreak = @"[，,。；;\n]|随后|然后|之后|后(?=在|由|向|从|自|再|继续|办理)|再从|then\b|(?<=通过)、|(?<=停留)、";

    private static MatchCollection TrackMentions(string value) => Regex.Matches(value.Normalize(NormalizationForm.FormKC),
        @"(?:(?:track|股道|到发线)\s*(?<n>" + TrackNumber + @")|(?<n>" + TrackNumber +
        @")(?:\s*(?:、|和|或|/)\s*(?<n>" + TrackNumber + @"))*\s*(?:号?(?:股道|道|线)|G\b))", IgnoreCase);

    private static HashSet<string> TrackNumbers(string value) =>
        TrackMentions(value).SelectMany(m => m.Groups["n"].Captures.Select(c => c.Value)).ToHashSet(StringComparer.OrdinalIgnoreCase);

    private static (HashSet<string> Include, HashSet<string> Exclude) DwellingTrackChoices(string text)
    {
        var include = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var exclude = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var clause in Regex.Split(text.Normalize(NormalizationForm.FormKC), ClauseBreak, IgnoreCase))
        {
            var mentions = TrackMentions(clause);
            if (mentions.Count == 0) continue;
            var dwellWords = Activities.First(a => a.Type == "Dwelling").Words;
            bool dwellClause = Regex.IsMatch(clause, dwellWords, IgnoreCase);
            if (!dwellClause && Activities.Any(a => a.Type != "Dwelling" && Regex.IsMatch(clause, a.Words, IgnoreCase))) continue;
            var remainder = clause;
            foreach (Match mention in mentions) remainder = remainder.Replace(mention.Value, "");
            bool tracksOnly = Regex.IsMatch(remainder, @"^(?:\s|、|和|或|与|/)*$");
            bool excludedList = false;
            int previousEnd = 0;
            foreach (Match match in mentions)
            {
                var prefix = clause[..match.Index];
                bool negated = Regex.IsMatch(prefix,
                    @"(?:不(?:要|得|能|允许|使用|考虑)?|禁止|排除|避免)(?:安排|选择|使用|采用|考虑|经由|经过|停靠|停留|选|用|在|\s)*$", IgnoreCase)
                    || Regex.IsMatch(clause[(match.Index + match.Length)..], @"^\s*(?:禁止|不得|不要|不能|不办理停留|不停留|不停站)")
                    || (excludedList && Regex.IsMatch(clause[previousEnd..match.Index], @"^(?:\s|、|和|或|与|/)*$"));
                if (negated || dwellClause || tracksOnly || Regex.IsMatch(prefix, @"指定|选择|采用|使用|改用|限定|仅限|只用|股道为|设为", IgnoreCase))
                    (negated ? exclude : include).UnionWith(match.Groups["n"].Captures.Select(c => c.Value));
                excludedList = negated;
                previousEnd = match.Index + match.Length;
            }
        }
        return (include, exclude);
    }

    private static bool IsTurnaround(string text) => Regex.IsMatch(text, "折返|turnaround|turn back", IgnoreCase)
        || (text.Contains("始发终到") && !Regex.IsMatch(text, @"出入段|动车段|depot", IgnoreCase));

    private static string? OneOf(string text, string one, string two)
    {
        bool first = text.Contains(one, StringComparison.Ordinal);
        bool second = text.Contains(two, StringComparison.Ordinal);
        return first == second ? null : first ? one : two;
    }

    private static string ApplicableClause(string type, string text)
    {
        var words = Activities.First(a => a.Type == type).Words;
        var clauses = Regex.Split(text, ClauseBreak, IgnoreCase)
            .Where(clause => Regex.IsMatch(clause, words, IgnoreCase)).ToArray();
        return string.Join(' ', clauses);
    }
}
