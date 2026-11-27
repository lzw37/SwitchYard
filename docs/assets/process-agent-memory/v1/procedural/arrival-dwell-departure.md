---
schema: switchyard.process-memory/v1
id: proc.arrival-dwell-departure
kind: procedural
revision: 9
status: active
scope: {level: global}
summary: 按本站布置图识别左右咽喉，匹配接停发进路，并将两条直接衔接的次序设为严格等于。
keywords: ["接车", "接入", "停留", "发车", "接停发", "股道", "停留锚", "左端", "右端", "左咽喉", "右咽喉"]
related: ["sem.event-intervals"]
sources:
  - "docs/assets/process-agent-memory/v1/sources/high-speed-station-conventions-2026-11-26.md"
  - "SwitchYard.WebApi/SwitchYard.Service/Services/ProcessAgentCompiler.cs"
  - "SwitchYard.WebApi/SwitchYard.Service/Services/OperationProcessDwellingAnchors.cs"
  - "docs/zh-CN/10-api-data-reference.md"
  - "tools/ProcessAgentChecks/Program.cs"
updated: '2026-11-26'
---

# 编排一列车的接车、停留和发车

适用于用户明确描述进站、站内停留和随后发车的过程。若描述为“不停车通过”，应匹配当前方案的 `Through` 进路。

## 判读图上的端别

接车、发车、通过均按本站布置图称“左端”“右端”，咽喉相应称“左咽喉”“右咽喉”。先沿候选进路辨认所接股道、咽喉与站外端点，再比较对应端点在图上的横坐标 `layout.nodes[].x`，较小的一侧在左。接车核对进站起端，发车核对出站终端，通过核对两端和行进顺序。局部一段线路的走向、经纬度、里程或实测横坐标 `actualX` 都不能单独确定图面端别。

行别由本站线路或进路标识另行核对。“左端上行接入”同时要求图面左端和上行接车进路。只有用户明确给出东、西等地理方位，且本站资料能确认对应端点时，才按该方位匹配。同侧多条进路符合要求时保留实际候选。图面证据不足或要求冲突时，草稿用诊断说明未绑定的端点。

## 操作步骤

1. 读取当前实例和站场方案的 `AgentContext`，保留 `contextVersion` 及参数集 ID。按原文标出方向、股道、时长、衔接方式；每项活动和次序各自保留一段实际原文作为 `sourceText`。
2. 建立三个本地活动键 `arrive`、`dwell`、`depart`，类型依次为 `Arrival`、`Dwelling`、`Departure`。填写相对分钟。普通停留默认 2–30 分钟，有适用的折返或出入段记忆时取该情形的范围。“至少停 8 分钟”采用 8–30 分钟。“至少停 35 分钟”采用 35–35 分钟。接发时长取用户明确给出的界限，缺省的界限从候选进路已有作业时间换算。若都缺少作业时间，保留明确界限，其余留空并说明缺项。
3. 根据 `catalog.routes` 的类型、方向和 `layout` 中的拓扑匹配各个活动的 `routeIDs`。同名股道分属不同站场区域时，保留与本次方向、股道、相邻活动都相容的实际候选。用户允许多条进路时保留候选集合。停留填写停留进路 ID；股道的物理线路 ID 仅用于定位。
4. 将 `arrive.end → dwell.start` 和 `dwell.end → depart.start` 均设为“严格等于”（`isExact = true`），间隔默认 0 分钟。模型一次提交编排，程序按生成结果展示。

## 套用示例

> 从左端接入Ⅰ道，接车用 4 至 6 分钟。停留 8 至 12 分钟，停留结束 2 分钟后由右端发车，发车用 3 至 5 分钟。

三个活动时长依次为 4–6、8–12、3–5 分钟。接车结束即开始停留，间隔严格等于 0 分钟。发车开始时刻比停留结束晚 2 分钟，间隔严格等于 2 分钟。核对本站从左咽喉接入Ⅰ道、从Ⅰ道经右咽喉发出的进路。

事件字段的判读见[事件间隔的语义](../semantic/event-intervals.md)。
