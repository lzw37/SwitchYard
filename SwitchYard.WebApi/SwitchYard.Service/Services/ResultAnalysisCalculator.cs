using SwitchYard.Capacity;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

public sealed record AnalysisWindow(int StartSeconds = 0, int EndSeconds = 86400, int StepMinutes = 60)
{
    public void Validate()
    {
        long duration = (long)EndSeconds - StartSeconds;
        if (duration <= 0 || duration > 7 * 86400) throw new ArgumentException("统计时段须大于零且不超过七天。");
        if (StepMinutes is < 1 or > 1440) throw new ArgumentException("统计步长须为 1 至 1440 分钟的整数。");
        if (duration > 2016L * StepMinutes * 60) throw new ArgumentException("统计时段最多可划分为 2016 个区间，请增大步长。");
    }

    public bool Contains(double time) => time >= StartSeconds && time < EndSeconds;
}

public sealed record AnalysisResource(string Id, string Name);

public sealed class AnalysisPlanData
{
    public string StationSchemeId { get; init; } = "";
    public string StationSchemeName { get; init; } = "";
    public string OperationPlanId { get; init; } = "";
    public string OperationPlanName { get; init; } = "";
    public IReadOnlyList<TrainRow> Trains { get; init; } = [];
    public IReadOnlyList<MovementRow> Movements { get; init; } = [];
    public IReadOnlyList<TrainProcessSnapshot> Snapshots { get; init; } = [];
    public IReadOnlyList<StationRouteRow> Routes { get; init; } = [];
    public IReadOnlyList<AnalysisResource> Cells { get; init; } = [];
    public IReadOnlyList<AnalysisResource> Switches { get; init; } = [];
}

public sealed record AnalysisBin(int StartSeconds, int EndSeconds);
public sealed record TemplateTraffic(string? TemplateId, string Name, int PlanTrainCount, int Count, int UntimedCount, int[] Counts);
public sealed record RouteTraffic(string Id, string Name, int Count);
public sealed record ResourceUsage(string Id, string Name, double BusySeconds, double UtilizationPercent, double[] BinPercentages);
public sealed record AnalysisSummary(int TrainCount, int PlanTrainCount, int UntimedTrainCount, double TrainsPerHour, int MovementCount, int RouteUseCount,
    int UsedRouteCount, double? MeanCellUtilizationPercent, double? PeakCellUtilizationPercent, double? MeanSwitchUtilizationPercent,
    double? PeakSwitchUtilizationPercent, string? BusiestCellId, string? BusiestCellName);
public sealed record PlanResultAnalysis(string StationSchemeId, string StationSchemeName, string OperationPlanId, string OperationPlanName,
    int StartSeconds, int EndSeconds, int StepMinutes, AnalysisBin[] Bins, TemplateTraffic[] Templates, RouteTraffic[] Routes,
    ResourceUsage[] Cells, ResourceUsage[] Switches, AnalysisSummary Summary);

public static class ResultAnalysisCalculator
{
    private readonly record struct Interval(double Start, double End);

    public static PlanResultAnalysis Calculate(AnalysisPlanData data, AnalysisWindow window, bool includeDetails = true)
    {
        window.Validate();
        int stepSeconds = window.StepMinutes * 60;
        int duration = window.EndSeconds - window.StartSeconds;
        var bins = Enumerable.Range(0, (duration + stepSeconds - 1) / stepSeconds).Select(i =>
            new AnalysisBin(window.StartSeconds + i * stepSeconds,
                (int)Math.Min((long)window.StartSeconds + (i + 1L) * stepSeconds, window.EndSeconds))).ToArray();
        var firstStarts = new Dictionary<string, double>(StringComparer.Ordinal);
        var routeUses = new Dictionary<string, int>(StringComparer.Ordinal);
        var routeSwitches = data.Routes.Where(r => !string.IsNullOrWhiteSpace(r.ID)).ToDictionary(r => r.ID!,
            r => StationCapacityInputBuilder.ParseList(r.SwitchList), StringComparer.Ordinal);
        var cellIntervals = new Dictionary<string, List<Interval>>(StringComparer.Ordinal);
        var switchIntervals = new Dictionary<string, List<Interval>>(StringComparer.Ordinal);
        int movementCount = 0;
        foreach (var movement in data.Movements)
        {
            // The editable candidate list is not evidence that a route was actually used.
            var routeId = movement.Route?.Trim();
            if (!string.IsNullOrWhiteSpace(movement.EarliestStartTime))
            {
                double start = MovementCellOccupationStore.ParseSeconds(movement.EarliestStartTime);
                if (movement.TrainID is { Length: > 0 } trainId &&
                    (!firstStarts.TryGetValue(trainId, out var first) || first > start))
                    firstStarts[trainId] = start;
                if (window.Contains(start))
                {
                    movementCount++;
                    if (!string.IsNullOrEmpty(routeId)) routeUses[routeId] = routeUses.GetValueOrDefault(routeId) + 1;
                }
                if (routeId != null && routeSwitches.TryGetValue(routeId, out var switches) &&
                    switches.Count > 0 && !string.IsNullOrWhiteSpace(movement.LatestEndTime))
                {
                    double end = MovementCellOccupationStore.ParseSeconds(movement.LatestEndTime);
                    foreach (var id in switches) AddInterval(switchIntervals, id, start, end, window);
                }
            }
            foreach (var cell in movement.CellOccupations ?? [])
                AddInterval(cellIntervals, cell.CellID, cell.StartSeconds, cell.EndSeconds, window);
        }

        var snapshots = data.Snapshots.ToDictionary(s => s.TrainID, StringComparer.Ordinal);
        var templates = data.Trains.GroupBy(train => snapshots.GetValueOrDefault(train.ID ?? "")?.SourceTemplateID ?? "")
            .Select(group =>
            {
                var counts = includeDetails ? new int[bins.Length] : [];
                int count = 0, untimed = 0;
                foreach (var train in group)
                {
                    if (!firstStarts.TryGetValue(train.ID ?? "", out var start)) { untimed++; continue; }
                    if (!window.Contains(start)) continue;
                    count++;
                    if (includeDetails) counts[(int)((start - window.StartSeconds) / stepSeconds)]++;
                }
                var name = group.Select(t => snapshots.GetValueOrDefault(t.ID ?? "")?.SourceName).FirstOrDefault(n => !string.IsNullOrWhiteSpace(n));
                return new TemplateTraffic(group.Key.Length == 0 ? null : group.Key, name ?? group.Key, group.Count(), count, untimed, counts);
            }).OrderBy(row => row.TemplateId, StringComparer.Ordinal).ToArray();
        var routeNames = data.Routes.Where(r => !string.IsNullOrWhiteSpace(r.ID)).ToDictionary(r => r.ID!, r => r.Description, StringComparer.Ordinal);
        var routes = routeNames.Keys.Union(routeUses.Keys, StringComparer.Ordinal)
            .Select(id => new RouteTraffic(id, DisplayName(id, routeNames.GetValueOrDefault(id)), routeUses.GetValueOrDefault(id)))
            .OrderByDescending(r => r.Count).ThenBy(r => r.Id, StringComparer.Ordinal).ToArray();
        var cells = Usage(data.Cells, cellIntervals, bins, window, includeDetails);
        var switchesUsage = Usage(data.Switches, switchIntervals, bins, window, false);
        var busiestCell = cells.FirstOrDefault(r => r.BusySeconds > 0);
        var trainCount = templates.Sum(t => t.Count);
        var summary = new AnalysisSummary(trainCount, data.Trains.Count, templates.Sum(t => t.UntimedCount), trainCount * 3600.0 / duration,
            movementCount, routeUses.Values.Sum(), routeUses.Count, Mean(cells), Peak(cells), Mean(switchesUsage),
            Peak(switchesUsage), busiestCell?.Id, busiestCell?.Name);
        return new(data.StationSchemeId, data.StationSchemeName, data.OperationPlanId, data.OperationPlanName,
            window.StartSeconds, window.EndSeconds, window.StepMinutes, bins, templates, routes, cells, switchesUsage, summary);
    }

    private static void AddInterval(Dictionary<string, List<Interval>> intervals, string id, double start, double end, AnalysisWindow window)
    {
        double clippedStart = Math.Max(window.StartSeconds, start);
        double clippedEnd = Math.Min(window.EndSeconds, end);
        if (!(clippedStart < clippedEnd)) return;
        if (!intervals.TryGetValue(id, out var periods)) intervals[id] = periods = [];
        periods.Add(new(clippedStart, clippedEnd));
    }

    private static ResourceUsage[] Usage(IReadOnlyList<AnalysisResource> resources, Dictionary<string, List<Interval>> intervals,
        AnalysisBin[] bins, AnalysisWindow window, bool withBins)
    {
        var resourceNames = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var resource in resources)
            if (!string.IsNullOrWhiteSpace(resource.Id)) resourceNames[resource.Id] = DisplayName(resource.Id, resource.Name);
        // An imported plan may reference an occupied resource that has no geometry in this layout.
        foreach (var id in intervals.Keys) resourceNames.TryAdd(id, id);
        return resourceNames.Select(resource =>
        {
            var percentages = withBins ? new double[bins.Length] : [];
            double total = 0;
            if (intervals.TryGetValue(resource.Key, out var periods))
            {
                foreach (var period in Merge(periods))
                {
                    total += period.End - period.Start;
                    if (!withBins) continue;
                    int first = (int)((period.Start - window.StartSeconds) / (window.StepMinutes * 60));
                    for (int i = first; i < bins.Length && bins[i].StartSeconds < period.End; i++)
                    {
                        var bin = bins[i];
                        percentages[i] += Math.Min(period.End, bin.EndSeconds) - Math.Max(period.Start, bin.StartSeconds);
                    }
                }
                for (int i = 0; i < percentages.Length; i++)
                    percentages[i] = Percent(percentages[i], bins[i].EndSeconds - bins[i].StartSeconds);
            }
            return new ResourceUsage(resource.Key, resource.Value, total,
                Percent(total, window.EndSeconds - window.StartSeconds), percentages);
        }).OrderByDescending(r => r.BusySeconds).ThenBy(r => r.Id, StringComparer.Ordinal).ToArray();
    }

    private static IEnumerable<Interval> Merge(List<Interval> periods)
    {
        periods.Sort((left, right) => left.Start.CompareTo(right.Start));
        var current = periods[0];
        for (int i = 1; i < periods.Count; i++)
        {
            var next = periods[i];
            if (next.Start > current.End) { yield return current; current = next; }
            else current = new(current.Start, Math.Max(current.End, next.End));
        }
        yield return current;
    }

    private static string DisplayName(string id, string? name) => string.IsNullOrWhiteSpace(name) ? id : name;
    private static double Percent(double seconds, int duration) => Math.Clamp(100 * seconds / duration, 0, 100);
    private static double? Mean(ResourceUsage[] rows) => rows.Length == 0 ? null : rows.Average(row => row.UtilizationPercent);
    private static double? Peak(ResourceUsage[] rows) => rows.FirstOrDefault()?.UtilizationPercent;
}
