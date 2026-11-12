# SwitchYard CapacityAgent

独立的 .NET 计算代理通过 SignalR 连接 SwitchYard API，负责认证、任务调度、进度与结果回传，以及任务取消和本进程资源监控。求解实现位于 [SwitchYard.CapacitySolver](../SwitchYard.CapacitySolver/README.md)，由 Agent 直接调用。运行配置、模型版本和使用限制统一在 `docs/` 中维护。

This independent .NET agent connects to the API over SignalR and handles authentication, job scheduling, progress and result delivery, job cancellation, and process resource monitoring. The Agent directly invokes the implementation in [SwitchYard.CapacitySolver](../SwitchYard.CapacitySolver/README.md). Runtime configuration, model versions, and limitations are documented centrally.

共享领域模型位于 [SwitchYard.Capacity/Domain](../SwitchYard.Capacity/Domain)，对象组装集中在 `SwitchYard.Capacity.CapacityProblem.Build(input)`。生产 Agent 为每个任务启动独立工作进程，通过标准输入传递任务及配置指定的求解器后端；工作进程组装 `CapacityProblem` 后调用 Solver，通过临时结果文件返回 `StationCapacitySolveResult`。发布 Agent 时自动携带求解库和 OR-Tools 运行依赖，每个任务各自持有领域对象图及原生求解器。

The shared domain model lives in [SwitchYard.Capacity/Domain](../SwitchYard.Capacity/Domain), with assembly in `CapacityProblem.Build(input)`. The production Agent launches a separate worker for each job, sending the command and configured backend through standard input. The worker builds the domain graph, invokes the Solver, and returns a typed result through a temporary file. Publishing includes the solver library and OR-Tools dependencies; each job owns its domain graph and native solver.

在 `capacity-agent.json` 的 `solvers` 对象中按模型 ID 分别设置参数，例如 `"station-capacity-v1": { "solverBackend": "CBC", "gapTolerance": 0.01 }` 和 `"station-capacity-complex-v1": { "solverBackend": "SCIP", "gapTolerance": 0.005 }`。每个模型独立使用自己的后端和间隙；缺省为 SCIP 和 1%，不会继承其他模型。机器资源与连接参数属于 Agent 公共配置。原顶层 `solverBackend`、`gapTolerance` 需要迁移到各模型分组，启动时会提示具体位置。

Configure each model separately under `solvers` in `capacity-agent.json`, for example `"station-capacity-v1": { "solverBackend": "CBC", "gapTolerance": 0.01 }` and `"station-capacity-complex-v1": { "solverBackend": "SCIP", "gapTolerance": 0.005 }`. Every model uses its own backend and gap, defaulting independently to SCIP and 1%. Machine resources and connection settings remain Agent-wide. Former top-level `solverBackend` and `gapTolerance` fields must move into model groups; startup errors identify the required location.

C# Agent 的普通 MIP 和复杂作业 MIP 模型均支持 SCIP、CBC、CP-SAT，后端名称兼容 `SAT`、`CPSAT`、`CP_SAT` 别名。每个模型的 `gapTolerance` 使用 0–1 的比例值，`0.01` 表示 1%，`0` 要求闭合相对间隙。任务只读取自身模型的参数，并将选定的后端与间隙传入独立工作进程，Service 输入不能覆盖。SCIP/CBC 使用通用 MIP 间隙参数，CP-SAT 设置专用的 `relative_gap_limit`。启动日志按模型列出参数，任务日志及结果 `solver` 字段可确认实际执行配置；修改后重启 Agent。

Both C# MIP models support SCIP, CBC, and CP-SAT, including the aliases `SAT`, `CPSAT`, and `CP_SAT`. Each model's `gapTolerance` is a ratio in 0–1: `0.01` means 1%, and `0` requests a closed relative gap. A task reads only its model's settings and sends the selected backend and gap to its worker; Service input cannot override them. SCIP/CBC use the common MIP gap parameter, while CP-SAT sets `relative_gap_limit`. Startup logs list values per model, and task logs/result `solver` identify the actual execution settings. Restart the Agent after changing configuration.

CP-SAT 的 MPSolver 适配器会整数化连续变量，含小数秒输入时，其目标值和时刻不保证与 SCIP/CBC 相同；这一行为与 Python 版一致。例如回归测试中两个 60.25 秒作业的目标值，SCIP/CBC 为 180.75，CP-SAT 为 181.5。需要保留连续时间模型的最优性时使用 SCIP 或 CBC。参见 [OR-Tools 转换参数说明](https://github.com/google/or-tools/blob/v9.15/ortools/sat/sat_parameters.proto#L1599-L1639)。

The CP-SAT MPSolver adapter discretizes continuous variables, so fractional-second inputs may produce different objectives and times from SCIP/CBC, matching Python behavior. For the regression's two 60.25-second activities, SCIP/CBC return an objective of 180.75 and CP-SAT returns 181.5. Use SCIP or CBC when continuous-time optimality is required. See the [OR-Tools conversion parameters](https://github.com/google/or-tools/blob/v9.15/ortools/sat/sat_parameters.proto#L1599-L1639).

通信 DTO 和 JSON 转换器集中在 [SwitchYard.Capacity/Contracts](../SwitchYard.Capacity/Contracts)，数据库行映射类型位于 [SwitchYard.Capacity/Database](../SwitchYard.Capacity/Database)。Service 将数据库行转换为传输 DTO，再由领域层装配对象图。

Communication DTOs and JSON converters live in [SwitchYard.Capacity/Contracts](../SwitchYard.Capacity/Contracts), with database row mappings in [SwitchYard.Capacity/Database](../SwitchYard.Capacity/Database). The Service maps database rows to transport DTOs before the domain layer assembles the object graph.

阅读求解流程时从 `CapacityAgentClient.ProcessJobAsync` 开始，经 `CapacitySolverProcessExecutor` 将任务及后端发给工作进程，再由 `InProcessCapacitySolverExecutor` 组装对象并求解。取消任务时终止对应工作进程；库的进程内调用仍支持取消令牌。

Start with `CapacityAgentClient.ProcessJobAsync`, which delegates the command and backend to `CapacitySolverProcessExecutor`. Inside the worker, `InProcessCapacitySolverExecutor` assembles the domain objects and solves them. Cancellation terminates the job's worker; direct library calls also support cancellation tokens.

任务解析完成后，先释放原生模型并回收建模临时对象，再上报最终完成进度。工作进程模式在返回结果或取消前等待进程真正退出及输出管道结束，以释放任务的原生内存。Agent 将结果与输入归档后解除大对象引用并回收内存，随后释放并发槽位；已落盘的待确认结果仅保留任务 ID，回传时逐项读盘，发送作用域退出后再次回收。只有落盘失败才保留结果的内存副本，重试落盘成功后释放，确保断线或磁盘暂时不可写时不丢结果。

Parsed models are disposed and temporary modeling objects reclaimed before final progress reporting. Worker execution waits for process exit and output-pipe completion before returning or completing cancellation. After persistence and archival, the Agent releases input/result references and reclaims memory before freeing the job slot. Persisted pending results retain only job IDs and are loaded one at a time for delivery. A memory copy is retained only when persistence fails, then released after a successful retry.

| 文件 / File | 职责 / Responsibility |
| --- | --- |
| `Program.cs` | 启动、登录输入及退出信号 / Startup, login input, and shutdown |
| `CapacityAgentLogging.cs` | 日志配置、启动与退出记录及刷盘 / Logging setup, startup/shutdown events, and flushing |
| `CapacityAgentOptions.cs` | 配置读取与校验 / Configuration and validation |
| `CapacitySolverExecutor.cs` | 工作进程、配置后端传递、原生日志和取消 / Worker execution, backend propagation, native logs, and cancellation |
| `CapacityAgentClient.cs` | 连接循环、对象组装调用、直接求解及结果回传 / Connection loop, domain assembly, direct solving, and result delivery |
| `CapacityAgentResources.cs` | CPU、内存与任务配额采样 / CPU, memory, and allocation sampling |
| `CapacitySystemMemory.cs` | 操作系统物理内存实时采样 / Live OS physical memory sampling |
| `CapacityAgentResultStore.cs` | 待回传结果原子落盘与启动恢复 / Atomic result outbox and startup recovery |
| `CapacityAgentJsonHistory.cs` | 最近 100 个任务的输入输出 JSON 归档 / Bounded input/output JSON history for the latest 100 tasks |

MIP 求解器默认开启 OR-Tools 原生输出。Agent 收集各工作进程的标准输出和错误输出，按任务记录预处理、迭代节点、界和 Gap 等日志；阶段与任务日志由 Serilog 输出到控制台和 `logs/capacity-agent-*.log`，并通过 Service 回传。

Native OR-Tools output is enabled by default. The Agent captures each worker's stdout/stderr and attributes presolve, node, bound, and gap diagnostics to its job. Serilog writes stage and job events to the console and `logs/capacity-agent-*.log`, and the Agent delivers the logs to Service.

日志上传每批最多 512 条、正文总长最多 128 Ki 个 UTF-16 单元，任务之间轮流发送；积压时连续补传，空闲时每 50 毫秒检查。Service 按批次事务和多行 INSERT 保存，仍按序号确认并去重。完成结果携带 `finalLogSequence` 并优先回传，不再等待日志队列清空；结果确认后，尚未确认的日志仍保留在本地并可重启补传。前端通过日志接口的 `isComplete` 判断尾部是否收齐，每 250 毫秒检查，积压页连续读取；切换日志标签保留游标。升级时先更新 Service，再更新 Agent 和前端。

Log delivery uses batches of up to 512 entries and 128 Ki UTF-16 text units, with round-robin fairness and continuous backlog draining (50 ms idle checks). Service commits multi-row inserts and acknowledges sequences idempotently. Completion includes `finalLogSequence` and is delivered independently of trailing logs, whose local queue survives acknowledgement of the result and restarts. The viewer polls every 250 ms, drains backlog pages immediately, retains its cursor when hidden, and uses `isComplete` to wait for the final tail. Upgrade Service before the Agent and frontend.

内存配置传给 SCIP 作为求解器内部限制，不执行进程工作集硬限制；CBC 和 CP-SAT 当前不应用此内部内存参数。

服务端仅按并发上限和 CPU 配额计算可用槽位。每任务内存配额用于求解器运行时限制，不预留物理内存；系统可用内存、总内存与累计内存配额均不作为提交条件。这一规则统一适用于 .NET 和 Python Agent。系统内存仅供监控展示，每次状态上报直接读取操作系统：Windows 使用 `GlobalMemoryStatusEx`，Linux 使用 `/proc/meminfo` 的 `MemAvailable`，macOS 使用空闲页与 inactive 页之和（与 Python Agent 的 psutil 口径一致）。不使用历史 GC 快照或堆预算；采样失败时记录警告并上报未知容量，下次心跳重试。

The memory allowance is passed to SCIP as its internal limit. There is no process working-set hard limit; CBC and CP-SAT currently do not apply this internal memory parameter.

Job slots depend only on concurrency and CPU quotas for both .NET and Python agents. Memory quotas are solver runtime limits, not physical reservations. Neither system memory availability nor accumulated memory quotas can block submissions. System memory is sampled directly from the OS for monitoring only, independently of garbage collection.

| 内容 / Topic | 中文 | English |
| --- | --- | --- |
| 安装与启动 / Installation and startup | [安装与代理配置](../../docs/zh-CN/07-installation.md) | [Installation and agent setup](../../docs/en/07-installation.md) |
| 求解与结果 / Solving and results | [通过能力分析](../../docs/zh-CN/04-capacity.md) | [Capacity analysis](../../docs/en/04-capacity.md) |
| 接口与任务 / APIs and jobs | [接口参考](../../docs/zh-CN/10-api-data-reference.md) | [API reference](../../docs/en/10-api-data-reference.md) |

[文档中心 / Documentation](../../docs/README.md) · [历史代理说明 / Previous agent guide](../../docs/archive/development/capacity-agent.md)

任务接收后通过 SignalR 的 `AcknowledgeJob` 明确确认，Service 保存 `acceptedAt`。接收确认暂时丢失时，重连注册和进度回传也会核对已接收任务；重复指令不会再次启动同一活动任务。

完成结果先保存到 `data/pending-results/<scope>/`，再回传 Service；只有收到确认后才删除。scope 按 Service URL 和 Agent ID 区分，任务文件名使用哈希，写入采用同目录临时文件、刷盘及原子替换。可用 `stateDirectory` 配置队列根目录（空值默认程序目录的 `data`，相对路径基于运行工作目录）。重启时须保留该目录、Service URL 和 Agent 身份。磁盘损坏或不可读会明确报错，避免把结果静默丢弃；运行中的求解器不做断点恢复。

The Agent confirms task receipt through `AcknowledgeJob`, and the Service persists `acceptedAt`. Re-registration and progress also reconcile received tasks after a lost receipt; duplicate commands do not start an active job again. Results are flushed to `data/pending-results/<scope>/` before delivery and deleted only after Service acknowledgement. The scope separates Service URLs and Agent IDs. `stateDirectory` overrides the root (empty uses the application directory's `data`; relative paths use the working directory). Keep the directory, Service URL, and Agent identity when restarting. Completed results recover from disk; running solvers do not resume from checkpoints.

C# Agent 由唯一的连接循环负责恢复：底层断线立即记录原因和连接 ID，并唤醒连接循环；注册或状态上报失败后关闭旧连接，再使用新连接重新注册。认证与建连默认限时 30 秒，所有 Hub 调用默认限时 30 秒，失败后每 5 秒重试，均可通过连接策略配置调整。结果和日志由独立循环补传，不阻塞周期性连接监控。网络故障不会取消运行中的任务；重新注册时同时核对运行中任务和待确认结果。按 Ctrl+C 退出会取消挂起的通信，不安排新的重连。

The C# Agent uses one connection loop for recovery. Transport closure logs the reason and connection ID and wakes the loop immediately. Registration or status-report failure disposes the old connection before creating and registering a new one. Authentication/connection and Hub calls each default to a 30-second timeout, with retries every 5 seconds; connection-policy settings can override these values. A separate pump retries logs and results without blocking periodic connection monitoring. Network failures preserve running jobs, and registration reconciles both running jobs and unacknowledged results. Ctrl+C cancels pending communication without scheduling another reconnect.

Agent 在 `data/json-history/<scope>/<task>/` 保存最近 100 个任务的输入输出 JSON，使用与待回传队列相同的 `stateDirectory` 根目录和 Service/Agent 隔离规则。每个任务包含 `input.json`（原始求解输入）、`output.json`（原始求解结果；无结果时保存失败/取消响应）和 `task.json`（任务 ID、求解器及时间、状态）。按最后接收或完成时间排序自动清理，重启后继续执行上限；较早启动、稍后完成的任务会重新保存输入输出配对。重复指令不覆盖已归档的原始输出。归档与 `pending-results` 独立，清理 100 份历史数据不会删除尚未确认的结果。启动日志会显示实际归档目录。

The Agent retains the latest 100 task records in `data/json-history/<scope>/<task>/`, under the same `stateDirectory` root and Service/Agent scope as the outbox. Each task has `input.json` (solver input), `output.json` (solver result, or a failure/cancellation response when no result exists), and `task.json` (identity, solver, timestamps, and outcome). History rotates by the latest receipt/completion time and stays bounded across restarts. Late completions restore their input/output pair, and replayed commands do not overwrite the original output. History cleanup never deletes unacknowledged files in `pending-results`. The startup log prints the resolved archive path.
