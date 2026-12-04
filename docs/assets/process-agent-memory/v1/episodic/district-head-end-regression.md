---
schema: switchyard.process-memory/v1
id: ep.district-head-end-regression
kind: episodic
revision: 1
status: recorded
scope: {level: fixture, fixtureID: process-agent-checks}
summary: 区段站端别记忆修订后，DeepSeek 在同一合成站场一次生成六份编排，三份既有失败与其余三份均通过原测试。
keywords: ["区段站", "无改编中转", "折角", "到达解体", "车头"]
related: ["sem.district-station-conventions", "proc.district-station-process"]
sources: ["tools/ProcessAgentChecks/DistrictStationChecks.cs", "tools/ProcessAgentChecks/DistrictStationFixture.cs"]
updated: '2026-11-28'
---

# 区段站车头端别的在线回归

实例为“合成区段站实例”，段口在左。测试请求指定到发线货车停留 30–90 分钟、单机在右牵出线停 5–15 分钟、车列在左牵出线停 4 分钟。第一版记忆下，右接左发中转、左端到达解体均从错误的一端摘原机，右接右发折角的模型返回值无法转换为编辑器意图。

2026-11-28 使用两张区段站记忆的第 2 版重跑同一批请求。`deepseek-v4-flash` 一次返回六份可绘制模板，原测试六份均通过。以下进路 ID 来自该合成夹具。

| 作业 | 本次返回的关键进路 |
| --- | --- |
| 右接左发中转 | 原机从左端经 OLD_L 入段，新机由 NEW_L 挂左端。 |
| 右接右发折角中转 | 原机经 OLD_L 直入段；新机依次走 DEPOT_WAIT、DW_WAIT、WAIT_R，右牵出线换向停留的两处衔接严格等于零。 |
| 左端到达解体 | 原机走 R_WAIT、DW_WAIT、WAIT_DEPOT。调机带车在左牵出线单独停留、送入调车线，再经 S_Y_LEAD 返回。 |

命令 `dotnet run --project tools/ProcessAgentChecks -- --district-live` 会在新的临时站场中再次调用模型，核对进路、事件次序和时长。旅客停站、旅客不停站及自编始发是同批对照情形。
