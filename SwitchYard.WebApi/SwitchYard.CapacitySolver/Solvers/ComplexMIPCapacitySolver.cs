using System.Diagnostics;
using System.Globalization;
using Google.OrTools.LinearSolver;
using Serilog;
using SwitchYard.Capacity;

namespace SwitchYard.CapacitySolver
{
    /// <summary>
    /// 技术站复杂作业过程的能力计算 MIP 模型
    /// </summary>
    public class ComplexMIPCapacitySolver : ICapacitySolver
    {
        public const string ModelId = "station-capacity-complex-v1";
        /// <summary>当前复杂作业模型独立使用的 OR-Tools 后端。</summary>
        public string SolverBackend { get; }

        public ComplexMIPCapacitySolver() : this(CapacitySolverBackend.Default) { }

        public ComplexMIPCapacitySolver(string solverBackend)
        {
            SolverBackend = CapacitySolverBackend.Normalize(solverBackend);
        }

        public CapacityModelDescriptor Descriptor { get; } = new()
        {
            Id = ModelId,
            Name = "技术站复杂作业过程车站通过能力MIP求解器",
            Version = "0.1.0",
            Description = "支持接发车作业、机车出入段作业和调车作业的车站能力计算模型。"
        };

        public async Task<StationCapacitySolveResult> SolveAsync(CapacityProblem problem, CapacitySolverExecutionContext executionContext, Func<int, string, Task> reportProgress, CancellationToken cancellationToken)
        {
            ArgumentNullException.ThrowIfNull(problem);
            ArgumentNullException.ThrowIfNull(executionContext);
            ArgumentNullException.ThrowIfNull(reportProgress);
            cancellationToken.ThrowIfCancellationRequested();

            var result = await Task.Run(() =>
            {
                try { return Solve(problem, executionContext, reportProgress, cancellationToken); }
                finally { CapacitySolverMemory.ReleaseUnusedMemory(); }
            }, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            await reportProgress(100, result.HasSolution ? "求解结果已生成" : "未获得有效解");
            return result;
        }

        /// <summary>
        /// 按列车的实际事件和活动创建决策变量，避免复用同一作业过程时共享变量。
        /// </summary>
        private DecisionVariables BuildVariables(CapacityProblem problem, Solver solver)
        {
            ArgumentNullException.ThrowIfNull(problem);
            ArgumentNullException.ThrowIfNull(solver);

            var horizon = GetTimeHorizon(problem);
            var variables = new DecisionVariables();
            var activitiesByCell = new Dictionary<CapacityCell, List<(CapacityMovement Activity, int Index)>>();
            var activityIndex = 0;

            foreach (var train in problem.Trains)
            {
                if (train.Process is { } process)
                {
                    var eventBounds = GetEventTimeBounds(process, problem.Settings, horizon);
                    for (var anchorIndex = 0; anchorIndex < process.Anchors.Count; anchorIndex++)
                    {
                        var anchor = process.Anchors[anchorIndex];
                        for (var routeIndex = 0; routeIndex < anchor.Routes.Count; routeIndex++)
                        {
                            variables.AnchorRouteSelections.Add((anchor, anchor.Routes[routeIndex]),
                                solver.MakeBoolVar($"anchor_route_{train.Index}_{anchorIndex}_{routeIndex}"));
                        }
                    }

                    for (var eventIndex = 0; eventIndex < process.Events.Count; eventIndex++)
                    {
                        var processEvent = process.Events[eventIndex];
                        // 直接使用页面设置的提前/延后范围；后续 big-M 同样基于收紧后的边界。
                        var (lower, upper) = eventBounds[processEvent];
                        variables.EventTimes.Add(processEvent,
                            MakeTimeVariable(solver, lower, upper, $"t_{train.Index}_{eventIndex}"));

                        // 只有具有锚的过程需要地点选择辅助变量，保持原有建模范围。
                        if (process.Anchors.Count > 0)
                        {
                            var locations = processEvent.Locations.Distinct().ToList();
                            for (var locationIndex = 0; locationIndex < locations.Count; locationIndex++)
                            {
                                variables.EventLocationSelections.Add((processEvent, locations[locationIndex]),
                                    solver.MakeBoolVar($"event_location_{train.Index}_{eventIndex}_{locationIndex}"));
                            }
                        }
                    }
                }

                foreach (var activity in train.Movements)
                {
                    var windowsByCell = activity.RouteOptions.SelectMany(option => option.Occupations).ToLookup(window => window.Cell);
                    for (var routeIndex = 0; routeIndex < activity.CandidateRoutes.Count; routeIndex++)
                    {
                        var route = activity.CandidateRoutes[routeIndex];
                        variables.RouteSelections.Add((activity, route),
                            solver.MakeBoolVar($"x_{activityIndex}_{routeIndex}"));
                    }

                    for (var cellIndex = 0; cellIndex < activity.CandidateCells.Count; cellIndex++)
                    {
                        var cell = activity.CandidateCells[cellIndex];
                        var shifts = windowsByCell[cell].SelectMany(window => new[]
                            { window.StartOccupationShiftSeconds, window.EndOccupationShiftSeconds }).ToList();
                        if (shifts.Count == 0 || shifts.Any(shift => !double.IsFinite(shift)))
                            throw new InvalidOperationException($"列车 {train.Id} 的活动 {activity.Id}、轨道电路 {cell.Id} 缺少有效的占用偏移。");
                        var occupationLower = Math.Min(0, shifts.Min());
                        var occupationUpper = horizon + Math.Max(0, shifts.Max());
                        if (!double.IsFinite(occupationUpper))
                            throw new InvalidOperationException($"列车 {train.Id} 的活动 {activity.Id}、轨道电路 {cell.Id} 的占用时间范围过大。");

                        // 保留负的预占用时刻，并覆盖所有候选进路在整个求解时域内可能产生的占用。
                        variables.OccupationStarts.Add((activity, cell),
                            solver.MakeNumVar(occupationLower, occupationUpper,
                                $"preoccu_{activityIndex}_{cellIndex}"));
                        variables.OccupationEnds.Add((activity, cell),
                            solver.MakeNumVar(occupationLower, occupationUpper,
                                $"rel_{activityIndex}_{cellIndex}"));

                        if (!activitiesByCell.TryGetValue(cell, out var activities))
                        {
                            activities = [];
                            activitiesByCell.Add(cell, activities);
                        }
                        activities.Add((activity, activityIndex));
                    }

                    activityIndex++;
                }
            }

            var sharedCellIndex = 0;
            foreach (var (cell, activities) in activitiesByCell)
            {
                // 每个共用电路的活动对只创建一个方向变量，包含同一列车内的不同活动。
                for (var firstIndex = 0; firstIndex < activities.Count; firstIndex++)
                {
                    var first = activities[firstIndex];
                    for (var secondIndex = firstIndex + 1; secondIndex < activities.Count; secondIndex++)
                    {
                        var second = activities[secondIndex];
                        variables.ActivityOrders.Add((first.Activity, second.Activity, cell),
                            solver.MakeBoolVar($"y_{first.Index}_{second.Index}_{sharedCellIndex}"));
                    }
                }
                sharedCellIndex++;
            }

            return variables;
        }

        /// <summary>每个事件的原始时刻、关联作业起止时刻及固定时刻共同限定变量范围。</summary>
        private static Dictionary<CapacityTrainEvent, (double Lower, double Upper)> GetEventTimeBounds(
            CapacityTrainProcess process, StationCapacitySolveSettings settings, double horizon)
        {
            if (settings.LeftShiftToleranceSeconds < 0 || settings.RightShiftToleranceSeconds < 0)
                throw new InvalidOperationException("时间移位容差不能为负数。");
            // 上轮结果可早于过程基准；窗口只由事件/作业参考时刻、固定时刻和非负时域决定。
            var bounds = process.Events.ToDictionary(processEvent => processEvent,
                _ => (Lower: 0d, Upper: horizon));
            foreach (var processEvent in process.Events)
            {
                if (processEvent.OriginalTimeSeconds is double original)
                    LimitOriginalTime(processEvent, original);
                if (processEvent.FixedTimeSeconds is double fixedTime)
                {
                    var current = bounds[processEvent];
                    bounds[processEvent] = (Math.Max(current.Lower, fixedTime), Math.Min(current.Upper, fixedTime));
                }
            }
            // 兼容旧输入没有事件原始时刻的情况；共享事件须同时满足所有关联作业的时间窗。
            foreach (var activity in process.Train.Movements)
            {
                if (activity.StartEvent is { } start) LimitOriginalTime(start, activity.Input.OriginalStartSeconds);
                if (activity.EndEvent is { } end) LimitOriginalTime(end, activity.Input.OriginalEndSeconds);
            }
            return bounds;

            void LimitOriginalTime(CapacityTrainEvent processEvent, double original)
            {
                if (!double.IsFinite(original) || original < 0)
                    throw new InvalidOperationException($"列车 {process.Train.Id} 的事件 {processEvent.Id} 参考时刻无效。");
                var current = bounds[processEvent];
                bounds[processEvent] = (Math.Max(current.Lower, original - settings.LeftShiftToleranceSeconds),
                    Math.Min(current.Upper, original + settings.RightShiftToleranceSeconds));
            }
        }

        /// <summary>空时间窗表示不可行；避免向后端提交下界大于上界的无效变量。</summary>
        private static Variable MakeTimeVariable(Solver solver, double lower, double upper, string name)
        {
            // 所有事件的发生时刻必须非负；仅电路预占用可使用负偏移。
            lower = Math.Max(0, lower);
            if (lower > upper)
                solver.MakeConstraint(1, 1, $"empty_window_{name}"); // 常数 0 = 1。
            return solver.MakeNumVar(lower, Math.Max(lower, upper), name);
        }

        /// <summary>采用输入时域，并按过程基准、已知事件时刻和允许延后时间扩展，以支持跨日求解。</summary>
        private static double GetTimeHorizon(CapacityProblem problem)
        {
            if (!double.IsFinite(problem.Input.HorizonSeconds) || problem.Input.HorizonSeconds <= 0)
                throw new InvalidOperationException("求解时域必须是正的有限秒数。");

            if (problem.Settings.LeftShiftToleranceSeconds < 0 || problem.Settings.RightShiftToleranceSeconds < 0)
                throw new InvalidOperationException("时间移位容差不能为负数。");
            var referenceEnd = 0d;
            foreach (var train in problem.Trains)
            {
                if (train.Process is not { } process) continue;
                if (!double.IsFinite(process.OriginSeconds) || process.OriginSeconds < 0)
                    throw new InvalidOperationException($"列车 {train.Id} 的过程基准时刻无效。");
                referenceEnd = Math.Max(referenceEnd, process.OriginSeconds);
                foreach (var activity in train.Movements)
                {
                    foreach (var time in new[] { activity.Input.OriginalStartSeconds, activity.Input.OriginalEndSeconds })
                    {
                        if (!double.IsFinite(time) || time < 0)
                            throw new InvalidOperationException($"列车 {train.Id} 的活动 {activity.Id} 原始时刻无效。");
                        referenceEnd = Math.Max(referenceEnd, time);
                    }
                }

                foreach (var processEvent in process.Events)
                {
                    foreach (var time in new[] { processEvent.OriginalTimeSeconds, processEvent.FixedTimeSeconds })
                    {
                        if (time is not double value) continue;
                        if (!double.IsFinite(value) || value < 0)
                            throw new InvalidOperationException($"列车 {train.Id} 的事件 {processEvent.Id} 参考时刻无效。");
                        referenceEnd = Math.Max(referenceEnd, value);
                    }
                }
            }

            var horizon = Math.Max(problem.Input.HorizonSeconds, referenceEnd + Math.Max(0, problem.Settings.RightShiftToleranceSeconds));
            if (!double.IsFinite(horizon)) throw new InvalidOperationException("求解时域超出支持范围。");
            return horizon;
        }

        /// <summary>单次建模的决策变量索引，供目标函数、约束和结果解析使用，不在求解任务之间共享。</summary>
        private sealed class DecisionVariables
        {
            /// <summary>事件发生时刻 t_event，为连续变量，单位为秒。</summary>
            public Dictionary<CapacityTrainEvent, Variable> EventTimes { get; } = [];

            /// <summary>活动进路选择 x_activity_route，为二元变量，1 表示选择该进路。</summary>
            public Dictionary<(CapacityMovement Activity, CapacityRoute Route), Variable> RouteSelections { get; } = [];

            /// <summary>锚的停留进路选择辅助变量，为二元变量，1 表示该锚采用此停留进路。</summary>
            public Dictionary<(CapacityTrainAnchor Anchor, CapacityRoute Route), Variable> AnchorRouteSelections { get; } = [];

            /// <summary>具有锚的过程中的事件地点选择辅助变量，为二元变量，1 表示事件采用此地点。</summary>
            public Dictionary<(CapacityTrainEvent Event, CapacityLocation Location), Variable> EventLocationSelections { get; } = [];

            /// <summary>活动在轨道电路上的预占用开始时刻 preoccu_activity_cell，为连续变量，单位为秒。</summary>
            public Dictionary<(CapacityMovement Activity, CapacityCell Cell), Variable> OccupationStarts { get; } = [];

            /// <summary>活动在轨道电路上的释放时刻 rel_activity_cell，为连续变量，单位为秒。</summary>
            public Dictionary<(CapacityMovement Activity, CapacityCell Cell), Variable> OccupationEnds { get; } = [];

            /// <summary>共用电路的活动先后顺序 y_a1_a2_cell，为二元变量；双方均占用时，1 表示前者先行，0 表示后者先行。</summary>
            public Dictionary<(CapacityMovement FirstActivity, CapacityMovement SecondActivity, CapacityCell Cell), Variable> ActivityOrders { get; } = [];
        }

        /// <summary>
        /// 最小化所有事件发生时刻之和，使事件整体尽可能早地发生。
        /// </summary>
        private void BuildObj(Solver solver, DecisionVariables variables)
        {
            var objective = solver.Objective();
            objective.Clear();
            foreach (var eventTime in variables.EventTimes.Values)
            {
                objective.SetCoefficient(eventTime, 1);
            }
            objective.SetMinimization();
        }

        /// <summary>
        /// 创建约束条件
        /// </summary>
        private void BuildConstraint(CapacityProblem problem, Solver solver, DecisionVariables variables)
        {
            BuildEventActivityConservationConstraint(problem, solver, variables);
            BuildEventTimeIntervalConstraint(problem, solver, variables);
            BuildActivityRouteSelectionConstraint(problem, solver, variables);
            BuildAnchorConsistencyConstraint(problem, solver, variables);
            BuildCellConflictConstraint(problem, solver, variables);
        }

        /// <summary>
        /// 限定每个活动的结束事件与开始事件之差不小于最短持续时间，且不大于最长持续时间。
        /// </summary>
        /// <param name="problem">包含实际列车活动及其起止事件的领域问题。</param>
        /// <param name="solver">当前建模使用的求解器。</param>
        /// <param name="variables">已创建的事件时刻决策变量。</param>
        private void BuildEventActivityConservationConstraint(CapacityProblem problem, Solver solver, DecisionVariables variables)
        {
            foreach (var train in problem.Trains)
            {
                foreach (var activity in train.Movements)
                {
                    if (activity.StartEvent is not { } startEvent ||
                        activity.EndEvent is not { } endEvent ||
                        !variables.EventTimes.TryGetValue(startEvent, out var startTime) ||
                        !variables.EventTimes.TryGetValue(endEvent, out var endTime))
                    {
                        throw new InvalidOperationException($"列车 {train.Id} 的活动 {activity.Id} 缺少可用于建模的起止事件时刻。");
                    }

                    // 实际作业的持续时间已转换为秒，与事件时刻变量保持相同单位。
                    var minDuration = activity.Input.MinDurationSeconds;
                    var maxDuration = activity.Input.MaxDurationSeconds;
                    if (!double.IsFinite(minDuration) || !double.IsFinite(maxDuration) ||
                        minDuration < 0 || maxDuration < minDuration)
                    {
                        throw new InvalidOperationException($"列车 {train.Id} 的活动 {activity.Id} 持续时间范围无效。");
                    }

                    var duration = endTime - startTime;
                    solver.Add(duration >= minDuration);
                    solver.Add(duration <= maxDuration);
                }
            }
        }

        /// <summary>
        /// 按作业编排明确指定的事件次序创建时间间隔约束：严格间隔取等号，其余间隔取大于等于号。
        /// </summary>
        /// <param name="problem">包含各列车实际事件及编排次序的领域问题。</param>
        /// <param name="solver">当前建模使用的求解器。</param>
        /// <param name="variables">已创建的事件时刻决策变量。</param>
        private void BuildEventTimeIntervalConstraint(CapacityProblem problem, Solver solver, DecisionVariables variables)
        {
            foreach (var train in problem.Trains)
            {
                if (train.Process is not { } process) continue;

                foreach (var precedence in process.Precedences)
                {
                    if (!variables.EventTimes.TryGetValue(precedence.LeadingEvent, out var leadingTime) ||
                        !variables.EventTimes.TryGetValue(precedence.FollowingEvent, out var followingTime))
                    {
                        throw new InvalidOperationException($"列车 {train.Id} 的事件次序 {precedence.LeadingEvent.Id} → {precedence.FollowingEvent.Id} 缺少可用于建模的事件时刻。");
                    }

                    // 编排中的分钟间隔已在领域组装时转换为秒，此处直接使用实际事件次序。
                    var interval = precedence.IntervalSeconds;
                    if (!double.IsFinite(interval) || interval < 0)
                    {
                        throw new InvalidOperationException($"列车 {train.Id} 的事件次序 {precedence.LeadingEvent.Id} → {precedence.FollowingEvent.Id} 时间间隔无效。");
                    }

                    var elapsed = followingTime - leadingTime;
                    if (precedence.IsExact)
                    {
                        solver.Add(elapsed == interval);
                    }
                    else
                    {
                        solver.Add(elapsed >= interval);
                    }
                }
            }
        }

        /// <summary>
        /// 限定每个活动必须且只能从其候选进路中选择一条进路。
        /// </summary>
        /// <param name="problem">包含实际列车活动及其候选进路的领域问题。</param>
        /// <param name="solver">当前建模使用的求解器。</param>
        /// <param name="variables">已创建的活动进路选择决策变量。</param>
        private void BuildActivityRouteSelectionConstraint(CapacityProblem problem, Solver solver, DecisionVariables variables)
        {
            foreach (var train in problem.Trains)
            {
                foreach (var activity in train.Movements)
                {
                    if (activity.CandidateRoutes.Count == 0)
                    {
                        throw new InvalidOperationException($"列车 {train.Id} 的活动 {activity.Id} 没有候选进路。");
                    }

                    LinearExpr routeSum = new LinearExpr();
                    foreach (var route in activity.CandidateRoutes)
                    {
                        if (!variables.RouteSelections.TryGetValue((activity, route), out var selected))
                        {
                            throw new InvalidOperationException($"列车 {train.Id} 的活动 {activity.Id} 缺少候选进路 {route.Id} 的选择变量。");
                        }
                        routeSum += selected;
                    }

                    solver.Add(routeSum == 1);
                }
            }
        }

        /// <summary>
        /// 使同一锚关联的活动进路端点采用同一条停留进路，并与锚所属停留活动的选路结果一致。
        /// </summary>
        /// <param name="problem">包含列车锚、活动及进路端点允许地点的领域问题。</param>
        /// <param name="solver">当前建模使用的求解器。</param>
        /// <param name="variables">本次模型的活动进路、锚停留进路及事件地点选择变量。</param>
        private void BuildAnchorConsistencyConstraint(CapacityProblem problem, Solver solver, DecisionVariables variables)
        {
            foreach (var train in problem.Trains)
            {
                if (train.Process is not { } process || process.Anchors.Count == 0) continue;

                var routeBindings = (process.Template?.RouteAnchors ?? [])
                    .Where(binding => binding.Route is not null).ToDictionary(binding => binding.Route!);

                foreach (var anchor in process.Anchors)
                {
                    LinearExpr routeSum = new LinearExpr();
                    foreach (var route in anchor.Routes)
                    {
                        var selected = variables.AnchorRouteSelections[(anchor, route)];
                        routeSum += selected;

                        // 有所属停留活动时，锚的停留进路就是该活动实际选择的进路。
                        if (anchor.Movement is { } dwellingActivity)
                        {
                            if (variables.RouteSelections.TryGetValue((dwellingActivity, route), out var activitySelected))
                                solver.Add(selected == activitySelected);
                            else
                                solver.Add(selected == 0);
                        }
                    }
                    solver.Add(routeSum == 1);
                }

                foreach (var processEvent in process.Events)
                {
                    var locations = processEvent.Locations.Distinct().ToList();
                    var fixedAnchor = processEvent.Template?.SelectedAnchor;
                    var allowedAnchors = (processEvent.Template?.Anchors ?? []).Select(anchor => anchor.Id).ToHashSet(StringComparer.Ordinal);
                    LinearExpr locationSum = new LinearExpr();
                    foreach (var location in locations)
                    {
                        var selected = variables.EventLocationSelections[(processEvent, location)];
                        locationSum += selected;

                        if ((fixedAnchor is not null && location.Anchor?.Id != fixedAnchor.Id) ||
                            (fixedAnchor is null && allowedAnchors.Count > 0 &&
                                (location.Anchor is null || !allowedAnchors.Contains(location.Anchor.Id))))
                        {
                            solver.Add(selected == 0);
                        }

                        if (location.Anchor is { } anchor)
                        {
                            if (location.DwellingRoute is { } route && variables.AnchorRouteSelections.TryGetValue((anchor, route), out var anchorSelected))
                                solver.Add(selected <= anchorSelected);
                            else
                                solver.Add(selected == 0);
                        }
                    }

                    // 允许无地点信息的旧输入；明确要求锚却没有允许地点时，模型应不可行。
                    if (locations.Count > 0 || fixedAnchor is not null || allowedAnchors.Count > 0)
                        solver.Add(locationSum == 1);
                }

                foreach (var activity in train.Movements)
                {
                    BindEndpoint(activity, activity.StartEvent!, atStart: true);
                    BindEndpoint(activity, activity.EndEvent!, atStart: false);
                }

                void BindEndpoint(CapacityMovement activity, CapacityTrainEvent processEvent, bool atStart)
                {
                    foreach (var option in activity.RouteOptions)
                    {
                        var selected = variables.RouteSelections[(activity, option.Route)];
                        var binding = routeBindings.GetValueOrDefault(option.Route);
                        var boundAnchor = atStart ? binding?.StartAnchor : binding?.EndAnchor;
                        if (processEvent.Locations.Count == 0 && boundAnchor is null) continue;

                        var permitted = atStart ? option.StartLocations : option.EndLocations;
                        LinearExpr permittedSum = new LinearExpr();
                        foreach (var location in permitted.Distinct())
                        {
                            if (boundAnchor is not null && location.Anchor?.Id != boundAnchor.Id) continue;
                            permittedSum += variables.EventLocationSelections[(processEvent, location)];
                        }
                        // 只约束实际选中的活动进路；没有兼容端点地点的候选进路不能被选择。
                        solver.Add(selected <= permittedSum);
                    }
                }
            }
        }

        /// <summary>
        /// 按选中进路的偏移绑定轨道电路占用时刻，并以先后顺序变量和 big-M 约束消除共用电路的占用冲突。
        /// </summary>
        /// <param name="problem">包含活动、候选进路及已解析占用偏移的领域问题。</param>
        /// <param name="solver">当前建模使用的求解器。</param>
        /// <param name="variables">本次模型的事件时刻、进路选择、占用时刻及先后顺序变量。</param>
        private void BuildCellConflictConstraint(CapacityProblem problem, Solver solver, DecisionVariables variables)
        {
            var cellUsages = new Dictionary<(CapacityMovement Activity, CapacityCell Cell), LinearExpr>();
            foreach (var train in problem.Trains)
            {
                foreach (var activity in train.Movements)
                {
                    var startTime = variables.EventTimes[activity.StartEvent!];
                    var endTime = variables.EventTimes[activity.EndEvent!];
                    foreach (var cell in activity.CandidateCells)
                        cellUsages.Add((activity, cell), new LinearExpr());

                    foreach (var option in activity.RouteOptions)
                    {
                        var selected = variables.RouteSelections[(activity, option.Route)];
                        foreach (var window in option.Occupations.DistinctBy(window => window.Cell))
                        {
                            var key = (activity, window.Cell);
                            cellUsages[key] += selected;
                            BindTime(variables.OccupationStarts[key], startTime, window.StartOccupationShiftSeconds, selected);
                            BindTime(variables.OccupationEnds[key], endTime, window.EndOccupationShiftSeconds, selected);
                        }
                    }

                    foreach (var cell in activity.CandidateCells)
                    {
                        var key = (activity, cell);
                        var start = variables.OccupationStarts[key];
                        var end = variables.OccupationEnds[key];
                        // 实际使用该电路时，释放时刻不能早于预占用时刻。
                        solver.Add(end >= start - BigM(start.Ub() - end.Lb()) * (1 - cellUsages[key]));
                    }
                }
            }

            foreach (var (key, order) in variables.ActivityOrders)
            {
                var firstStart = variables.OccupationStarts[(key.FirstActivity, key.Cell)];
                var firstEnd = variables.OccupationEnds[(key.FirstActivity, key.Cell)];
                var secondStart = variables.OccupationStarts[(key.SecondActivity, key.Cell)];
                var secondEnd = variables.OccupationEnds[(key.SecondActivity, key.Cell)];
                var firstUsesCell = cellUsages[(key.FirstActivity, key.Cell)];
                var secondUsesCell = cellUsages[(key.SecondActivity, key.Cell)];
                var unusedRelaxation = 2 - firstUsesCell - secondUsesCell;

                // 双方都使用该电路时：y=1 为前者先行，y=0 为后者先行。
                // 任一方所选进路不使用该电路时，两条先后约束均完全放松。
                solver.Add(secondStart >= firstEnd - BigM(firstEnd.Ub() - secondStart.Lb()) * (1 - order + unusedRelaxation));
                solver.Add(firstStart >= secondEnd - BigM(secondEnd.Ub() - firstStart.Lb()) * (order + unusedRelaxation));
            }

            void BindTime(Variable occupationTime, Variable eventTime, double shift, Variable selected)
            {
                // x=1 时为等式；x=0 时分别按上下界推导 M，覆盖全部允许的时刻组合。
                var lowerM = BigM(eventTime.Ub() + shift - occupationTime.Lb());
                var upperM = BigM(occupationTime.Ub() - eventTime.Lb() - shift);
                solver.Add(occupationTime >= eventTime + shift - lowerM * (1 - selected));
                solver.Add(occupationTime <= eventTime + shift + upperM * (1 - selected));
            }

            static double BigM(double difference)
            {
                if (!double.IsFinite(difference)) throw new InvalidOperationException("无法从时刻变量边界计算有限的 big-M。");
                return Math.Max(0, difference);
            }
        }

        /// <summary>
        /// 构建并求解当前任务的模型，在释放求解器前解析结果。
        /// </summary>
        /// <param name="problem">本次求解的领域问题。</param>
        /// <param name="resources">求解允许使用的线程及内存配额。</param>
        /// <param name="reportProgress">求解和结果解析阶段的进度回调。</param>
        /// <param name="cancellationToken">用于中断建模或求解的取消令牌。</param>
        /// <returns>包含求解状态及可行解的强类型结果。</returns>
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        private StationCapacitySolveResult Solve(CapacityProblem problem,
            CapacitySolverExecutionContext executionContext,
            Func<int, string, Task> reportProgress,
            CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            using var solver = Solver.CreateSolver(SolverBackend == "CP-SAT" ? "SAT" : SolverBackend)
                ?? throw new InvalidOperationException($"当前 OR-Tools 运行环境不支持 {SolverBackend} 求解器。");
            using var parameters = CapacitySolverGapTolerance.Configure(solver, SolverBackend, executionContext.GapTolerance);
            var resources = executionContext.Resources;
            var settings = problem.Settings;
            solver.SetTimeLimit(Math.Clamp(settings.TimeLimitSeconds, 1, 86_400) * 1000L);
            solver.SetNumThreads(Math.Min(Math.Clamp(settings.ThreadCount, 1, 128), Math.Clamp(resources.CpuCoreCount, 1, 128)));
            if (SolverBackend == "SCIP" && resources.MemoryLimitBytes > 0)
            {
                var memoryLimitMb = Math.Max(1, resources.MemoryLimitBytes / (1024L * 1024L));
                if (!solver.SetSolverSpecificParametersAsString($"limits/memory = {memoryLimitMb}"))
                {
                    Log.Warning("SCIP 未接受每任务内存上限参数：{MemoryLimitMb} MB", memoryLimitMb);
                }
            }

            var variables = BuildVariables(problem, solver);
            BuildObj(solver, variables);
            BuildConstraint(problem, solver, variables);
            reportProgress(55, "模型创建完成，开始调用 OR-Tools 求解").GetAwaiter().GetResult();
            cancellationToken.ThrowIfCancellationRequested();

            using var cancellationRegistration = cancellationToken.Register(() => solver.InterruptSolve());
            Log.Information("OR-Tools 求解开始：后端 {SolverBackend}，GapTolerance {GapTolerance:P2}", SolverBackend, executionContext.GapTolerance);
            executionContext.Log?.Invoke($"GapTolerance = {executionContext.GapTolerance.ToString("R", CultureInfo.InvariantCulture)}");
            var stopwatch = Stopwatch.StartNew();
            var status = solver.Solve(parameters);
            stopwatch.Stop();
            cancellationToken.ThrowIfCancellationRequested();
            reportProgress(96, "求解已结束，正在准备结果").GetAwaiter().GetResult();

            var result = ParseSolution(problem, solver, variables, status, stopwatch.Elapsed.TotalSeconds);
            cancellationToken.ThrowIfCancellationRequested();
            return result;
        }

        /// <summary>将求解状态、事件时刻、所选进路及轨道电路占用转换为统一的能力计算结果。</summary>
        /// <param name="problem">包含列车、活动、事件和候选进路的领域问题。</param>
        /// <param name="solver">尚未释放且已完成本次求解的求解器。</param>
        /// <param name="variables">本次模型的决策变量索引。</param>
        /// <param name="status">本次求解返回的状态。</param>
        /// <param name="solveTimeSeconds">原生求解耗时，单位为秒。</param>
        /// <returns>无可行解时只包含状态摘要，有可行解时还包含列车、活动及占用明细。</returns>
        private StationCapacitySolveResult ParseSolution(
            CapacityProblem problem,
            Solver solver,
            DecisionVariables variables,
            Solver.ResultStatus status,
            double solveTimeSeconds)
        {
            var result = new StationCapacitySolveResult
            {
                ModelId = Descriptor.Id,
                Solver = solver.SolverVersion(),
                Status = MapStatus(status),
                HasSolution = status is Solver.ResultStatus.OPTIMAL or Solver.ResultStatus.FEASIBLE,
                SolveTimeSeconds = solveTimeSeconds,
                TrainCount = problem.Trains.Count,
                CompletedAt = DateTimeOffset.UtcNow
            };

            // 无可行解时不能读取目标值和决策变量的解值，仍保留真实状态和耗时。
            if (!result.HasSolution) return result;

            result.ObjectiveValue = FiniteOrZero(solver.Objective().Value());
            result.BestBound = FiniteOrZero(solver.Objective().BestBound());
            result.MipGap = Math.Abs(result.ObjectiveValue) < 1e-9
                ? 0
                : Math.Max(0, (result.ObjectiveValue - result.BestBound) / Math.Abs(result.ObjectiveValue));

            var lastOccupationEnd = 0d;
            foreach (var train in problem.Trains.OrderBy(item => item.Index))
            {
                var trainResult = new StationCapacityTrainResult
                {
                    Id = train.Id,
                    TrainType = train.Input.TrainType,
                    CalculationParameterSetId = train.Input.CalculationParameterSetId
                };
                if (train.Process is { } process)
                {
                    foreach (var processEvent in process.Events)
                    {
                        trainResult.EventTimes.Add(processEvent.Id, ReadTime(variables.EventTimes[processEvent]));
                    }
                }

                foreach (var activity in train.Movements.OrderBy(item => item.Input.Sequence))
                {
                    var selectedRoutes = activity.CandidateRoutes
                        .Where(route => variables.RouteSelections[(activity, route)].SolutionValue() > 0.5)
                        .ToList();
                    if (selectedRoutes.Count != 1)
                    {
                        throw new InvalidOperationException($"列车 {train.Id} 的活动 {activity.Id} 未获得唯一的进路选择结果。");
                    }

                    var selectedRoute = selectedRoutes[0];
                    var start = trainResult.EventTimes[activity.StartEvent!.Id];
                    var end = trainResult.EventTimes[activity.EndEvent!.Id];
                    var movementResult = new StationCapacityMovementResult
                    {
                        Id = activity.Id,
                        Name = activity.Input.Name,
                        RouteId = selectedRoute.Id,
                        StartSeconds = start,
                        EndSeconds = end,
                        StartTime = FormatTime(start),
                        EndTime = FormatTime(end)
                    };

                    // 仅输出所选进路的电路，保留预占用的负时刻；占用值依赖相应约束的建立。
                    foreach (var cell in selectedRoute.Cells.Distinct())
                    {
                        var occupationStart = ReadTime(variables.OccupationStarts[(activity, cell)]);
                        var occupationEnd = ReadTime(variables.OccupationEnds[(activity, cell)]);
                        movementResult.CellOccupations.Add(new StationCapacityCellOccupationResult
                        {
                            CellId = cell.Id,
                            StartSeconds = occupationStart,
                            EndSeconds = occupationEnd,
                            StartTime = FormatTime(occupationStart),
                            EndTime = FormatTime(occupationEnd)
                        });
                        lastOccupationEnd = Math.Max(lastOccupationEnd, occupationEnd);
                    }

                    trainResult.Movements.Add(movementResult);
                }
                result.Trains.Add(trainResult);
            }

            // 沿用现有能力结果口径：以最后释放时刻作为占用时域，按每日 18 小时折算能力。
            result.TotalOccupationTimeSeconds = lastOccupationEnd;
            result.CapacityValue = lastOccupationEnd <= 0 ? 0 : problem.Trains.Count * 64_800d / lastOccupationEnd;
            return result;
        }

        /// <summary>读取有限的时刻解值，并清理小数点后七位以外的数值误差。</summary>
        private static double ReadTime(Variable variable)
        {
            var value = variable.SolutionValue();
            if (!double.IsFinite(value))
            {
                throw new InvalidOperationException($"决策变量 {variable.Name()} 返回了无效的时刻。");
            }
            // 清理后端边界容差，避免零时刻事件输出微小负数。
            return Math.Round(Math.Clamp(value, variable.Lb(), variable.Ub()), 7);
        }

        /// <summary>格式化秒数，保留小数秒、负号及跨日的天数前缀。</summary>
        private static string FormatTime(double seconds)
        {
            var sign = seconds < 0 ? "-" : string.Empty;
            var time = TimeSpan.FromSeconds(Math.Round(Math.Abs(seconds), 7));
            var clock = $"{time.Hours:00}:{time.Minutes:00}:{time.Seconds:00}";
            var fraction = (time.Ticks % TimeSpan.TicksPerSecond).ToString("D7", CultureInfo.InvariantCulture).TrimEnd('0');
            if (fraction.Length > 0) clock += "." + fraction;
            return time.Days > 0 ? $"{sign}D+{time.Days} {clock}" : sign + clock;
        }

        /// <summary>将 OR-Tools 求解状态转换为统一结果协议中的状态名称。</summary>
        private static string MapStatus(Solver.ResultStatus status) => status switch
        {
            Solver.ResultStatus.OPTIMAL => "optimal",
            Solver.ResultStatus.FEASIBLE => "feasible",
            Solver.ResultStatus.INFEASIBLE => "infeasible",
            Solver.ResultStatus.UNBOUNDED => "unbounded",
            Solver.ResultStatus.ABNORMAL => "abnormal",
            Solver.ResultStatus.MODEL_INVALID => "model-invalid",
            _ => "not-solved"
        };

        /// <summary>将无法由结果协议表示的非有限数值转换为零。</summary>
        private static double FiniteOrZero(double value) => double.IsFinite(value) ? value : 0;
    }
}
