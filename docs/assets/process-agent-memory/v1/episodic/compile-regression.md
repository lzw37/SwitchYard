---
schema: switchyard.process-memory/v1
id: ep.compile-regression
kind: episodic
revision: 1
status: recorded
scope: {level: fixture, fixtureID: process-agent-checks}
outcome: {feasibility: feasible, adoption: unobserved, persistence: saved}
memoryUses: null
summary: 离线回放“Ⅰ道停留 8 分钟”。首次输出格式错误，经一次反馈修订后生成可行草稿，显式保存后获得模板版本 1。
keywords: ["停留", "固定时长", "格式修订", "草稿保存", "回归"]
related: ["sem.event-intervals"]
sources: ["tools/ProcessAgentChecks/HostChecks.cs", "tools/ProcessAgentChecks/Program.cs"]
updated: '2026-11-25'
---

# “Ⅰ道停留 8 分钟”的一次回归回放

**输入与环境。** 合成请求的原文为“Ⅰ道停留 8 分钟”。测试实例为 `instance`，方案为 `s`，默认参数集为 `set`。在这份夹具中，Ⅰ道对应一条线路，其停留进路 ID 为 `D`。提供方 `fixture` 使用预设响应。宿主读取临时 SQLite 数据库并运行实际的编译和可行性校验。[夹具和输入](../../../../../tools/ProcessAgentChecks/HostChecks.cs#L13)

| 步骤 | 回放中发生的事 | 可核对的证据 |
| --- | --- | --- |
| 1. 首次生成 | 测试提供方抛出 `ProcessAgentOutputException("Invalid JSON.")`。 | `FixtureAgent.GenerateAsync` 的首次调用分支。 |
| 2. 反馈修订 | 第二次调用收到了非空诊断。提供方返回一项 `Dwelling` 活动，最短和最长时间均为 8 分钟，候选进路为 `["D"]`，原文片段与输入相同。 | `FixtureAgent.GenerateAsync` 检查反馈，`HostChecks.Intent()` 给出完整意图。 |
| 3. 验证草稿 | 共调用两次提供方。返回状态为 `feasible`，参数集为 `set`，模板中只有候选进路 `D`。 | `HostChecks.Run()` 同时断言此时模板表有 **0 行**。 |
| 4. 显式保存 | 测试随后对该草稿调用 `CreateTemplate`，返回版本为 **1**，停留进路仍为 `D`。 | 保存动作由测试代码触发，临时数据库在回归结束时删除。 |

**对照和适用范围。** 同一测试文件还单独构造了“最短 12 分钟、最长 8 分钟”的冲突意图，断言提供方只调用一次、草稿为空且有诊断。此对照用于区分输出格式错误和业务约束冲突。此条目可用于回归或排错；实际车站的股道、进路和时长取自该车站的当前上下文与本次需求。[生成、反例和保存断言](../../../../../tools/ProcessAgentChecks/HostChecks.cs#L66)

## 复跑

在已还原 .NET 依赖的仓库根目录执行以下命令。

```sh
dotnet run --project tools/ProcessAgentChecks/ProcessAgentChecks.csproj --no-restore --disable-build-servers -p:BuildInParallel=false -m:1
```

2026-11-25 的本地复跑退出码为 0，末行输出为 `Process agent checks passed.`。该输出属于整套检查；上表取自其中 `HostChecks.Run()` 的具体断言。测试没有采集分步时间戳、用户点击记录或 Markdown 检索轨迹。回放时的 `HostChecks.cs` Git blob 为 `c056190cf683b4252ec6454837326cdbe6bfc452`，可用 `git hash-object tools/ProcessAgentChecks/HostChecks.cs` 对照夹具版本。[回归入口](../../../../../tools/ProcessAgentChecks/Program.cs)
