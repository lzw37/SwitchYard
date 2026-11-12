# SwitchYard CapacitySolver

此 .NET 10 类库集中管理能力求解器、求解器注册和 OR-Tools 集成。它接收 [共享领域模型](../SwitchYard.Capacity/Domain) 组装完成的 `CapacityProblem` 对象，返回 `StationCapacitySolveResult` 对象。生产 [CapacityAgent](../SwitchYard.CapacityAgent/README.md) 在独立工作进程内调用此库；认证、Service 通信、JSON 转换、调度和资源监控由 Agent 负责。类库随 Agent 一起发布，无需单独部署。

This .NET 10 class library contains capacity solvers, solver registration, and OR-Tools integration. It accepts an assembled `CapacityProblem` and returns a `StationCapacitySolveResult`. The production [CapacityAgent](../SwitchYard.CapacityAgent/README.md) invokes it inside a separate worker using the [shared domain model](../SwitchYard.Capacity/Domain). The Agent owns authentication, Service communication, JSON conversion, scheduling, and resource monitoring. The library ships with the Agent and requires no separate deployment.

| 文件 / File | 职责 / Responsibility |
| --- | --- |
| `ICapacitySolver.cs` | `ICapacitySolver` 求解器接口及 `CapacitySolverExecutionContext` 执行上下文 / Solver contract and execution context |
| `CapacitySolverRegistry.cs` | 默认注册 MIP、快速、复杂 MIP 和逐列 MIP 求解器，提供查找及描述列表 / Default registration, lookup, and descriptions |
| `Solvers/MIPCapacitySolver.cs` | 混合整数规划能力求解器实现 / Mixed-integer programming capacity solver |
| `Solvers/FastCapacitySolver.cs` | 固定进路及资源顺序的事件活动网络、拓扑最长路径、事件地点与锚及相邻作业衔接校验、结果校验 / Fixed-route and fixed-order event network, topological longest paths, event-location, anchor and connection validation, and result validation |
| `Solvers/ComplexMIPCapacitySolver.cs` | 完整事件、活动和锚模型的 MIP 实现 / MIP implementation of the complete event, activity and anchor model |
| `Solvers/TrainByTrainMIPCapacitySolver.cs` | 逐列加车、裁剪候选项并消去已定顺序变量的独立 MIP 模型 / Independent MIP model with sequential train insertion and elimination of fixed discrete choices |

三个已实现的 MIP 模型均直接按页面“允许提前／允许延后”（秒）设置事件和作业起止时刻的变量边界：`[原始时刻 - LeftShiftToleranceSeconds, 原始时刻 + RightShiftToleranceSeconds]`，再与非负时域及固定时刻取交集。过程基准仅用于还原固定相对时刻，不作为事件下界；结果计划保存、再次构造输入和领域校验均允许事件早于此基准。再次求解以已保存的事件时刻作为新的窗口参考，同时保留原基准以免改变固定事件。事件与关联作业的时间窗同时生效；旧输入缺少事件原始时刻时，使用关联作业的原始起止时刻。没有任何参考时刻的独立事件使用非负时域。空交集返回不可行，负容差拒绝输入；两个容差均为零时，有原始时刻的事件不能移动。逐列求解每一轮都使用这些原始窗口，旧车的连续时刻只能在窗口内调整。Python MIP 实现遵循相同规则。

All three implemented MIP models set time-variable bounds from the early/late tolerances in seconds, intersected with the nonnegative horizon and fixed times. The process origin only anchors fixed relative times; it is not an event lower bound. Result persistence, input reconstruction and domain validation accept earlier events. Subsequent solves use saved event times as their window references while preserving the origin for fixed events. Event and associated movement windows both apply; legacy events without original times inherit their movement windows. Standalone events without any reference time use the nonnegative horizon. Empty windows are infeasible, and negative tolerances are rejected. Sequential insertion preserves the original windows in every round. The Python MIP implementation follows the same rules.

三个 C# MIP 模型在结果解析后先退出建模作用域，释放 OR-Tools 求解器、参数及取消注册，再统一回收临时托管对象、终结器对象和大对象堆，最后上报完成进度。取消及建模/求解异常也执行清理。回收只发生在整项任务结束时，不在逐列加车的每轮之间执行；不清空调用方传入的领域对象或返回结果。强制回收是进程级操作，并发任务可能出现短暂停顿。

After parsing, the three C# MIP models leave the modeling scope, dispose native solver resources and cancellation registrations, and reclaim temporary managed/finalizable objects and the large object heap before final progress reporting. Cancellation and exceptions also clean up. Collection occurs at job completion, not between train-insertion rounds, and preserves caller-owned input and result objects. Forced collection is process-wide and can briefly pause concurrent work.

`TrainByTrainMIPCapacitySolver` 的模型 ID 为 `station-capacity-train-by-train-v1`，已加入默认注册表和 Agent 注册表，可在 `solvers[模型ID]` 独立配置后端及间隙。模型在本文件内独立实现复杂作业模型的变量、目标函数、约束和结果解析，不调用 `ComplexMIPCapacitySolver`。

逐列模型按输入中第一个事件的原始时刻（缺省时取固定时刻，再从关联活动恢复参考时刻，最后使用过程基准时刻）升序加入列车，同刻保持输入顺序。每次成功后，仅保留各活动选中的进路、各锚选中的停留进路以及各事件选中的地点，同时移除未选进路的电路。下一轮不再创建这些旧车的选择变量，也不添加赋值约束；共用电路上已确定的顺序直接变成 `followingStart >= leadingEnd`，不再创建 `y`。新车的选择以及涉及新车的顺序继续自由求解，所有列车的连续时刻仍可调整。候选裁剪使用每轮独立视图，不修改调用方的领域对象。

进度按已处理列车数占输入总数的比例汇报，跳过的列车也计入已处理数。所有轮次共用 `TimeLimitSeconds` 时间预算；某轮 `infeasible` 时跳过当前列车，并在日志及结果 `Warnings` 中提示，后续仅带入成功加入的列车继续求解。返回结果、`TrainCount` 和能力值均按实际加入的列车计算，全部不可行时仍返回无解；超时或后端异常仍停止求解。多列车输入的可行结果报告 `feasible`；最后一轮的最优性仅针对已固定选择，不代表原始模型全局最优。此时 `BestBound` 使用保留列车的原始事件时刻下界之和，`MipGap` 按该保守下界计算；某轮 `infeasible` 也仅表示保留既有选择时不可行。

`TrainByTrainMIPCapacitySolver` is registered as `station-capacity-train-by-train-v1`. Each successful insertion prunes route, anchor and event-location candidates and substitutes established cell orders into direct separation inequalities. New train choices and orders remain free, and all continuous times can move. The input graph is unchanged. Progress is the number of processed trains divided by the input train count, including skipped trains. Rounds share one time budget; an infeasible insertion is skipped and reported in logs and result warnings, and subsequent rounds include only accepted trains. The result and capacity calculation use the accepted trains; if every insertion is infeasible, the result remains infeasible. Timeouts and backend errors still stop the solve. Multi-train success is reported as `feasible`, with a conservative bound from the original event-time lower bounds, because fixing prior choices does not prove global optimality or infeasibility for the original model.

Agent 使用 `options.CreateSolverRegistry()` 按各模型的本地参数创建注册表；工作进程接收本次任务所属模型的后端和间隙，再通过 `TryGet` 取得求解器并调用 `solver.SolveAsync(problem, ...)`。类库调用方也可直接创建 `new MIPCapacitySolver("CBC")`、`new ComplexMIPCapacitySolver("CP-SAT")` 或 `new TrainByTrainMIPCapacitySolver("SCIP")`。三个 MIP 模型均支持 SCIP、CBC、CP-SAT，缺省使用 SCIP。领域对象组装始终由 `SwitchYard.Capacity` 负责。

The Agent uses `options.CreateSolverRegistry()` to construct each model with its own local settings. Workers receive the backend and gap for the task's model, resolve it through `TryGet`, and call `solver.SolveAsync(problem, ...)`. Library callers can instantiate any of the three MIP models with SCIP, CBC, or CP-SAT, defaulting to SCIP. Domain assembly remains in `SwitchYard.Capacity`.

`CapacitySolverExecutionContext.GapTolerance` 指定本次求解的相对最优性间隙，默认 `0.01`（1%），范围为 0–1；Agent 从 `solvers[模型ID].gapTolerance` 取值，各模型独立配置。三个 MIP 模型通过 `CapacitySolverGapTolerance` 应用参数，CP-SAT 使用专用的 `relative_gap_limit`。逐列模型每轮分别应用此间隙。

`CapacitySolverExecutionContext.GapTolerance` sets the relative optimality gap for a solve, defaulting to `0.01` (1%) with a range of 0–1. The Agent reads `solvers[model ID].gapTolerance` independently for each model. All three MIP models apply it through `CapacitySolverGapTolerance`; CP-SAT uses its dedicated `relative_gap_limit` parameter. The sequential model applies this tolerance separately to each round.

## FastCapacitySolver

快速模型 ID 为 `station-capacity-fast-v1`，可通过默认注册表或 `new FastCapacitySolver()` 调用，无需创建 OR-Tools 求解器。它沿用共享领域模型的事件、活动、锚、地点和时间间隔。事件及关联作业的提前／延后窗口、固定时刻、严格事件间隔、持续时间与普通事件间隔下限继续作为硬约束；普通活动的持续时间上限仅在求解后检查并提示。

每项作业固定使用输入中的 `OriginalRouteId`。Service 从初始作业计划的实际 `Route` 写入此字段；旧作业行未保存实际进路时，使用该列车执行快照的 `SelectedRouteIDs` 补齐。过程模板展开候选进路时保留实际选择。旧输入缺少该字段时，仅在可行候选进路唯一的情况下自动推断；存在多个候选或原始进路不在候选集合中时明确拒绝输入。求解期间不改变进路，也不修改输入领域对象。

每个轨道电路按初始占用开始时刻排序，即 `OriginalStartSeconds + StartOccupationShiftSeconds`；同刻按输入列车及作业顺序稳定排序。占用时间复用 `CapacityRouteOption.Occupations`，与 `MIPCapacitySolver` 一致：占用开始为作业开始加起点偏移，占用结束为作业结束加终点偏移，保留参数集、车种及作业局部覆盖的解析规则。对已确定的前后关系添加 `后续作业开始 >= 前序作业结束 + 前序结束偏移 - 后续开始偏移`。资源互斥覆盖所有不同活动，包括同一列车的不同活动。按每个电路的固定顺序连接相邻活动，结合占用区间非负约束传递先后关系，避免展开所有作业对；使用不同资源的活动仍可并行。

`IsExact=true` 的严格事件间隔始终满足 `后续时刻 = 前序时刻 + 规定间隔`，旧式相邻作业连续衔接也保持零间隔等式。先用带时刻偏移的并查集合并这些事件，汇总每组事件的时间窗，再将最小间隔与资源顺序转换为组间下限边，通过拓扑排序和最长路径计算最早事件时刻。某一事件被推迟时，同组事件同步移动，严格间隔保持不变；等式互相矛盾或与时间窗、下限冲突时返回 `infeasible`。

普通 `>=` 事件间隔继续保留最小值。活动 `MaxDurationSeconds` 不参与求解，即使活动的最小与最大持续时间相同，也不会据此推断严格事件间隔；严格性由显式 `IsExact` 关系表达。实际活动时长超过原上限时，保留完整结果并加入 `Warnings`，同时写入执行日志和进度提示；调用方输入中的原始上限保持不变。合并严格间隔后，最小间隔与资源顺序仍构成有向环时返回 `not-solved` 并记录相关节点；这一状态表示快速 DAG 策略无法处理该固定顺序，不宣称原始问题不可行。达到时间上限也返回 `not-solved`，取消沿用标准取消令牌。

输出前按实际输出精度重新校验事件窗口、固定时刻、严格间隔等式、持续时间及普通事件间隔下限、资源占用顺序及同车、跨列车活动冲突；进路地点和锚一致性在建图前校验。硬约束通过后返回标准 `StationCapacitySolveResult`，包含事件时刻、原进路、作业及轨道电路占用、目标值、能力指标和原活动时长上限违约提示 `Warnings`，由现有 Agent 归档和 Service 结果计划保存流程持久化。普通活动上限违约不清空结果；严格间隔等硬约束失败仍不输出部分可行计划。

成功状态为 `feasible`，仅表示固定进路、固定资源顺序、严格间隔、时间下限和绝对时间窗组成的快速模型可行。`Warnings` 非空时，结果不满足其中指出的原始活动时长上限，不能视作原始完整模型的可行性证明，也无法证明原始 MIP 的全局最优性。最长路径得到最早可行时刻，`min-duration` 仍按对应口径报告目标值，不保证最小持续时间总和；`BestBound` 使用原始时间下界或最小持续时间之和，`MipGap` 按此保守下界计算，不代表调用过 MIP 后端。

The fast model is registered as `station-capacity-fast-v1` and runs without an OR-Tools backend. It fixes every movement to `OriginalRouteId`; legacy input can infer a route only when there is exactly one candidate. Cell orders follow original occupation starts with stable tie breaking. Occupation offsets, parameter sets, train types and movement overrides use the same domain windows as the MIP solver. Resource exclusion covers all distinct movements, including movements of the same train. Adjacent movements in each fixed cell order are linked directly; movements using different resources can still run in parallel.

Exact precedences (`IsExact=true`) and legacy zero-gap continuity remain hard equalities. A weighted union-find groups their events while preserving relative time offsets, then combines their time windows. Minimum intervals and resource order become lower-bound edges between groups, solved by topological sorting and longest paths. Delays move all events in an exact group together. Ordinary `>=` precedences retain their minima. Movement maximum durations are checked only after solving, including movements whose minimum and maximum happen to match; explicit exact precedences alone identify strict event intervals. Exceeding a movement maximum adds `Warnings` to the complete result and reports them through logs and progress. Exact intervals, absolute time windows, fixed event times, minimum intervals and resource exclusion are validated as hard constraints. Contradictory equalities or window conflicts return `infeasible`; a remaining cycle or time limit returns `not-solved`. Success is `feasible` for this relaxed model, with a conservative bound. Nonempty warnings identify violations of original movement maxima, so the result does not certify feasibility or optimality for the original complete MIP model. Earliest event times need not minimize total movement duration.

## 回归测试 / Regression tests

业务回归在仓库根目录执行 / Run business regression tests from the repository root:

```powershell
dotnet run --project SwitchYard.WebApi/SwitchYard.CapacitySolver.Tests
```

[安装与验收](../../docs/zh-CN/07-installation.md) · [Installation and validation](../../docs/en/07-installation.md) · [通过能力分析](../../docs/zh-CN/04-capacity.md) · [Capacity analysis](../../docs/en/04-capacity.md)
