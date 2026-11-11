using System.Diagnostics;
using System.Globalization;
using Serilog;
using SwitchYard.Capacity;

namespace SwitchYard.CapacitySolver;

/// <summary>固定初始进路及逐电路占用顺序，利用事件活动 DAG 的最长路压缩作业计划。</summary>
public sealed class FastCapacitySolver : ICapacitySolver
{
    public const string ModelId = "station-capacity-fast-v1";
    private const double DaySeconds = 86_400;
    private const double MaximumHorizonSeconds = 7 * DaySeconds;
    private const double Epsilon = 1e-7;
    private static readonly ILogger Logger = Log.ForContext<FastCapacitySolver>();

    public CapacityModelDescriptor Descriptor { get; } = new()
    {
        Id = ModelId,
        Name = "铁路车站通过能力启发式求解器",
        Version = "2.6.0",
        Description = "固定初始进路与资源占用顺序，保持严格事件间隔，按最小时间间隔进行拓扑最长路求解；普通持续时间超出原上限时返回提示，并校验资源冲突。"
    };

    public async Task<StationCapacitySolveResult> SolveAsync(CapacityProblem problem,
        CapacitySolverExecutionContext executionContext, Func<int, string, Task> reportProgress,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(problem);
        ArgumentNullException.ThrowIfNull(executionContext);
        ArgumentNullException.ThrowIfNull(reportProgress);
        cancellationToken.ThrowIfCancellationRequested();
        ValidateInput(problem);
        await reportProgress(10, "输入数据校验完成");
        var result = await Task.Run(() => Solve(problem, executionContext, reportProgress, cancellationToken), cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        await reportProgress(100, result.HasSolution
            ? result.Warnings.Count == 0 ? "冲突校验通过，标准求解结果已生成" : $"标准求解结果已生成，含 {result.Warnings.Count} 项时长上限提示"
            : $"求解结束：{result.Status}");
        cancellationToken.ThrowIfCancellationRequested();
        return result;
    }

    private static StationCapacitySolveResult Solve(CapacityProblem problem, CapacitySolverExecutionContext context,
        Func<int, string, Task> progress, CancellationToken cancellationToken)
    {
        var watch = Stopwatch.StartNew();
        var settings = problem.Settings ?? new();
        var budget = Math.Clamp(settings.TimeLimitSeconds, 1, 86_400);
        void Check()
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (watch.Elapsed.TotalSeconds >= budget) throw new SolveFailure("not-solved", "快速求解已达到时间上限。");
        }
        void Report(int percent, string message)
        {
            Check();
            progress(percent, message).GetAwaiter().GetResult();
            Check();
        }
        var result = new StationCapacitySolveResult
        {
            ModelId = ModelId, Solver = "FastCapacitySolver DAG longest path", TrainCount = problem.Trains.Count
        };
        try
        {
            var network = BuildNetwork(problem, settings, Check);
            Report(35, $"已固定 {network.Movements.Count} 项作业的初始进路和资源占用顺序");
            var times = LongestPaths(network, Check);
            Report(75, $"事件活动网络求解完成：{network.Nodes.Count} 个节点、{network.Constraints.Count} 项时间约束");
            // 严格间隔、下限、时间窗和资源互斥必须满足；普通持续时间上限仅用于结果提示。
            times = times.Select(value => Math.Round(value, 7)).ToArray();
            var warnings = ValidateSolution(network, times, Check);
            BuildResult(problem, settings, network, times, result);
            result.Warnings.AddRange(warnings);
            foreach (var warning in warnings)
            {
                Check();
                Logger.Warning("快速能力求解提示：{Reason}", warning);
                context.Log?.Invoke(warning);
            }
            Report(95, warnings.Count == 0
                ? "事件、严格间隔、最小间隔、固定顺序及轨道电路冲突校验通过"
                : $"事件、严格间隔、最小间隔及资源冲突校验通过，{warnings.Count} 项原时长上限未满足，详见结果提示");
            result.HasSolution = true;
            // feasible 表示含严格间隔的快速模型可行；普通时长上限的违约随 Warnings 返回。
            result.Status = "feasible";
        }
        catch (SolveFailure failure)
        {
            result.Status = failure.Status;
            result.HasSolution = false;
            result.Trains.Clear();
            result.Warnings.Clear();
            result.ObjectiveValue = result.BestBound = result.MipGap = 0;
            result.TotalOccupationTimeSeconds = result.CapacityValue = 0;
            Logger.Warning("快速能力求解停止：{Reason}", failure.Message);
            context.Log?.Invoke(failure.Message);
        }
        result.SolveTimeSeconds = watch.Elapsed.TotalSeconds;
        result.CompletedAt = DateTimeOffset.UtcNow;
        context.Log?.Invoke($"FastCapacitySolver: {result.Status}, {result.SolveTimeSeconds:F3}s");
        return result;
    }

    private static Network BuildNetwork(CapacityProblem problem, StationCapacitySolveSettings settings, Action check)
    {
        var network = new Network();
        var horizon = EffectiveHorizon(problem.Input);
        var choices = new Dictionary<CapacityMovement, CapacityRouteOption>();
        foreach (var train in problem.Trains)
        {
            check();
            if (train.Process is { } process)
            {
                foreach (var ev in process.Events)
                {
                    var index = network.AddNode($"{train.Id}/{ev.Id}", 0, horizon);
                    network.Events.Add(ev, index);
                    ApplyWindow(network.Nodes[index], ev.OriginalTimeSeconds, ev.FixedTimeSeconds, settings);
                }
            }
            Movement? previous = null;
            foreach (var movement in train.Movements.OrderBy(item => item.Input.Sequence))
            {
                check();
                var source = movement.Input;
                var routeId = source.OriginalRouteId;
                if (string.IsNullOrWhiteSpace(routeId))
                {
                    if (movement.RouteOptions.Count != 1)
                        throw new InvalidOperationException($"列车 {train.Id} 的作业 {movement.Id} 缺少初始进路 OriginalRouteId，无法固定多个候选进路的选择。");
                    routeId = movement.RouteOptions[0].Route.Id;
                }
                var option = movement.RouteOptions.FirstOrDefault(item => string.Equals(item.Route.Id, routeId, StringComparison.OrdinalIgnoreCase))
                    ?? throw new InvalidOperationException($"列车 {train.Id} 的作业 {movement.Id} 初始进路 {routeId} 不在可行候选中。");
                choices.Add(movement, option);
                var upper = train.Process is null ? Math.Min(horizon, DaySeconds) : horizon;
                var start = movement.StartEvent is { } startEvent ? network.Events[startEvent] : network.AddNode($"{train.Id}/{movement.Id}/start", 0, upper);
                var end = movement.EndEvent is { } endEvent ? network.Events[endEvent] : network.AddNode($"{train.Id}/{movement.Id}/end", 0, upper);
                ApplyWindow(network.Nodes[start], source.OriginalStartSeconds, null, settings);
                ApplyWindow(network.Nodes[end], source.OriginalEndSeconds, null, settings);
                var current = new Movement(movement, option, start, end, network.Movements.Count);
                network.Movements.Add(current);
                network.AddConstraint(start, end, source.MinDurationSeconds, source.MaxDurationSeconds,
                    $"列车 {train.Input.TrainNumber ?? train.Id} 的活动 {source.Name}（{movement.Id}）持续时间");
                if (train.Process is null && previous is not null)
                    network.AddConstraint(previous.End, start, 0, 0, $"{train.Id} 相邻作业衔接", isExact: true);
                previous = current;
                // 同一活动在同一电路上的重复资源引用只建一次占用，避免与自身建立互斥边。
                foreach (var window in option.Occupations.DistinctBy(window => window.Cell))
                {
                    if (!double.IsFinite(window.StartOccupationShiftSeconds) || !double.IsFinite(window.EndOccupationShiftSeconds))
                        throw new InvalidOperationException($"{train.Id}/{movement.Id}/{window.Cell.Id} 占用偏移无效。");
                    var occupation = new Occupation(current, window);
                    if (!network.Occupations.TryGetValue(window.Cell, out var list)) network.Occupations[window.Cell] = list = [];
                    list.Add(occupation);
                    // 占用起讫分别引用作业起点和终点，与 MIP 使用完全相同的领域窗口。
                    network.AddConstraint(start, end, window.StartOccupationShiftSeconds - window.EndOccupationShiftSeconds,
                        null, $"{train.Id}/{movement.Id}/{window.Cell.Id} 占用区间");
                }
            }
            if (train.Process is { } execution)
                foreach (var precedence in execution.Precedences)
                    network.AddConstraint(network.Events[precedence.LeadingEvent], network.Events[precedence.FollowingEvent],
                        precedence.IntervalSeconds, precedence.IsExact ? precedence.IntervalSeconds : null,
                        $"{train.Id}/{precedence.LeadingEvent.Id}/{precedence.FollowingEvent.Id} 事件间隔", precedence.IsExact);
        }
        if (!ValidateRoutes(problem, choices, check))
            throw new SolveFailure("infeasible", "初始进路与事件地点、锚或相邻作业衔接约束不一致。");

        foreach (var (cell, occupations) in network.Occupations)
        {
            check();
            // 同刻按输入列车及作业顺序稳定排序，各电路独立使用自身的占用起点偏移。
            occupations.Sort((left, right) =>
            {
                var order = left.OriginalStart.CompareTo(right.OriginalStart);
                return order != 0 ? order : left.Movement.Index.CompareTo(right.Movement.Index);
            });
            // 同车和跨车的不同活动统一互斥。占用区间已保证非负，连接相邻占用即可
            // 通过传递关系保持全部活动的资源顺序，每个电路只需线性数量的边。
            for (var index = 1; index < occupations.Count; index++)
            {
                check();
                var leading = occupations[index - 1];
                var following = occupations[index];
                network.AddConstraint(leading.Movement.End, following.Movement.Start,
                    leading.Window.EndOccupationShiftSeconds - following.Window.StartOccupationShiftSeconds,
                    null, $"{cell.Id} 资源占用先后");
            }
        }
        return network;
    }

    /// <summary>合并严格间隔关联的事件，再按下限计算 DAG 最长路径；普通持续时间上限仅用于结果检查。</summary>
    private static double[] LongestPaths(Network network, Action check)
    {
        var union = new TimeComponents(network.Nodes.Count);
        foreach (var constraint in network.Constraints)
        {
            check();
            // 仅显式严格间隔和旧式连续衔接是硬等式，普通活动 min == max 仍按上限提示处理。
            if (constraint.IsExact && !union.Join(constraint.From, constraint.To, constraint.Minimum))
                throw new SolveFailure("infeasible", $"严格时间间隔矛盾：{constraint.Label}。");
        }
        var roots = new Dictionary<int, int>();
        var components = new int[network.Nodes.Count];
        var offsets = new double[network.Nodes.Count];
        var lower = new List<double>();
        var upper = new List<double>();
        var upperLabels = new List<string>();
        for (var index = 0; index < network.Nodes.Count; index++)
        {
            check();
            var (root, offset) = union.Find(index);
            if (!roots.TryGetValue(root, out var component))
            {
                roots.Add(root, component = roots.Count);
                lower.Add(double.NegativeInfinity);
                upper.Add(double.PositiveInfinity);
                upperLabels.Add(network.Nodes[index].Label);
            }
            components[index] = component;
            offsets[index] = offset;
            lower[component] = Math.Max(lower[component], network.Nodes[index].Lower - offset);
            var bound = network.Nodes[index].Upper - offset;
            if (bound < upper[component])
            {
                upper[component] = bound;
                upperLabels[component] = network.Nodes[index].Label;
            }
        }
        var edges = Enumerable.Range(0, roots.Count).Select(_ => new Dictionary<int, double>()).ToArray();
        foreach (var constraint in network.Constraints)
        {
            check();
            var source = components[constraint.From];
            var target = components[constraint.To];
            var weight = constraint.Minimum + offsets[constraint.From] - offsets[constraint.To];
            if (source == target)
            {
                if (weight > Epsilon) throw new SolveFailure("infeasible", $"时间关系与严格间隔矛盾：{constraint.Label}。");
                continue;
            }
            edges[source][target] = Math.Max(edges[source].GetValueOrDefault(target, double.NegativeInfinity), weight);
        }
        var degrees = new int[roots.Count];
        foreach (var outgoing in edges)
            foreach (var target in outgoing.Keys) degrees[target]++;
        var queue = new Queue<int>(Enumerable.Range(0, degrees.Length).Where(index => degrees[index] == 0));
        var order = new List<int>(roots.Count);
        while (queue.TryDequeue(out var source))
        {
            check();
            order.Add(source);
            foreach (var target in edges[source].Keys) if (--degrees[target] == 0) queue.Enqueue(target);
        }
        if (order.Count != roots.Count)
        {
            var blocked = string.Join("、", Enumerable.Range(0, degrees.Length).Where(index => degrees[index] > 0).Take(5).Select(index => upperLabels[index]));
            throw new SolveFailure("not-solved", $"固定资源顺序的事件网络含环，无法进行 DAG 拓扑求解；相关节点：{blocked}。");
        }
        var times = lower.ToArray();
        for (var index = 0; index < times.Length; index++) CheckUpper(index);
        foreach (var source in order)
        {
            check();
            foreach (var (target, weight) in edges[source])
            {
                var candidate = times[source] + weight;
                if (candidate <= times[target] + Epsilon) continue;
                times[target] = candidate;
                CheckUpper(target);
            }
        }
        void CheckUpper(int index)
        {
            if (times[index] > upper[index] + Epsilon)
                throw new SolveFailure("infeasible", $"事件 {upperLabels[index]} 超出允许时间窗或固定时刻。");
        }
        return Enumerable.Range(0, network.Nodes.Count).Select(index => times[components[index]] + offsets[index]).ToArray();
    }

    private static List<string> ValidateSolution(Network network, double[] times, Action check)
    {
        var warnings = new List<string>();
        for (var index = 0; index < network.Nodes.Count; index++)
        {
            check();
            var node = network.Nodes[index];
            if (!double.IsFinite(times[index]) || times[index] < node.Lower - Epsilon || times[index] > node.Upper + Epsilon)
                throw new SolveFailure("abnormal", $"结果时间窗校验失败：{node.Label}。");
        }
        foreach (var constraint in network.Constraints)
        {
            check();
            var elapsed = times[constraint.To] - times[constraint.From];
            if (constraint.IsExact && Math.Abs(elapsed - constraint.Minimum) > 2 * Epsilon)
                throw new SolveFailure("abnormal", $"结果严格时间间隔校验失败：{constraint.Label}。");
            if (elapsed < constraint.Minimum - 2 * Epsilon)
                throw new SolveFailure("abnormal", $"结果时间约束校验失败：{constraint.Label}。");
            if (!constraint.IsExact && constraint.Maximum is double maximum && elapsed > maximum + 2 * Epsilon)
                warnings.Add(FormattableString.Invariant(
                    $"{constraint.Label}：实际 {elapsed:0.#######} 秒，超过原上限 {maximum:0.#######} 秒，超出 {elapsed - maximum:0.#######} 秒；已保留求解结果。"));
        }
        foreach (var (cell, occupations) in network.Occupations)
        {
            // 按初始资源顺序检查全部活动，同一列车的其他活动同样必须先释放资源。
            var priorEnd = double.NegativeInfinity;
            foreach (var occupation in occupations)
            {
                check();
                var train = occupation.Movement.Source.Train;
                var start = Math.Round(times[occupation.Movement.Start] + occupation.Window.StartOccupationShiftSeconds, 7);
                var end = Math.Round(times[occupation.Movement.End] + occupation.Window.EndOccupationShiftSeconds, 7);
                if (!double.IsFinite(start) || !double.IsFinite(end) || end < start - 2 * Epsilon || start < priorEnd - 2 * Epsilon)
                    throw new SolveFailure("abnormal", $"轨道电路 {cell.Id} 的结果存在占用冲突或顺序改变：{train.Id}/{occupation.Movement.Source.Id}。");
                priorEnd = Math.Max(priorEnd, end);
            }
        }
        return warnings;
    }

    private static void BuildResult(CapacityProblem problem, StationCapacitySolveSettings settings, Network network,
        double[] times, StationCapacitySolveResult result)
    {
        var byTrain = network.Movements.ToLookup(movement => movement.Source.Train);
        var objective = settings.Objective?.Trim().ToLowerInvariant();
        foreach (var train in problem.Trains)
        {
            var trainResult = new StationCapacityTrainResult
            {
                Id = train.Id, TrainType = train.Input.TrainType, CalculationParameterSetId = train.Input.CalculationParameterSetId
            };
            if (train.Process is { } process)
                foreach (var ev in process.Events) trainResult.EventTimes.Add(ev.Id, times[network.Events[ev]]);
            foreach (var movement in byTrain[train])
            {
                var start = times[movement.Start]; var end = times[movement.End];
                var movementResult = new StationCapacityMovementResult
                {
                    Id = movement.Source.Id, Name = movement.Source.Input.Name, RouteId = movement.Option.Route.Id,
                    StartSeconds = start, EndSeconds = end, StartTime = FormatTime(start), EndTime = FormatTime(end)
                };
                foreach (var occupation in movement.Option.Occupations)
                {
                    var occupationStart = Math.Round(start + occupation.StartOccupationShiftSeconds, 7);
                    var occupationEnd = Math.Round(end + occupation.EndOccupationShiftSeconds, 7);
                    movementResult.CellOccupations.Add(new()
                    {
                        CellId = occupation.Cell.Id, StartSeconds = occupationStart, EndSeconds = occupationEnd,
                        StartTime = FormatTime(occupationStart), EndTime = FormatTime(occupationEnd)
                    });
                    result.TotalOccupationTimeSeconds = Math.Max(result.TotalOccupationTimeSeconds, occupationEnd);
                }
                trainResult.Movements.Add(movementResult);
                result.ObjectiveValue += objective switch { "min-duration" => end - start, "min-start-and-end" => start + end, _ => end };
                result.BestBound += objective switch
                {
                    "min-duration" => movement.Source.Input.MinDurationSeconds,
                    "min-start-and-end" => network.Nodes[movement.Start].Lower + network.Nodes[movement.End].Lower,
                    _ => network.Nodes[movement.End].Lower
                };
            }
            result.Trains.Add(trainResult);
        }
        result.BestBound = Math.Min(result.BestBound, result.ObjectiveValue);
        result.MipGap = Math.Abs(result.ObjectiveValue) < Epsilon ? 0 : Math.Max(0, (result.ObjectiveValue - result.BestBound) / Math.Abs(result.ObjectiveValue));
        result.CapacityValue = result.TotalOccupationTimeSeconds <= 0 ? 0 : result.TrainCount * 64_800d / result.TotalOccupationTimeSeconds;
    }

    private static void ApplyWindow(Node node, double? original, double? fixedTime, StationCapacitySolveSettings settings)
    {
        if (original is double reference)
        {
            node.Lower = Math.Max(node.Lower, reference - settings.LeftShiftToleranceSeconds);
            node.Upper = Math.Min(node.Upper, reference + settings.RightShiftToleranceSeconds);
        }
        if (fixedTime is double value)
        {
            node.Lower = Math.Max(node.Lower, value); node.Upper = Math.Min(node.Upper, value);
        }
    }

    /// <summary>验证固定进路对应的事件地点及锚选择是否存在一致赋值，不修改领域对象。</summary>
    private static bool ValidateRoutes(CapacityProblem problem,
        IReadOnlyDictionary<CapacityMovement, CapacityRouteOption> choices, Action check)
    {
        foreach (var train in problem.Trains)
        {
            check();
            if (train.Process is not { } process)
            {
                var ordered = train.Movements.OrderBy(movement => movement.Input.Sequence).ToArray();
                for (var index = 1; index < ordered.Length; index++)
                {
                    var previous = choices[ordered[index - 1]].Route.Cells;
                    var current = choices[ordered[index]].Route.Cells;
                    if (previous.Count == 0 || current.Count == 0 || !ReferenceEquals(previous[^1], current[0])) return false;
                }
                continue;
            }

            var domains = new Dictionary<CapacityTrainAnchor, HashSet<CapacityRoute>>();
            foreach (var anchor in process.Anchors)
            {
                var domain = anchor.Routes.ToHashSet();
                if (anchor.Movement is { } owner) domain.IntersectWith([choices[owner].Route]);
                if (domain.Count == 0) return false;
                domains.Add(anchor, domain);
            }
            var locations = process.Events.Where(ev => ev.Locations.Count > 0)
                .ToDictionary(ev => ev, ev => ev.Locations.ToHashSet());
            foreach (var movement in train.Movements)
            {
                var option = choices[movement];
                if (movement.StartEvent is { } start && locations.TryGetValue(start, out var starts)) starts.IntersectWith(option.StartLocations);
                if (movement.EndEvent is { } end && locations.TryGetValue(end, out var ends)) ends.IntersectWith(option.EndLocations);
            }

            // 每个事件的候选地点是一组析取条件。无锚地点使该事件无需锚选择；其余条件
            // 要求某个锚选中指定停留进路。所有事件必须共用同一套锚赋值。
            var clauses = new List<(CapacityTrainAnchor Anchor, CapacityRoute Route)[]>();
            foreach (var possible in locations.Values)
            {
                check();
                if (possible.Count == 0) return false;
                if (possible.Any(location => location.Anchor is null || location.DwellingRoute is null)) continue;
                var clause = possible.Select(location => (Anchor: location.Anchor!, Route: location.DwellingRoute!))
                    .Where(choice => domains.TryGetValue(choice.Anchor, out var routes) && routes.Contains(choice.Route)).Distinct().ToArray();
                if (clause.Length == 0) return false;
                clauses.Add(clause);
            }
            var selected = domains.Where(pair => pair.Value.Count == 1).ToDictionary(pair => pair.Key, pair => pair.Value.Single());
            if (!Search()) return false;

            // 只对未满足事件中的锚做存在性回溯，不能用逐事件贪心选择误拒可行计划。
            bool Search()
            {
                check();
                (CapacityTrainAnchor Anchor, CapacityRoute Route)[]? branch = null;
                foreach (var clause in clauses)
                {
                    if (clause.Any(choice => selected.TryGetValue(choice.Anchor, out var route) && ReferenceEquals(route, choice.Route))) continue;
                    var available = clause.Where(choice => !selected.ContainsKey(choice.Anchor)).ToArray();
                    if (available.Length == 0) return false;
                    if (branch is null || available.Length < branch.Length) branch = available;
                }
                if (branch is null) return true;
                foreach (var choice in branch)
                {
                    selected.Add(choice.Anchor, choice.Route);
                    if (Search()) return true;
                    selected.Remove(choice.Anchor);
                }
                return false;
            }
        }
        return true;
    }

    private static void ValidateInput(CapacityProblem problem)
    {
        var input = problem.Input;
        if (!double.IsFinite(input.HorizonSeconds) || input.HorizonSeconds <= 0 || input.HorizonSeconds > MaximumHorizonSeconds)
            throw new InvalidOperationException("求解时间范围无效，最长支持七天。");
        if (input.Settings is { } settings && (settings.LeftShiftToleranceSeconds < 0 || settings.RightShiftToleranceSeconds < 0))
            throw new InvalidOperationException("时间移位容差不能为负数。");
        foreach (var train in problem.Trains)
        {
            if (string.IsNullOrWhiteSpace(train.Id)) throw new InvalidOperationException("列车 ID 不能为空。");
            foreach (var movement in train.Movements)
            {
                var source = movement.Input;
                if (!ValidTime(source.OriginalStartSeconds) || !ValidTime(source.OriginalEndSeconds) ||
                    !double.IsFinite(source.MinDurationSeconds) || !double.IsFinite(source.MaxDurationSeconds) ||
                    source.MinDurationSeconds < 0 || source.MaxDurationSeconds < source.MinDurationSeconds)
                    throw new InvalidOperationException($"列车 {train.Id} 的作业 {movement.Id} 时刻或持续时间无效。");
            }
            if (train.Process is not { } process) continue;
            if (!ValidTime(process.OriginSeconds)) throw new InvalidOperationException($"列车 {train.Id} 过程基准时刻无效。");
            foreach (var ev in process.Events)
                if (ev.OriginalTimeSeconds is double original && !ValidTime(original) || ev.FixedTimeSeconds is double fixedTime && !ValidTime(fixedTime))
                    throw new InvalidOperationException($"列车 {train.Id} 的事件 {ev.Id} 时刻无效。");
            foreach (var precedence in process.Precedences)
                if (!double.IsFinite(precedence.IntervalSeconds) || precedence.IntervalSeconds < 0)
                    throw new InvalidOperationException($"列车 {train.Id} 的事件间隔无效。");
        }
        static bool ValidTime(double value) => double.IsFinite(value) && value >= 0 && value <= MaximumHorizonSeconds;
    }

    private static double EffectiveHorizon(StationCapacitySolveInput input)
    {
        var trains = input.Trains.Where(train => train.ProcessConstraints is not null).ToList();
        var reference = trains.SelectMany(train => train.ProcessConstraints!.Events)
            .SelectMany(ev => new[] { ev.OriginalTimeSeconds, ev.FixedTimeSeconds }).Where(time => time.HasValue).Select(time => time!.Value)
            .Concat(trains.SelectMany(train => train.Movements).SelectMany(movement => new[] { movement.OriginalStartSeconds, movement.OriginalEndSeconds }))
            .Concat(trains.Select(train => train.ProcessConstraints!.OriginSeconds)).DefaultIfEmpty(0).Max();
        return Math.Max(input.HorizonSeconds, Math.Min(MaximumHorizonSeconds, reference + (input.Settings?.RightShiftToleranceSeconds ?? 50_400)));
    }

    private static string FormatTime(double seconds)
    {
        var sign = seconds < 0 ? "-" : string.Empty;
        var time = TimeSpan.FromSeconds(Math.Round(Math.Abs(seconds), 7));
        var clock = $"{time.Hours:00}:{time.Minutes:00}:{time.Seconds:00}";
        var fraction = (time.Ticks % TimeSpan.TicksPerSecond).ToString("D7", CultureInfo.InvariantCulture).TrimEnd('0');
        if (fraction.Length > 0) clock += "." + fraction;
        return time.Days > 0 ? $"{sign}D+{time.Days} {clock}" : sign + clock;
    }

    private sealed class Network
    {
        public List<Node> Nodes { get; } = [];
        public List<TimeConstraint> Constraints { get; } = [];
        public Dictionary<CapacityTrainEvent, int> Events { get; } = [];
        public List<Movement> Movements { get; } = [];
        public Dictionary<CapacityCell, List<Occupation>> Occupations { get; } = [];
        public int AddNode(string label, double lower, double upper)
        {
            Nodes.Add(new(label, lower, upper)); return Nodes.Count - 1;
        }
        public void AddConstraint(int from, int to, double minimum, double? maximum, string label, bool isExact = false) =>
            Constraints.Add(new(from, to, minimum, maximum, label, isExact));
    }
    private sealed class Node(string label, double lower, double upper)
    {
        public string Label { get; } = label;
        public double Lower { get; set; } = lower;
        public double Upper { get; set; } = upper;
    }
    private sealed record Movement(CapacityMovement Source, CapacityRouteOption Option, int Start, int End, int Index);
    private sealed record Occupation(Movement Movement, CapacityOccupationWindow Window)
    {
        public double OriginalStart => (Movement.Source.StartEvent?.OriginalTimeSeconds ?? Movement.Source.Input.OriginalStartSeconds) + Window.StartOccupationShiftSeconds;
    }
    private sealed record TimeConstraint(int From, int To, double Minimum, double? Maximum, string Label, bool IsExact);
    private sealed class SolveFailure(string status, string message) : Exception(message)
    {
        public string Status { get; } = status;
    }

    /// <summary>保存事件相对组基准的时刻偏移，使严格间隔在整体推迟后仍保持不变。</summary>
    private sealed class TimeComponents(int count)
    {
        private readonly int[] parents = Enumerable.Range(0, count).ToArray();
        private readonly int[] sizes = Enumerable.Repeat(1, count).ToArray();
        private readonly double[] offsets = new double[count];

        public (int Root, double Offset) Find(int node)
        {
            if (parents[node] == node) return (node, 0);
            var (root, offset) = Find(parents[node]);
            offsets[node] += offset;
            parents[node] = root;
            return (root, offsets[node]);
        }

        public bool Join(int from, int to, double difference)
        {
            var (a, offsetA) = Find(from);
            var (b, offsetB) = Find(to);
            if (a == b) return Math.Abs(offsetB - offsetA - difference) <= Epsilon;
            var delta = offsetA + difference - offsetB;
            if (sizes[a] >= sizes[b])
            {
                parents[b] = a; offsets[b] = delta; sizes[a] += sizes[b];
            }
            else
            {
                parents[a] = b; offsets[a] = -delta; sizes[b] += sizes[a];
            }
            return true;
        }
    }
}
