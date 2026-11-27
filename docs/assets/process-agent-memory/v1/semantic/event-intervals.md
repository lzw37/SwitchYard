---
schema: switchyard.process-memory/v1
id: sem.event-intervals
kind: semantic
revision: 2
status: active
scope: {level: global}
summary: 接车与停留、停留与发车的直接衔接采用严格等于。其余事件按原文确定间隔类型。
keywords: ["立即", "随后", "至少", "恰好", "同时", "并行", "分钟", "次序", "严格等于", "停站", "停留", "isExact"]
related: ["proc.arrival-dwell-departure"]
sources:
  - "docs/assets/process-agent-memory/v1/sources/high-speed-station-conventions-2026-11-26.md"
  - "SwitchYard.WebApi/SwitchYard.Service/Models/ProcessAgentIntent.cs"
  - "SwitchYard.WebApi/SwitchYard.Service/Services/OperationProcessFeasibility.cs"
  - "docs/zh-CN/05-operation-process.md"
  - "tools/ProcessAgentChecks/Program.cs"
updated: '2026-11-26'
---

# 事件间隔的语义

同一列车的 **接车结束 → 停留开始**、**停留结束 → 发车开始** 均采用“严格等于”（`isExact = true`）。间隔省略时取 0 分钟，明确给出间隔时取指定分钟数。“停留 8 分钟”指停留活动自身的时长。

`interval` 的单位是分钟。两个事件的时刻差在 `isExact = true` 时等于 `interval`，在 `false` 时可大于或等于该值。其他活动的次序按下表判读。

| 用户用语 | 应表达的条件 |
| --- | --- |
| A 结束后立即开始 B | `A.end → B.start`，`interval = 0`，`isExact = true` |
| A 结束后再开始 B，未指定等待时间 | `A.end → B.start`，`interval = 0`，`isExact = false` |
| A 结束至少两分钟后开始 B | `A.end → B.start`，`interval = 2`，`isExact = false` |
| A 结束恰好两分钟后开始 B | `A.end → B.start`，`interval = 2`，`isExact = true` |
| A 与 B 同时开始 | `A.start → B.start`，严格零间隔 |
| A 与 B 可并行，各自满足前置条件即可 | 保留各自的前置条件，允许二者有不同起止时刻 |

活动时长 `minDuration`、`maxDuration` 和固定时刻 `startTime`、`endTime` 均用相对分钟。`routeTimings` 中的作业时间和占用偏移用秒。同股道要求还需核对实际进路与停留锚。

## 自检例

例如调车在第 10 分钟结束，机车作业在第 13 分钟开始，满足“至少相隔 2 分钟”。要求“恰好相隔 2 分钟”时，机车作业须在第 12 分钟开始。核对草稿中的 `isExact` 可区分两种要求。

该规则在[接车、停留和发车编排](../procedural/arrival-dwell-departure.md)中有完整用例。
