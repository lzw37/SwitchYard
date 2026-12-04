---
schema: switchyard.process-memory/v1
id: sem.event-intervals
kind: semantic
revision: 4
status: active
scope: {level: global}
summary: 次序连接前项结束与后项开始。接停发直接衔接采用严格等于，无改编中转本务机交接采用至少间隔。
keywords: ["立即", "随后", "至少", "恰好", "同时", "并行", "分钟", "次序", "严格等于", "停站", "停留", "isExact", "折角", "开始事件", "结束事件", "无改编", "中转", "本务机"]
related: ["proc.arrival-dwell-departure"]
sources:
  - "docs/assets/process-agent-memory/v1/sources/district-station-figure-3-5-2.md"
  - "docs/assets/process-agent-memory/v1/sources/high-speed-station-conventions-2026-11-26.md"
  - "SwitchYard.WebApi/SwitchYard.Service/Models/ProcessAgentIntent.cs"
  - "SwitchYard.WebApi/SwitchYard.Service/Services/OperationProcessFeasibility.cs"
  - "docs/zh-CN/05-operation-process.md"
  - "tools/ProcessAgentChecks/Program.cs"
updated: '2026-11-29'
---

# 事件间隔的语义

每条次序必须连接两个不同活动。填写 `A.end → B.start`：`leadingEvent` 取前项 A 的结束事件，`followingEvent` 取后项 B 的开始事件。

同一列车的 **接车结束 → 停留开始**、**停留结束 → 发车开始** 均采用“严格等于”（`isExact = true`）。间隔省略时取 0 分钟，明确给出间隔时取指定分钟数。“停留 8 分钟”指停留活动自身的时长。

所有无改编中转列车，原本务机入段末程结束至新本务机出段首程开始（`oldLast.end → newFirst.start`）一律为至少间隔，`isExact = false`。图 3-5-2 例值是 0 分钟，允许稍后出段；若指定 3 分钟，填 3，允许更晚出段。

间隔 `interval` 以分钟计。例如 A 结束后开始 B：

| 原文 | interval | isExact |
| --- | ---: | --- |
| 立即开始 | 0 | true |
| 再开始，未指定等待时间 | 0 | false |
| 至少两分钟后开始 | 2 | false |
| 恰好两分钟后开始 | 2 | true |

并行活动各自保留真实前置条件。同时开始或结束若有指定时刻，分别填写活动的 `startTime` 或 `endTime`。已有共同前项且明确要求同时立即接续时，可从该前项结束分别连到各活动开始，均取严格零间隔。其余无法用合法次序表达的同时要求写入 `description`，不虚构前项或连线。

活动时长 `minDuration`、`maxDuration` 和固定时刻均用相对分钟，进路作业时间和占用偏移用秒。空间共锚按停留地点单独绑定。
