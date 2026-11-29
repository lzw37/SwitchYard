---
schema: switchyard.process-memory/v1
id: sem.high-speed-station-conventions
kind: semantic
revision: 9
status: active
scope: {level: global}
appliesTo: {stationType: high-speed}
stopoverDefaults:
  minDwellMinutes: 2
  maxDwellMinutes: 30
  minTurnaroundMinutes: 12
  maxTurnaroundMinutes: 180
  minDepotMinutes: 18
  maxDepotMinutes: 180
  trackNamePattern: '(?:(?:第\s*)?[0-9０-９]+\s*(?:号?(?:股道|道|线)|G)?|(?:到发线|股道)\s*[0-9０-９]+)(?:\s*(?:上行|下行))?'
summary: 高铁站五种列车作业的端点关系、默认停留上下限，以及到发线、正线和上下行的进路匹配惯例。
keywords: ["高铁", "高速铁路", "通过列车", "停站", "不停站", "不停车通过", "始发", "终到", "折返", "动车段", "出入段", "到发线", "正线", "阿拉伯数字", "罗马数字", "上行", "下行", "停留", "通过进路", "左端", "右端", "左咽喉", "右咽喉", "时长"]
related: ["proc.high-speed-train-process", "sem.event-intervals"]
sources: ["docs/assets/process-agent-memory/v1/sources/high-speed-station-conventions-2026-11-26.md"]
updated: '2026-11-29'
---

# 高铁站的列车分类、停留时长和进路匹配

适用于当前任务已确认是高铁站的情形。下表的默认值来自[用户提供的编排惯例](../sources/high-speed-station-conventions-2026-11-26.md)，仅用于用户未另行指定的停留作业，单位为分钟。

| 列车大类 | 情形 | 活动顺序 | 接发端点关系 | 默认停留 minDuration | 默认停留 maxDuration |
| --- | --- | --- | --- | ---: | ---: |
| 通过列车 | 停站通过 | 接车 → 停留 → 发车 | 一端接入，另一端发出 | `stopoverDefaults.minDwellMinutes` | `stopoverDefaults.maxDwellMinutes` |
| 通过列车 | 不停站通过 | 通过 | 通过进路贯通两端 | — | — |
| 始发终到列车 | 立即折返 | 接车 → 停留 → 发车 | 由同一端接入和发出 | `stopoverDefaults.minTurnaroundMinutes` | `stopoverDefaults.maxTurnaroundMinutes` |
| 始发终到列车 | 出入段始发 | 接车 → 停留 → 发车 | 接车从衔接动车段的入口接入，再向运行线路发出 | `stopoverDefaults.minDepotMinutes` | `stopoverDefaults.maxDepotMinutes` |
| 始发终到列车 | 出入段终到 | 接车 → 停留 → 发车 | 从运行线路接入，发车经衔接动车段的出口离开 | `stopoverDefaults.minDepotMinutes` | `stopoverDefaults.maxDepotMinutes` |

“A到B方向停站列车”表示从 A 方向接入，在本站停留后向 B 方向发出。各类停留的默认上下限与股道名称匹配式在本条目的 `stopoverDefaults` 中。接发或通过作业省略时长时，取该活动全部候选进路中已配置作业秒数的最小、最大值，各除以 60 得到分钟范围。所有候选均缺作业时间时，只补缺失的时长边界，使用记忆中适用的同类移动作业样例并注明来源；无匹配样例时留空。“不停站通过”只建一个 `Through` 活动。“立即折返”保留停留活动，两条直接衔接均为严格等于。仅给出统称“始发终到”且没有段口信息时，默认按立即折返、同端接发并标注假设。

明确的时长优先。例如“停站 45 分钟”填写 45–45。用户只给下限时，取该下限与默认上限的较大值作为上限；只给上限时，取该上限与默认下限的较小值作为下限。例如停站通过“至少停 35 分钟”得到 35–35 分钟，“最多停 1 分钟”得到 1–1 分钟。

## 股道与方向

- **左端和右端。** 端别以当前布置图为准，左端对应图面左侧咽喉，右端对应右侧咽喉。图的朝向可以变化，左右与地理东、西以及铁路上、下行都没有固定对应关系。用户明确给出地理方位时，需有本站的地理标注或已确认的对应说明。端别与行别对应不清时，仅保留有依据的候选，并标明未验证的约束。

- **停留股道。** 未明确指定股道时，`Dwelling` 只匹配阿拉伯数字命名的到发线，如“3道”“4道”。即使正线能衔接接发进路，也应剔除“Ⅰ道”“Ⅱ道”等罗马数字股道。已指定停留股道时按指定值匹配。
- **不停站通过进路。** 未指定股道时，从罗马数字命名的正线匹配 `Through` 进路，如“Ⅰ道”“Ⅱ道”（也可能写作“I道”“II道”）。判读对象是进路实际经过的股道名；信号机、进路编号中出现数字不能据此认定股道。停站通过列车的停留股道仍按上一条匹配。
- **上行和下行。** 描述给出行别时，按其修饰的接车或发车活动筛选对应进路。例如，“上行接入、下行发出”分别约束接车与发车。行别与车站两端的对应关系取自本站线路、进路或已确认的站场说明。同端折返只确定车站端别；不能据此推定两段作业的行别。若名称、拓扑或方向依据不足以确定候选，草稿标明未绑定的进路。

例如，高铁站一列立即折返列车明确“在Ⅱ道停留 15 分钟”。应先在Ⅱ道核对可用停留进路，并填 15–15 分钟；明确要求优先于股道和时长默认值。只说“高铁站通过列车”时，按停站通过生成，并在假设中注明停站方式使用了默认值。具体生成顺序见[高铁列车编排步骤](../procedural/high-speed-train-process.md)。
