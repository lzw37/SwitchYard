---
schema: switchyard.process-memory/v1
id: proc.arrival-dwell-departure
kind: procedural
revision: 12
status: active
scope: {level: global}
summary: 按停车段辨认端别，旅客列车停留须核对股道邻靠站台，接停发直接衔接采用严格等于。
keywords: ["接车", "接入", "停留", "发车", "接停发", "股道", "停留锚", "左端", "右端", "左咽喉", "右咽喉", "道岔", "停车段", "停车位置", "旅客", "客车", "客运列车", "站台", "乘降"]
related: ["sem.event-intervals"]
sources:
  - "docs/assets/process-agent-memory/v1/sources/high-speed-station-conventions-2026-11-26.md"
  - "SwitchYard.WebApi/SwitchYard.Service/Services/ProcessAgentCompiler.cs"
  - "SwitchYard.WebApi/SwitchYard.Service/Services/OperationProcessDwellingAnchors.cs"
  - "docs/zh-CN/10-api-data-reference.md"
  - "tools/ProcessAgentChecks/Program.cs"
updated: '2026-11-29'
---

# 编排一列车的接车、停留和发车

任何站型，旅客列车停留或停站时，只选邻靠站台的股道。按停留进路定位停车段，对照 layout.platforms 矩形和股道节点坐标：停车段紧邻站台边、沿边有重叠，中间没有其他股道。岛式站台两侧分别判定。结合股道、方向和接发进路筛选。仅凭股道编号无法认定邻靠；无可确认的候选时保留停留活动，routeIDs 留空并说明原因。货车、单机停留不要求邻台；不停站通过匹配 Through 进路。

## 判读图上的端别

判列车从本站哪端接发，查接车进路的站外起端、发车进路的站外终端；通过进路查两端及先后。判机车位于哪端，以本次停车股道为参照。用停留进路定位实际停车段，由两端节点的图面横坐标 `layout.nodes[].x` 标记左、右，再沿有序进路追踪道岔分支接入、离开该段的侧别。每条候选停车段分别判读；全站图形中点和道岔自身坐标都不能代替停车段的端点。

行别由本站线路或进路标识另行核对。“左端上行接入”同时要求图面左端和上行接车进路。只有用户明确给出东、西等地理方位，且本站资料能确认对应端点时，才按该方位匹配。同侧多条进路符合要求时保留实际候选。图面证据不足或要求冲突时，草稿用诊断说明未绑定的端点。

## 操作步骤

1. 读取本站 AgentContext，保留 contextVersion 和参数集 ID。提取方向、股道、时长和衔接方式，各活动和次序的 sourceText 填实际原文。
2. 建立 `arrive`、`dwell`、`depart` 三个活动，类型为 `Arrival`、`Dwelling`、`Departure`。普通旅客停站默认 2–30 分钟，其他情形查相应类别的记忆。“至少停 8 分钟”取 8–30，“至少停 35 分钟”取 35–35。保留给定界限，接发先用本批进路时间换算分钟。仍缺的界限按记忆中同类作业、同阶段的样例补齐，注明来源；没有适用依据时留空。
3. 按 catalog.routes 的类型、方向和 layout 拓扑匹配 routeIDs。同名股道按场区、方向及相邻活动区分，允许多选时保留相容候选。停留填进路 ID，物理线路 ID 用于定位。
4. 将 `arrive.end → dwell.start` 和 `dwell.end → depart.start` 均设为“严格等于”（`isExact = true`），间隔默认 0 分钟。模型一次提交编排，程序按生成结果展示。

## 套用示例

> 从左端接入Ⅰ道，接车用 4 至 6 分钟。停留 8 至 12 分钟，停留结束 2 分钟后由右端发车，发车用 3 至 5 分钟。

时长依次为 4–6、8–12、3–5 分钟，接停和停发的间隔分别严格等于 0 和 2 分钟。匹配左接Ⅰ道、Ⅰ道右发的进路。

事件字段的判读见[事件间隔的语义](../semantic/event-intervals.md)。
