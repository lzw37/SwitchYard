# SwitchYard CapacitySolver

此 .NET 10 类库集中管理能力求解器、求解器注册和 OR-Tools 集成。它接收 [共享领域模型](../SwitchYard.Capacity/Domain) 组装完成的 `CapacityProblem` 对象，返回 `StationCapacitySolveResult` 对象。生产 [CapacityAgent](../SwitchYard.CapacityAgent/README.md) 在独立工作进程内调用此库；认证、Service 通信、JSON 转换、调度和资源监控由 Agent 负责。类库随 Agent 一起发布，无需单独部署。

This .NET 10 class library contains capacity solvers, solver registration, and OR-Tools integration. It accepts an assembled `CapacityProblem` and returns a `StationCapacitySolveResult`. The production [CapacityAgent](../SwitchYard.CapacityAgent/README.md) invokes it inside a separate worker using the [shared domain model](../SwitchYard.Capacity/Domain). The Agent owns authentication, Service communication, JSON conversion, scheduling, and resource monitoring. The library ships with the Agent and requires no separate deployment.

| 文件 / File | 职责 / Responsibility |
| --- | --- |
| `CapacitySolver.cs` | `ICapacitySolver` 求解器接口及 `CapacitySolverExecutionContext` 执行上下文 / Solver contract and execution context |
| `CapacitySolverRegistry.cs` | 默认注册 `MIPCapacitySolver`，提供求解器查找及描述列表 / Default registration, lookup, and descriptions |
| `MIPCapacitySolver.cs` | 混合整数规划能力求解器实现 / Mixed-integer programming capacity solver |
| `Solvers/TrainByTrainMIPCapacitySolver.cs` | 逐列加车、裁剪候选项并消去已定顺序变量的独立 MIP 模型 / Independent MIP model with sequential train insertion and elimination of fixed discrete choices |

`TrainByTrainMIPCapacitySolver` 的模型 ID 为 `station-capacity-train-by-train-v1`，已加入默认注册表和 Agent 注册表，可在 `solvers[模型ID]` 独立配置后端及间隙。模型在本文件内独立实现复杂作业模型的变量、目标函数、约束和结果解析，不调用 `ComplexMIPCapacitySolver`。

逐列模型按输入中第一个事件的原始时刻（缺省时取固定时刻，再从关联活动恢复参考时刻，最后使用过程基准时刻）升序加入列车，同刻保持输入顺序。每次成功后，仅保留各活动选中的进路、各锚选中的停留进路以及各事件选中的地点，同时移除未选进路的电路。下一轮不再创建这些旧车的选择变量，也不添加赋值约束；共用电路上已确定的顺序直接变成 `followingStart >= leadingEnd`，不再创建 `y`。新车的选择以及涉及新车的顺序继续自由求解，所有列车的连续时刻仍可调整。候选裁剪使用每轮独立视图，不修改调用方的领域对象。

所有轮次共用 `TimeLimitSeconds` 时间预算；某轮未获得可行解即停止，返回失败状态，不将部分计划作为完整可行解。多列车成功时报告 `feasible`；最后一轮的最优性仅针对已固定选择，不代表原始模型全局最优。此时 `BestBound` 使用原始事件时刻下界之和，`MipGap` 按该保守下界计算；某轮 `infeasible` 也仅表示保留既有选择时不可行。

`TrainByTrainMIPCapacitySolver` is registered as `station-capacity-train-by-train-v1`. Each successful insertion prunes route, anchor and event-location candidates and substitutes established cell orders into direct separation inequalities. New train choices and orders remain free, and all continuous times can move. The input graph is unchanged. Rounds share one time budget; a failed insertion returns no complete solution. Multi-train success is reported as `feasible`, with a conservative bound from the original event-time lower bounds, because fixing prior choices does not prove global optimality or infeasibility for the original model.

Agent 使用 `options.CreateSolverRegistry()` 按各模型的本地参数创建注册表；工作进程接收本次任务所属模型的后端和间隙，再通过 `TryGet` 取得求解器并调用 `solver.SolveAsync(problem, ...)`。类库调用方也可直接创建 `new MIPCapacitySolver("CBC")`、`new ComplexMIPCapacitySolver("CP-SAT")` 或 `new TrainByTrainMIPCapacitySolver("SCIP")`。三个 MIP 模型均支持 SCIP、CBC、CP-SAT，缺省使用 SCIP。领域对象组装始终由 `SwitchYard.Capacity` 负责。

The Agent uses `options.CreateSolverRegistry()` to construct each model with its own local settings. Workers receive the backend and gap for the task's model, resolve it through `TryGet`, and call `solver.SolveAsync(problem, ...)`. Library callers can instantiate any of the three MIP models with SCIP, CBC, or CP-SAT, defaulting to SCIP. Domain assembly remains in `SwitchYard.Capacity`.

`CapacitySolverExecutionContext.GapTolerance` 指定本次求解的相对最优性间隙，默认 `0.01`（1%），范围为 0–1；Agent 从 `solvers[模型ID].gapTolerance` 取值，各模型独立配置。三个 MIP 模型通过 `CapacitySolverGapTolerance` 应用参数，CP-SAT 使用专用的 `relative_gap_limit`。逐列模型每轮分别应用此间隙。

`CapacitySolverExecutionContext.GapTolerance` sets the relative optimality gap for a solve, defaulting to `0.01` (1%) with a range of 0–1. The Agent reads `solvers[model ID].gapTolerance` independently for each model. All three MIP models apply it through `CapacitySolverGapTolerance`; CP-SAT uses its dedicated `relative_gap_limit` parameter. The sequential model applies this tolerance separately to each round.

业务回归在仓库根目录执行 / Run business regression tests from the repository root:

```powershell
dotnet run --project SwitchYard.WebApi/SwitchYard.CapacitySolver.Tests
```

[安装与验收](../../docs/zh-CN/07-installation.md) · [Installation and validation](../../docs/en/07-installation.md) · [通过能力分析](../../docs/zh-CN/04-capacity.md) · [Capacity analysis](../../docs/en/04-capacity.md)
