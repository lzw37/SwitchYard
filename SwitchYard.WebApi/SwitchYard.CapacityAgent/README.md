# SwitchYard CapacityAgent

独立的 .NET 计算代理通过 SignalR 连接 SwitchYard API，负责认证、任务调度、进度与结果回传，以及任务取消和本进程资源监控。求解实现位于 [SwitchYard.CapacitySolver](../SwitchYard.CapacitySolver/README.md)，由 Agent 直接调用。运行配置、模型版本和使用限制统一在 `docs/` 中维护。

This independent .NET agent connects to the API over SignalR and handles authentication, job scheduling, progress and result delivery, job cancellation, and process resource monitoring. The Agent directly invokes the implementation in [SwitchYard.CapacitySolver](../SwitchYard.CapacitySolver/README.md). Runtime configuration, model versions, and limitations are documented centrally.

共享领域模型位于 [SwitchYard.Capacity/Domain](../SwitchYard.Capacity/Domain)，对象组装集中在该共享项目的 `SwitchYard.Capacity.CapacityProblem.Build(input)`。Agent 收到网络输入后调用它，将完整的 `CapacityProblem` 对象直接传给 Solver，并接收 `StationCapacitySolveResult` 对象。JSON 仅用于 Service 网络通信；求解数据不通过文件或子进程传递。Agent 引用 Solver 类库，发布时自动携带求解库和 OR-Tools 运行依赖；所有任务在 Agent 进程内求解，各自持有独立的领域对象图和 OR-Tools 求解器。

The shared domain model lives in [SwitchYard.Capacity/Domain](../SwitchYard.Capacity/Domain), which owns object assembly through `SwitchYard.Capacity.CapacityProblem.Build(input)`. The Agent calls that builder after receiving network input, passes the assembled `CapacityProblem` directly to the Solver, and receives a `StationCapacitySolveResult`. JSON is used only for Service network communication; solver input and results stay in memory. The Agent references the Solver class library, so publishing includes the solver and OR-Tools runtime dependencies. Jobs run in the Agent process, each with its own domain object graph and OR-Tools solver.

通信 DTO 和 JSON 转换器集中在 [SwitchYard.Capacity/Contracts](../SwitchYard.Capacity/Contracts)，数据库行映射类型位于 [SwitchYard.Capacity/Database](../SwitchYard.Capacity/Database)。Service 将数据库行转换为传输 DTO，再由领域层装配对象图。

Communication DTOs and JSON converters live in [SwitchYard.Capacity/Contracts](../SwitchYard.Capacity/Contracts), with database row mappings in [SwitchYard.Capacity/Database](../SwitchYard.Capacity/Database). The Service maps database rows to transport DTOs before the domain layer assembles the object graph.

代码分为六个文件。阅读求解流程时从 `CapacityAgentClient.ProcessJobAsync` 开始：反序列化网络输入 → `CapacityProblem.Build(input)` 组装对象 → `solver.SolveAsync(problem, ...)` 直接求解 → 回传结果。取消令牌直接传给模型；Agent 退出前等待所有模型完成取消清理。

The Agent has six source files. `CapacityAgentClient.ProcessJobAsync` deserializes network input, assembles it through `CapacityProblem.Build(input)`, calls `solver.SolveAsync(problem, ...)` directly, and delivers the result. Cancellation tokens go directly to the model; Agent shutdown waits for active models to finish cancellation and cleanup.

| 文件 / File | 职责 / Responsibility |
| --- | --- |
| `Program.cs` | 启动、登录输入及退出信号 / Startup, login input, and shutdown |
| `CapacityAgentOptions.cs` | 配置读取与校验 / Configuration and validation |
| `CapacityAgentClient.cs` | 连接循环、对象组装调用、直接求解及结果回传 / Connection loop, domain assembly, direct solving, and result delivery |
| `CapacityAgentResources.cs` | CPU、内存与任务配额采样 / CPU, memory, and allocation sampling |
| `CapacityAgentResultStore.cs` | 待回传结果原子落盘与启动恢复 / Atomic result outbox and startup recovery |
| `CapacityAgentJsonHistory.cs` | 最近 100 个任务的输入输出 JSON 归档 / Bounded input/output JSON history for the latest 100 tasks |

MIP 求解器默认开启 OR-Tools 原生输出，预处理、迭代节点、界和 Gap 等日志会在求解期间直接写到 Agent 控制台，保留后端的原始格式。阶段与任务日志继续由 Serilog 输出到控制台和 `logs/capacity-agent-*.log`；原生求解器输出直接写标准输出，不经过 Serilog 文件日志。

The MIP solver enables native OR-Tools output by default. Presolve, node iterations, bounds, and gap diagnostics appear in the Agent console during solving, in the backend's original format. Serilog continues to write stage and task events to the console and `logs/capacity-agent-*.log`; native solver diagnostics go directly to standard output rather than the Serilog file sink.

内存配置传给 SCIP 作为求解器内部限制，不再执行独立进程工作集限制；CBC 后端没有同等的单任务内存硬限制。

The memory allowance is passed to SCIP as its internal limit. There is no separate process working-set limit, and CBC has no equivalent per-job hard memory limit.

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
