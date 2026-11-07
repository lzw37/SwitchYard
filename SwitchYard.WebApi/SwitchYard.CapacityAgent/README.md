# SwitchYard CapacityAgent

独立的 .NET 计算代理通过 SignalR 连接 SwitchYard API，负责认证、任务调度、进度与结果回传，以及任务取消和本进程资源监控。求解实现位于 [SwitchYard.CapacitySolver](../SwitchYard.CapacitySolver/README.md)，由 Agent 直接调用。运行配置、模型版本和使用限制统一在 `docs/` 中维护。

This independent .NET agent connects to the API over SignalR and handles authentication, job scheduling, progress and result delivery, job cancellation, and process resource monitoring. The Agent directly invokes the implementation in [SwitchYard.CapacitySolver](../SwitchYard.CapacitySolver/README.md). Runtime configuration, model versions, and limitations are documented centrally.

共享领域模型位于 [SwitchYard.Capacity/Domain](../SwitchYard.Capacity/Domain)，对象组装集中在 `SwitchYard.Capacity.CapacityProblem.Build(input)`。生产 Agent 为每个任务启动独立工作进程，通过标准输入传递任务及配置指定的求解器后端；工作进程组装 `CapacityProblem` 后调用 Solver，通过临时结果文件返回 `StationCapacitySolveResult`。发布 Agent 时自动携带求解库和 OR-Tools 运行依赖，每个任务各自持有领域对象图及原生求解器。

The shared domain model lives in [SwitchYard.Capacity/Domain](../SwitchYard.Capacity/Domain), with assembly in `CapacityProblem.Build(input)`. The production Agent launches a separate worker for each job, sending the command and configured backend through standard input. The worker builds the domain graph, invokes the Solver, and returns a typed result through a temporary file. Publishing includes the solver library and OR-Tools dependencies; each job owns its domain graph and native solver.

在 `capacity-agent.json` 中设置 `"solverBackend": "SCIP"`、`"CBC"` 或 `"CP-SAT"` 选择后端，与 Python Agent 一致。未填写时默认 SCIP；名称忽略大小写和首尾空白，兼容 `SAT`、`CPSAT`、`CP_SAT` 别名。配置在启动时读取，修改后重启 Agent。未知值或空值在启动时拒绝，所选后端不可用时明确报错，不自动回退。所有工作进程使用该配置，Service 任务不能覆盖；启动/任务日志显示后端，结果 `solver` 显示实际版本。CP-SAT 通过 OR-Tools MPSolver 适配器运行同一模型。

Set `solverBackend` in `capacity-agent.json` to `SCIP`, `CBC`, or `CP-SAT`, matching the Python Agent. Omitted values default to SCIP. Names are case-insensitive and trimmed; `SAT`, `CPSAT`, and `CP_SAT` are accepted aliases. Restart the Agent after changing configuration. Unknown or empty values fail startup, and an unavailable backend fails explicitly without fallback. All workers use the local configuration, which Service commands cannot override. Startup/job logs identify the backend, and result `solver` reports the actual version. CP-SAT uses the OR-Tools MPSolver adapter for the same model.

CP-SAT 的 MPSolver 适配器会整数化连续变量，含小数秒输入时，其目标值和时刻不保证与 SCIP/CBC 相同；这一行为与 Python 版一致。例如回归测试中两个 60.25 秒作业的目标值，SCIP/CBC 为 180.75，CP-SAT 为 181.5。需要保留连续时间模型的最优性时使用 SCIP 或 CBC。参见 [OR-Tools 转换参数说明](https://github.com/google/or-tools/blob/v9.15/ortools/sat/sat_parameters.proto#L1599-L1639)。

The CP-SAT MPSolver adapter discretizes continuous variables, so fractional-second inputs may produce different objectives and times from SCIP/CBC, matching Python behavior. For the regression's two 60.25-second activities, SCIP/CBC return an objective of 180.75 and CP-SAT returns 181.5. Use SCIP or CBC when continuous-time optimality is required. See the [OR-Tools conversion parameters](https://github.com/google/or-tools/blob/v9.15/ortools/sat/sat_parameters.proto#L1599-L1639).

通信 DTO 和 JSON 转换器集中在 [SwitchYard.Capacity/Contracts](../SwitchYard.Capacity/Contracts)，数据库行映射类型位于 [SwitchYard.Capacity/Database](../SwitchYard.Capacity/Database)。Service 将数据库行转换为传输 DTO，再由领域层装配对象图。

Communication DTOs and JSON converters live in [SwitchYard.Capacity/Contracts](../SwitchYard.Capacity/Contracts), with database row mappings in [SwitchYard.Capacity/Database](../SwitchYard.Capacity/Database). The Service maps database rows to transport DTOs before the domain layer assembles the object graph.

阅读求解流程时从 `CapacityAgentClient.ProcessJobAsync` 开始，经 `CapacitySolverProcessExecutor` 将任务及后端发给工作进程，再由 `InProcessCapacitySolverExecutor` 组装对象并求解。取消任务时终止对应工作进程；库的进程内调用仍支持取消令牌。

Start with `CapacityAgentClient.ProcessJobAsync`, which delegates the command and backend to `CapacitySolverProcessExecutor`. Inside the worker, `InProcessCapacitySolverExecutor` assembles the domain objects and solves them. Cancellation terminates the job's worker; direct library calls also support cancellation tokens.

| 文件 / File | 职责 / Responsibility |
| --- | --- |
| `Program.cs` | 启动、登录输入及退出信号 / Startup, login input, and shutdown |
| `CapacityAgentOptions.cs` | 配置读取与校验 / Configuration and validation |
| `CapacitySolverExecutor.cs` | 工作进程、配置后端传递、原生日志和取消 / Worker execution, backend propagation, native logs, and cancellation |
| `CapacityAgentClient.cs` | 连接循环、对象组装调用、直接求解及结果回传 / Connection loop, domain assembly, direct solving, and result delivery |
| `CapacityAgentResources.cs` | CPU、内存与任务配额采样 / CPU, memory, and allocation sampling |
| `CapacityAgentResultStore.cs` | 待回传结果原子落盘与启动恢复 / Atomic result outbox and startup recovery |
| `CapacityAgentJsonHistory.cs` | 最近 100 个任务的输入输出 JSON 归档 / Bounded input/output JSON history for the latest 100 tasks |

MIP 求解器默认开启 OR-Tools 原生输出。Agent 收集各工作进程的标准输出和错误输出，按任务记录预处理、迭代节点、界和 Gap 等日志；阶段与任务日志由 Serilog 输出到控制台和 `logs/capacity-agent-*.log`，并通过 Service 回传。

Native OR-Tools output is enabled by default. The Agent captures each worker's stdout/stderr and attributes presolve, node, bound, and gap diagnostics to its job. Serilog writes stage and job events to the console and `logs/capacity-agent-*.log`, and the Agent delivers the logs to Service.

内存配置传给 SCIP 作为求解器内部限制，不执行进程工作集硬限制；CBC 和 CP-SAT 当前不应用此内部内存参数。

The memory allowance is passed to SCIP as its internal limit. There is no process working-set hard limit; CBC and CP-SAT currently do not apply this internal memory parameter.

| 内容 / Topic | 中文 | English |
| --- | --- | --- |
| 安装与启动 / Installation and startup | [安装与代理配置](../../docs/zh-CN/07-installation.md) | [Installation and agent setup](../../docs/en/07-installation.md) |
| 求解与结果 / Solving and results | [通过能力分析](../../docs/zh-CN/04-capacity.md) | [Capacity analysis](../../docs/en/04-capacity.md) |
| 接口与任务 / APIs and jobs | [接口参考](../../docs/zh-CN/10-api-data-reference.md) | [API reference](../../docs/en/10-api-data-reference.md) |

[文档中心 / Documentation](../../docs/README.md) · [历史代理说明 / Previous agent guide](../../docs/archive/development/capacity-agent.md)

任务接收后通过 SignalR 的 `AcknowledgeJob` 明确确认，Service 保存 `acceptedAt`。接收确认暂时丢失时，重连注册和进度回传也会核对已接收任务；重复指令不会再次启动同一活动任务。

完成结果先保存到 `data/pending-results/<scope>/`，再回传 Service；只有收到确认后才删除。scope 按 Service URL 和 Agent ID 区分，任务文件名使用哈希，写入采用同目录临时文件、刷盘及原子替换。可用 `stateDirectory` 配置队列根目录（空值默认程序目录的 `data`，相对路径基于运行工作目录）。重启时须保留该目录、Service URL 和 Agent 身份。磁盘损坏或不可读会明确报错，避免把结果静默丢弃；运行中的求解器不做断点恢复。

The Agent confirms task receipt through `AcknowledgeJob`, and the Service persists `acceptedAt`. Re-registration and progress also reconcile received tasks after a lost receipt; duplicate commands do not start an active job again. Results are flushed to `data/pending-results/<scope>/` before delivery and deleted only after Service acknowledgement. The scope separates Service URLs and Agent IDs. `stateDirectory` overrides the root (empty uses the application directory's `data`; relative paths use the working directory). Keep the directory, Service URL, and Agent identity when restarting. Completed results recover from disk; running solvers do not resume from checkpoints.

Agent 在 `data/json-history/<scope>/<task>/` 保存最近 100 个任务的输入输出 JSON，使用与待回传队列相同的 `stateDirectory` 根目录和 Service/Agent 隔离规则。每个任务包含 `input.json`（原始求解输入）、`output.json`（原始求解结果；无结果时保存失败/取消响应）和 `task.json`（任务 ID、求解器及时间、状态）。按最后接收或完成时间排序自动清理，重启后继续执行上限；较早启动、稍后完成的任务会重新保存输入输出配对。重复指令不覆盖已归档的原始输出。归档与 `pending-results` 独立，清理 100 份历史数据不会删除尚未确认的结果。启动日志会显示实际归档目录。

The Agent retains the latest 100 task records in `data/json-history/<scope>/<task>/`, under the same `stateDirectory` root and Service/Agent scope as the outbox. Each task has `input.json` (solver input), `output.json` (solver result, or a failure/cancellation response when no result exists), and `task.json` (identity, solver, timestamps, and outcome). History rotates by the latest receipt/completion time and stays bounded across restarts. Late completions restore their input/output pair, and replayed commands do not overwrite the original output. History cleanup never deletes unacknowledged files in `pending-results`. The startup log prints the resolved archive path.
