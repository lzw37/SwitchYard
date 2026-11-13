# SwitchYard Python CapacityAgent

独立运行的 Python 能力计算代理，对齐当前仓库中的 `SwitchYard.CapacityAgent` 和 `SwitchYard.CapacitySolver`。Python 包版本为 `2.6.0`，注册下列四个模型，模型 ID、名称、版本和结果协议与 C# 一致，可由现有 Service 和前端选择。生产运行无需 .NET；三个 MIP 模型使用 Python OR-Tools `9.15.6755`，由 Agent 分别配置 SCIP、CBC 或 CP-SAT。

| 模型 ID | 模型版本 | 求解方式 |
| --- | --- | --- |
| `station-capacity-v1` | `2.5.0` | 普通 MIP，保持 C# 普通模型的约束和三种目标 |
| `station-capacity-fast-v1` | `2.6.0` | 固定初始进路和占用顺序，合并严格间隔后拓扑求最长路 |
| `station-capacity-complex-v1` | `0.1.0` | 复杂作业事件、进路、锚及资源占用联合 MIP |
| `station-capacity-train-by-train-v1` | `0.1.0` | 按首事件时刻逐列加车，保留前轮离散选择并重排时刻 |

## 安装与启动

需要 Python **3.11 或更新版本**，以及 OR-Tools 提供对应安装包的操作系统/CPU 架构。以下命令从仓库根目录执行：

```bash
cd switchyard-pycapacityagent
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e .
python -m capacity_agent
```

Windows 使用 `.venv\Scripts\Activate.ps1` 激活环境。启动后输入 Web 服务器基础 URL、现有 SwitchYard 用户名和密码。URL 可包含部署路径，如 `https://example.com/switchyard/`。密码隐藏输入，发送给认证接口前计算 SHA-256，与 C# 版本一致。

安装后也可执行 `switchyard-capacityagent`。常用参数：

```bash
switchyard-capacityagent --config /path/to/capacity-agent.json
switchyard-capacityagent --server https://example.com/ --username user
switchyard-capacityagent --check-config
```

自动运行可提供 `SWITCHYARD_SERVER_URL`、`SWITCHYARD_USERNAME` 和 `SWITCHYARD_AGENT_PASSWORD` 环境变量。密码不保存在配置或日志中，也不传给求解进程。Ctrl+C / SIGTERM 会取消活动任务，等待工作进程退出并保存取消结果。

## 配置与身份

默认读取当前工作目录的 `capacity-agent.json`；不存在时使用包内的同名默认配置。显式指定的 `--config` 路径不存在时直接报错。支持 JSON 注释、尾随逗号和不区分大小写的属性名。

| 配置 | 默认值 | 范围/用途 |
| --- | --- | --- |
| `agentName` | 空 | 为空时使用操作系统用户名 |
| `stateDirectory` | 空 | 状态目录；为空时使用当前工作目录下的 `data` |
| `solvers[模型ID].solverBackend` | `SCIP` | 每模型独立后端：`SCIP`、`CBC`、`CP-SAT`，兼容 `SAT`、`CPSAT`、`CP_SAT` |
| `solvers[模型ID].gapTolerance` | `0.01` | 每模型相对间隙，0–1；`0.01` 表示 1%，`0` 要求闭合相对间隙 |
| `maxConcurrentJobs` | 2 | 1–128 |
| `cpuCoresPerJob` | 2 | 1–128，单任务线程上限 |
| `memoryLimitMbPerJob` | 2048 | 256–1048576 MiB，SCIP 内部内存限制 |
| `statusReportIntervalSeconds` | 2 | 1–60 秒 |
| `connectionTimeoutSeconds` | 30 | 1–300 秒，认证及建立连接的超时 |
| `hubInvocationTimeoutSeconds` | 30 | 1–300 秒，Hub 调用等待确认的超时 |
| `reconnectIntervalSeconds` | 5 | 1–60 秒，重连等待间隔 |
| `allowAllUsers` | false | 仅管理员认证时生效 |
| `allowedUsers` | [] | 仅管理员生效；最多 500 项，每项不超过 100 个 UTF-16 字符 |

Agent ID 与 C# 版本使用相同算法：`agent-` 加 `SHA256(agentName + "\n" + username)` 的前 16 位小写十六进制。**同一账号同时运行多个 Agent（包括 Python 和 C# 版本）时，请设置不同的 `agentName`**。Service 对同一账号下的在线名称去除首尾空白并忽略大小写检查重复；后注册者会收到“名称已被占用”的错误，已有连接和正在求解的任务保持不变。原连接断开后可重新注册；不同账号可以使用相同名称。

在 `capacity-agent.json` 的 `solvers` 对象中分别设置各模型参数，例如：

```json
{
  "solvers": {
    "station-capacity-v1": { "solverBackend": "CBC", "gapTolerance": 0.01 },
    "station-capacity-fast-v1": {},
    "station-capacity-complex-v1": { "solverBackend": "SCIP", "gapTolerance": 0.005 },
    "station-capacity-train-by-train-v1": { "solverBackend": "CP-SAT", "gapTolerance": 0.01 }
  }
}
```

缺省模型参数独立采用 SCIP 和 1% 间隙，不继承其他模型。旧顶层 `solverBackend`、`gapTolerance` 需移入相应模型分组，配置校验会提示位置；未知模型、重复模型、未知模型参数和无效数值会被拒绝。配置在启动时读取，修改后需重启 Agent；服务端任务字段不能覆盖本地后端或间隙。所选后端不可用时任务明确失败。启动和任务日志列出实际配置，结果中的 `solver` 记录实际实现。快速模型使用纯图算法，无需创建 OR-Tools 求解器。

SCIP/CBC 使用通用 MIP 相对间隙参数，CP-SAT 使用专用 `relative_gap_limit`；逐列模型每轮应用该模型自身的配置。CP-SAT 通过 MPSolver 适配器求解，含小数秒时可能与连续时间的 SCIP/CBC 得到不同结果，这与 C# 相同。

Python 版默认的 `data` 和 `logs` 基于工作目录，便于在虚拟环境及普通用户账户中部署；C# 版本默认基于程序目录。长期运行时请固定工作目录或设置绝对 `stateDirectory`。SCIP 内存参数不等同于进程工作集硬限制，CBC 和 CP-SAT 当前不应用此内部内存参数。

## 功能对齐

- 专用 Agent 认证、缓存令牌与重连时重新认证、管理员共享策略。
- SignalR 注册、资源状态、`Solve` / `CancelJob`、`AcknowledgeJob`、进度、日志及结果回传；优先 WebSocket，自动回退 Long Polling，可用 `--transport long-polling` 强制选择。
- 并发槽位检查、活动/待确认任务去重、每任务 CPU/内存参数、独立 Python 求解进程、原生 OR-Tools 日志收集、任务取消及退出清理。内存余量和累计内存配额不阻断任务提交；内存状态用于监控和求解器运行限制。
- 进路和标签筛选、作业持续时间/移位范围、普通列车的时刻和进路衔接、不同列车的轨道电路占用互斥。
- 参数集隔离、车种占用参数及默认参数回退、移动级占用覆盖、三种优化目标及能力指标。
- `operationProcessId` 引用恢复、事件图、固定时刻、精确或最小间隔、地点/锚选择、独立事件、最长七天的过程时域及小数秒结果。
- 读取旧版 `processConstraints`、`startLocationIdsByRoute` / `endLocationIdsByRoute` 及字符串地点表示。

快速模型固定 `OriginalRouteId`，缺少该字段且仅有一条候选进路时允许推断。所有不同活动均需满足资源互斥，包括同一列车的不同活动。`IsExact=true` 事件间隔与旧式连续衔接始终满足等式，普通间隔保留最小值；活动最大持续时间超限只加入 `warnings` 并保留结果。固定时刻、绝对时间窗和最小间隔仍须满足。图中有环时返回 `not-solved`，不宣称原问题不可行。

复杂作业及逐列模型按 C# 定义最小化事件时刻总和，包含同车不同活动的资源互斥及锚一致性。逐列模型固定此前选定的进路、锚、事件地点及资源顺序，连续时刻仍可调整；所有轮次共享总时间预算。进度按已处理列车数占总数的比例汇报，跳过的列车也计入已处理数。加入不可行的列车时记录日志及结果提示，跳过后继续加入后续列车；返回结果、列车数量及能力值仅包含成功加入的列车，全部不可行时仍返回无解。超时或后端异常仍停止求解。多列输入的可行结果返回 `feasible` 及保守下界。

结果保留相同的 camelCase JSON 结构、状态名、`eventTimes`、`warnings`、`D+天数` 时刻表示和能力计算公式。多个最优解存在时，不同平台或后端可能选择不同但等价的时刻/进路；耗时与完成时间也不会逐字相同。

目前面向直接部署的 SwitchYard Hub，支持 WebSocket / Long Polling，不支持 Azure SignalR 的服务重定向，也未实现独立 SSE 传输。

## 本地持久化与日志

`stateDirectory` 下按服务器 URL 和 Agent ID 的 SHA-256 隔离：

```text
data/
  pending-results/<scope>/<job-hash>.json
  pending-logs/<scope>/<job-hash>.jsonl
  json-history/<scope>/<job-hash>/
    input.json
    output.json
    task.json
```

完成结果先临时文件写入、刷盘和原子替换，收到 Service 确认后才删除；重启恢复未确认结果。日志按序号独立补传，每批最多 512 条且正文总长不超过 128 Ki 个 UTF-16 单元；有积压时连续发送，空闲轮询间隔 50 毫秒。结果携带 `finalLogSequence` 并优先提交，不等待日志清空；日志收到确认后才清理，重启可继续补传。Service 返回 `isComplete` 标记，前端每 250 毫秒拉取并持续追赶，直到日志完整。Python 日志在上传及结果落盘前合并执行 fsync，避免每行强制刷盘。升级时先更新 Service，再更新 Agent 和前端。文件结构和哈希方式兼容现有 Agent；切换实现时必须停止旧进程，保留相同服务器地址、名称、用户名和状态目录。

历史按最后接收/完成时间仅保留最近 100 个任务，清理历史不影响待确认结果。晚完成的旧任务会恢复输入/输出配对，重复指令不会覆盖已归档输出。运行中的求解不支持断点续算。

控制台及 `logs/capacity-agent-*.log` 记录代理、阶段和任务输出，按日及 50 MiB 滚动，总计保留最近 30 个文件。资源状态包含 Agent 及工作进程的 CPU/内存采样。

Service 的 `CapacityAgentHub` 单条接收消息上限为 **80 MiB（83,886,080 字节，含 SignalR 消息信封）**，其他 Hub 保持原配置。旧版本默认 32 KiB，可能导致结果回传时服务端断开连接、Agent 反复注册；需重新部署并重启 Service 才能应用新上限。Agent 的断线警告包含传输方式、连接 ID 和服务端原因；回传失败警告包含任务 ID、失败阶段、结果消息估算字节数和保留队列目录。结果仅在确认成功后清理。升级时保留原状态目录及 Agent 身份，既有待回传结果会自动恢复补传。

## 离线求解

可以直接使用从 Service 下载或从历史目录保存的 `input.json`，无需账号和运行中的服务器：

```bash
python -m capacity_agent --solve-input /path/to/input.json --output /path/to/output.json
python -m capacity_agent --model station-capacity-fast-v1 --solve-input /path/to/input.json --output /path/to/output.json
```

输入为原始求解输入对象。`--model` 默认选择 `station-capacity-v1`，在线任务通过协议中的 `modelId` 派发。输出为原始求解结果；`infeasible` 是有效求解结果，通过 `hasSolution` 判断是否有解。

## 验证

从本目录执行：

```bash
python -m unittest discover -s tests -t . -v
```

普通测试覆盖四个模型的约束、持久化、调度、进程隔离及取消，以及按模型配置、三个 OR-Tools 后端、实际并行工作进程和离线命令行。可选的 .NET 测试夹具引用仓库原有求解库，直接复用生产 Hub 的消息上限配置，并使用真实 ASP.NET SignalR；它仅用于开发验证：

```bash
dotnet run --project tests/dotnet/ParityHost.csproj
```

使用打印出的 `PARITY_HOST=http://127.0.0.1:端口/app/` 地址，在另一终端运行：

```bash
SWITCHYARD_TEST_SERVER=http://127.0.0.1:端口/app/ python -m unittest discover -s tests -t . -v
```

测试比较 Python/C# 四模型的注册描述、求解状态、目标、界、能力值、总占用时间及约束满足情况；快速模型额外核对事件时刻和提示。通过真实 SignalR 派发四种模型，并注入日志确认/结果确认前断线，检查重连、任务去重、并发拒绝、服务端取消及退出恢复。回传回归覆盖 70 MiB 结果恢复与内容摘要校验、默认 32 KiB 拒绝后的原结果重传、三个任务先后/同时完成、另一个任务运行时确认丢失及 Long Polling 大结果。所有测试队列使用临时目录，不读写运行中 Agent 的待回传结果。不设置 `SWITCHYARD_TEST_SERVER` 时，这组联调测试会明确跳过。

禁止监听本地端口的环境可通过标准输入直接调用同一 C# 求解库，执行模型描述及 36 组求解差分检查：

```bash
dotnet build tests/dotnet/ParityHost.csproj
SWITCHYARD_TEST_DOTNET="$PWD/tests/dotnet/bin/Debug/net10.0/ParityHost.dll" python -m unittest tests.test_solver_parity -v
```

此模式不启动 Web 服务。SignalR 传输和断线恢复的真实连线测试仍需使用上面的 `SWITCHYARD_TEST_SERVER` 模式。

## 代码入口

| 模块 | 职责 |
| --- | --- |
| `capacity_agent/cli.py`、`config.py` | 启动、配置、身份及日志 |
| `client.py`、`signalr.py` | 认证、SignalR、调度、确认及补传 |
| `storage.py`、`resources.py` | 本地队列/历史、资源采样 |
| `domain.py`、`process.py` | 输入校验、候选资源、过程引用解析 |
| `solver.py` | Python MIP 变量、约束、目标及结果 |
| `fast_solver.py` | 固定进路与顺序、严格间隔、DAG 最长路和冲突校验 |
| `complex_solver.py` | 复杂作业 MIP 与共享事件/锚/资源模型构建 |
| `sequential_solver.py` | 逐列加车、前轮离散决策固定及总预算控制 |
| `registry.py` | 四模型描述、按 ID 延迟加载与统一派发 |
| `executor.py`、`worker.py` | 独立求解进程、原生日志及取消 |

实现对照：[C# Agent](../SwitchYard.WebApi/SwitchYard.CapacityAgent)、[C# Solver](../SwitchYard.WebApi/SwitchYard.CapacitySolver)、[协议 DTO](../SwitchYard.WebApi/SwitchYard.Capacity/Contracts/CapacityAgentContracts.cs)。SignalR 协议依据 ASP.NET 官方的 [Hub Protocol](https://github.com/dotnet/aspnetcore/blob/main/src/SignalR/docs/specs/HubProtocol.md) 和 [Transport Protocols](https://github.com/dotnet/aspnetcore/blob/main/src/SignalR/docs/specs/TransportProtocols.md)。
