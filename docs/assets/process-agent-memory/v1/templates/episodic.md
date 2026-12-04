---
schema: switchyard.process-memory/v1
id: ep.replace-me
kind: episodic
revision: 1
status: recorded
scope: {level: scheme, instanceID: "<实例 ID>", stationSchemeID: "<方案 ID>"}
summary: "<这次任务的请求、关键尝试和实际结果>"
keywords: []
related: []
sources: []
updated: "<YYYY-MM-DD>"
episodeID: "<宿主关联 ID>"
memoryUses: null
outcome: {feasibility: null, adoption: unobserved, persistence: unobserved}
---

# 一次编排经历

## 请求与环境

记录获准留存的描述、采用的默认值、提供方/模型版本、参数集、`contextVersion` 和可回放的快照或夹具引用。有记忆追踪时，将实际读入的条目按作用域、ID 和版本填写到 `memoryUses`。

## 尝试与证据

| 事件 ID | 动作或输入变化 | 宿主观察、诊断或见证 |
| --- | --- | --- |
| <首次尝试> | <收到的意图或修订> | <实际观察> |

## 处置与回放

分别记下是否可行、是否采用、用户修改以及是否正式保存。保存成功时写模板 ID 和版本。没有观察到的动作保持 `unobserved`；仅在有实际记录时填时间戳。

写明可重放的输入或命令、预期的约束与验证结论、复现的限制。可提炼的候选方法或知识放入单独的草稿，并在该草稿中反向引用这条经历。
