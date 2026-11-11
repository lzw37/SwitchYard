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
        Description = "固定初始进路与资源占用顺序，通过事件活动网络拓扑排序及最长路径求解，并校验时间约束与资源冲突。"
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
        await reportProgress(100, result.HasSolution ? "冲突校验通过，标准求解结果已生成" : $"求解结束：{result.Status}");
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
            // 校验实际输出精度的时刻，禁止将未经验证的部分计划作为可行结果返回。
            times = times.Select(value => Math.Round(value, 7)).ToArray();
            ValidateSolution(network, times, Check);
            BuildResult(problem, settings, network, times, result);
            Report(95, "事件、持续时间、固定顺序及轨道电路冲突校验通过");
            result.HasSolution = true;
            // 固定进路和顺序只得到受限问题的解，不声明原始 MIP 的全局最优性。
            result.Status = "feasible";
        }
        catch (SolveFailure failure)
        {
            result.Status = failure.Status;
            result.HasSolution = false;
            result.Trains.Clear();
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
                network.AddConstraint(start, end, source.MinDurationSeconds, source.MaxDurationSeconds, $"{train.Id}/{movement.Id} 持续时间");
                if (train.Process is null && previous is not null)
                    network.AddConstraint(previous.End, start, 0, 0, $"{train.Id} 相邻作业衔接");
                previous = current;
                foreach (var window in option.Occupations)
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
                        $"{train.Id}/{precedence.LeadingEvent.Id}/{precedence.FollowingEvent.Id} 事件间隔");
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
            // 同一列车的连续占用组成一组。组间汇合节点表达所有前组结束 <= 所有后组开始，
            // 保留同车可重叠的 MIP 语义，同时将逐电路的资源边数控制为线性规模。
            var runs = new List<List<Occupation>>();
            foreach (var occupation in occupations)
            {
                if (runs.Count == 0 || !ReferenceEquals(runs[^1][0].Movement.Source.Train, occupation.Movement.Source.Train)) runs.Add([]);
                runs[^1].Add(occupation);
            }
            for (var index = 1; index < runs.Count; index++)
            {
                check();
                var boundary = network.AddNode($"{cell.Id}/order/{index}", double.NegativeInfinity, double.PositiveInfinity);
                foreach (var occupation in runs[index - 1])
                    network.AddConstraint(occupation.Movement.End, boundary, occupation.Window.EndOccupationShiftSeconds, null, $"{cell.Id} 前序释放");
                foreach (var occupation in runs[index])
                    network.AddConstraint(boundary, occupation.Movement.Start, -occupation.Window.StartOccupationShiftSeconds, null, $"{cell.Id} 后序占用");
            }
        }
        return network;
    }

    /// <summary>合并精确间隔，拓扑求最长路；有限持续时间上界通过反向下界传播保留。</summary>
    private static double[] LongestPaths(Network network, Action check)
    {
        var union = new TimeComponents(network.Nodes.Count);
        foreach (var constraint in network.Constraints)
        {
            check();
            if (constraint.Maximum == constraint.Minimum && !union.Join(constraint.From, constraint.To, constraint.Minimum))
                throw new SolveFailure("infeasible", $"精确时间关系矛盾：{constraint.Label}。");
        }
        var roots = new Dictionary<int, int>();
        var components = new int[network.Nodes.Count];
        var offsets = new double[network.Nodes.Count];
        var lower = new List<double>();
        var upper = new List<double>();
        var labels = new List<string>();
        for (var i = 0; i < network.Nodes.Count; i++)
        {
            check();
            var (root, offset) = union.Find(i);
            if (!roots.TryGetValue(root, out var component))
            {
                roots.Add(root, component = roots.Count);
                lower.Add(double.NegativeInfinity); upper.Add(double.PositiveInfinity); labels.Add(network.Nodes[i].Label);
            }
            components[i] = component; offsets[i] = offset;
            lower[component] = Math.Max(lower[component], network.Nodes[i].Lower - offset);
            upper[component] = Math.Min(upper[component], network.Nodes[i].Upper - offset);
        }
        var edges = Enumerable.Range(0, roots.Count).Select(_ => new Dictionary<int, double>()).ToArray();
        var maximumEdges = new List<Edge>();
        foreach (var constraint in network.Constraints)
        {
            check();
            AddEdge(constraint.From, constraint.To, constraint.Minimum, false, constraint.Label);
            if (constraint.Maximum is double maximum && maximum != constraint.Minimum)
                AddEdge(constraint.To, constraint.From, -maximum, true, constraint.Label);
        }
        void AddEdge(int from, int to, double weight, bool maximum, string label)
        {
            weight += offsets[from] - offsets[to];
            var source = components[from]; var target = components[to];
            if (source == target)
            {
                if (weight > Epsilon) throw new SolveFailure("infeasible", $"时间关系矛盾：{label}。");
                return;
            }
            if (maximum) maximumEdges.Add(new(source, target, weight));
            else edges[source][target] = Math.Max(edges[source].GetValueOrDefault(target, double.NegativeInfinity), weight);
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
            var blocked = string.Join("、", Enumerable.Range(0, degrees.Length).Where(index => degrees[index] > 0).Take(5).Select(index => labels[index]));
            throw new SolveFailure("not-solved", $"固定资源顺序的事件网络含环，无法进行 DAG 拓扑求解；相关节点：{blocked}。");
        }
        var times = lower.ToArray();
        for (var index = 0; index < times.Length; index++) CheckUpper(index);
        // 每轮沿 DAG 一次传播。上界要求 t_start >= t_end - maxDuration，可反向推迟起点，
        // 再沿拓扑序传播。最多 |V| 轮仍有提升说明完整差分约束存在正环。
        for (var pass = 0; pass < roots.Count; pass++)
        {
            foreach (var source in order)
            {
                check();
                foreach (var (target, weight) in edges[source]) Relax(source, target, weight);
            }
            var changed = false;
            foreach (var edge in maximumEdges)
            {
                check();
                changed |= Relax(edge.From, edge.To, edge.Weight);
            }
            if (!changed) break;
            if (pass == roots.Count - 1)
                throw new SolveFailure("infeasible", "持续时间上界与固定事件、资源顺序形成矛盾的时间约束。");
        }
        bool Relax(int source, int target, double weight)
        {
            var candidate = times[source] + weight;
            if (candidate <= times[target] + Epsilon) return false;
            times[target] = candidate;
            CheckUpper(target);
            return true;
        }
        void CheckUpper(int index)
        {
            if (times[index] > upper[index] + Epsilon)
                throw new SolveFailure("infeasible", $"事件 {labels[index]} 超出允许时间窗或固定时刻。");
        }
        return Enumerable.Range(0, network.Nodes.Count).Select(index => times[components[index]] + offsets[index]).ToArray();
    }

    private static void ValidateSolution(Network network, double[] times, Action check)
    {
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
            if (elapsed < constraint.Minimum - 2 * Epsilon || constraint.Maximum is double maximum && elapsed > maximum + 2 * Epsilon)
                throw new SolveFailure("abnormal", $"结果时间约束校验失败：{constraint.Label}。");
        }
        foreach (var (cell, occupations) in network.Occupations)
        {
            // 按初始顺序扫描每列车已释放的最晚时刻。前两名即可在 O(1) 时间排除本车。
            CapacityTrain? firstTrain = null, secondTrain = null;
            var firstEnd = double.NegativeInfinity; var secondEnd = double.NegativeInfinity;
            foreach (var occupation in occupations)
            {
                check();
                var train = occupation.Movement.Source.Train;
                var start = Math.Round(times[occupation.Movement.Start] + occupation.Window.StartOccupationShiftSeconds, 7);
                var end = Math.Round(times[occupation.Movement.End] + occupation.Window.EndOccupationShiftSeconds, 7);
                var priorEnd = ReferenceEquals(firstTrain, train) ? secondEnd : firstEnd;
                if (!double.IsFinite(start) || !double.IsFinite(end) || end < start - 2 * Epsilon || start < priorEnd - 2 * Epsilon)
                    throw new SolveFailure("abnormal", $"轨道电路 {cell.Id} 的结果存在占用冲突或顺序改变：{train.Id}/{occupation.Movement.Source.Id}。");
                if (ReferenceEquals(firstTrain, train)) firstEnd = Math.Max(firstEnd, end);
                else if (end > firstEnd)
                {
                    secondTrain = firstTrain; secondEnd = firstEnd; firstTrain = train; firstEnd = end;
                }
                else if (ReferenceEquals(secondTrain, train)) secondEnd = Math.Max(secondEnd, end);
                else if (end > secondEnd) { secondTrain = train; secondEnd = end; }
            }
        }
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
        public void AddConstraint(int from, int to, double minimum, double? maximum, string label) =>
            Constraints.Add(new(from, to, minimum, maximum, label));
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
    private sealed record TimeConstraint(int From, int To, double Minimum, double? Maximum, string Label);
    private readonly record struct Edge(int From, int To, double Weight);
    private sealed class SolveFailure(string status, string message) : Exception(message)
    {
        public string Status { get; } = status;
    }

    /// <summary>带相对时刻偏移的并查集，将精确间隔的事件合并，避免等式形成伪循环。</summary>
    private sealed class TimeComponents(int count)
    {
        private readonly int[] parents = Enumerable.Range(0, count).ToArray();
        private readonly int[] sizes = Enumerable.Repeat(1, count).ToArray();
        private readonly double[] offsets = new double[count];
        public (int Root, double Offset) Find(int node)
        {
            if (parents[node] == node) return (node, 0);
            var (root, offset) = Find(parents[node]);
            offsets[node] += offset; parents[node] = root;
            return (root, offsets[node]);
        }
        public bool Join(int from, int to, double difference)
        {
            var (a, offsetA) = Find(from); var (b, offsetB) = Find(to);
            if (a == b) return Math.Abs(offsetB - offsetA - difference) <= Epsilon;
            var delta = offsetA + difference - offsetB;
            if (sizes[a] >= sizes[b]) { parents[b] = a; offsets[b] = delta; sizes[a] += sizes[b]; }
            else { parents[a] = b; offsets[a] = -delta; sizes[b] += sizes[a]; }
            return true;
        }
    }
}
