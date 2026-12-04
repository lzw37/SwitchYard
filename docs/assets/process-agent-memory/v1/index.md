---
schema: switchyard.process-memory-index/v1
entries:
- id: proc.arrival-dwell-departure
  revision: 12
  kind: procedural
  status: active
  scope:
    level: global
  summary: 按停车段辨认端别，旅客列车停留须核对股道邻靠站台，接停发直接衔接采用严格等于。
  keywords:
  - 接车
  - 接入
  - 停留
  - 发车
  - 接停发
  - 股道
  - 停留锚
  - 左端
  - 右端
  - 左咽喉
  - 右咽喉
  - 道岔
  - 停车段
  - 停车位置
  - 旅客
  - 客车
  - 客运列车
  - 站台
  - 乘降
  path: procedural/arrival-dwell-departure.md
- id: proc.high-speed-train-process
  revision: 13
  kind: procedural
  status: active
  scope:
    level: global
  appliesTo:
    stationType: high-speed
  summary: 依据高铁站列车的停站、折返或出入段方式选择活动链，再按进出端、行别及股道名称绑定真实进路。
  keywords:
  - 高铁
  - 高速铁路
  - 通过列车
  - 停站
  - 停留
  - 不停站
  - 不停车通过
  - 始发
  - 终到
  - 折返
  - 动车段
  - 出入段
  - 上行
  - 下行
  - 到发线
  - 正线
  - 左端
  - 右端
  - 左咽喉
  - 右咽喉
  path: procedural/high-speed-train-process.md
- id: sem.event-intervals
  revision: 4
  kind: semantic
  status: active
  scope:
    level: global
  summary: 次序连接前项结束与后项开始。接停发直接衔接采用严格等于，无改编中转本务机交接采用至少间隔。
  keywords:
  - 立即
  - 随后
  - 至少
  - 恰好
  - 同时
  - 并行
  - 分钟
  - 次序
  - 严格等于
  - 停站
  - 停留
  - isExact
  - 折角
  - 开始事件
  - 结束事件
  - 无改编
  - 中转
  - 本务机
  path: semantic/event-intervals.md
- id: sem.high-speed-station-conventions
  revision: 9
  kind: semantic
  status: active
  scope:
    level: global
  appliesTo:
    stationType: high-speed
  stopoverDefaults:
    minDwellMinutes: 2
    maxDwellMinutes: 30
    minTurnaroundMinutes: 12
    maxTurnaroundMinutes: 180
    minDepotMinutes: 18
    maxDepotMinutes: 180
    trackNamePattern: '(?:(?:第\s*)?[0-9０-９]+\s*(?:号?(?:股道|道|线)|G)?|(?:到发线|股道)\s*[0-9０-９]+)(?:\s*(?:上行|下行))?'
  summary: 高铁站五种列车作业的端点关系、默认停留上下限，以及到发线、正线和上下行的进路匹配惯例。
  keywords:
  - 高铁
  - 高速铁路
  - 通过列车
  - 停站
  - 不停站
  - 不停车通过
  - 始发
  - 终到
  - 折返
  - 动车段
  - 出入段
  - 到发线
  - 正线
  - 阿拉伯数字
  - 罗马数字
  - 上行
  - 下行
  - 停留
  - 通过进路
  - 左端
  - 右端
  - 左咽喉
  - 右咽喉
  - 时长
  path: semantic/high-speed-station-conventions.md
- id: proc.district-station-process
  revision: 7
  kind: procedural
  status: active
  scope: {level: global}
  appliesTo: {stationType: district}
  summary: 按停车段编排车列与机车。无改编中转两机按最小间隔交接，摘挂点另行绑定停留锚。
  keywords: ["区段站", "四类", "四种", "五种", "各类", "全部作业", "通过", "通过旅客", "旅客列车", "客车", "停站", "停留", "不停站", "不停车", "无改编", "中转", "货物列车", "货车", "自编", "始发", "到达解体", "调机", "本务机", "机务段", "机待线", "牵出线", "调车线", "折角", "换端", "入段", "出段", "左端", "右端", "接车", "发车", "道岔", "停车段", "停车位置", "锚", "次序"]
  path: procedural/district-station-process.md
- id: sem.district-station-conventions
  revision: 6
  kind: semantic
  status: active
  scope: {level: global}
  appliesTo: {stationType: district}
  summary: 定位本务机摘挂端，显式绑定共用的到发线停留锚，按图 3-5-2 样例补齐时长。
  keywords: ["区段站", "四类", "四种", "五种", "各类", "全部作业", "通过", "通过旅客", "旅客列车", "客车", "停站", "停留", "不停站", "不停车", "无改编", "中转", "货物列车", "货车", "自编", "始发", "到达解体", "调机", "本务机", "机务段", "机待线", "牵出线", "调车线", "折角", "换端", "入段", "出段", "左端", "右端", "接车", "发车", "道岔", "停车段", "停车位置", "时长", "锚", "次序"]
  path: semantic/district-station-conventions.md
- id: ep.district-head-end-regression
  revision: 1
  kind: episodic
  status: recorded
  scope: {level: fixture, fixtureID: process-agent-checks}
  summary: 区段站端别记忆修订后，DeepSeek 在同一合成站场一次生成六份编排，三份既有失败与其余三份均通过原测试。
  keywords: ["区段站", "无改编中转", "折角", "到达解体", "车头"]
  path: episodic/district-head-end-regression.md
- id: ep.compile-regression
  revision: 1
  kind: episodic
  status: recorded
  scope:
    level: fixture
    fixtureID: process-agent-checks
  summary: 离线回放“Ⅰ道停留 8 分钟”。首次输出格式错误，经一次反馈修订后生成可行草稿，显式保存后获得模板版本 1。
  keywords:
  - 停留
  - 固定时长
  - 格式修订
  - 草稿保存
  - 回归
  path: episodic/compile-regression.md
---

# 作业编排记忆索引

上方 YAML 是给程序读取的目录。路径相对于此文件。先按作用域和使用目的筛选摘要，再打开命中的正文。变更条目时，从文件头同步索引。完整约定见[设计说明](README.md)。

| 入口 | 何时调用 |
| --- | --- |
| [接停发编排方法](procedural/arrival-dwell-departure.md) | 在本站图上识别左端和右端，按进路衔接核对接车、停留、发车活动。 |
| [事件间隔语义](semantic/event-intervals.md) | 确定次序的前项结束和后项开始，判读严格间隔、最小间隔和并行。 |
| [高铁站列车编排](procedural/high-speed-train-process.md) | 高铁站选择停站通过、不停站通过、立即折返、出入段始发或出入段终到的活动与端点。 |
| [高铁站停留和进路惯例](semantic/high-speed-station-conventions.md) | 按列车类别查默认停留区间，依股道命名、行别与段口核对候选。 |
| [区段站列车编排方法](procedural/district-station-process.md) | 编排通过旅客列车和三类货物列车。 |
| [区段站端别与换机惯例](semantic/district-station-conventions.md) | 匹配机车摘挂端与车列停留锚，判别折角和换向。 |
| [区段站车头端别在线回归](episodic/district-head-end-regression.md) | 核对右端中转、折角换端、左端到达解体的模型生成结果。 |
| [一次格式修订的回放](episodic/compile-regression.md) | 查阅 2026-11-25 合成夹具的历史生成、修订和保存事件。 |

## 离线检索示例

在仓库根目录运行以下示例。它使用 Python 和 PyYAML，只查询这份随库分发的全局种子。输出为版本引用和相对路径，可交给任意模型或程序读取。

```python
from pathlib import Path
import yaml

root = Path("docs/assets/process-agent-memory/v1")
query = "接车后停留 8 分钟，停留结束 2 分钟后发车"
station_type = None  # 与宿主保持一致：采用显式站型、本站资料或该作业适用的部署预设。
header = (root / "index.md").read_text(encoding="utf-8").split("---", 2)[1]
entries = yaml.safe_load(header)["entries"]

for kind, limit in (("procedural", 2), ("semantic", 3)):
    hits = []
    for entry in entries:
        if (entry["kind"], entry["status"], entry["scope"]["level"]) != (kind, "active", "global"):
            continue
        required_station_type = entry.get("appliesTo", {}).get("stationType")
        if required_station_type and required_station_type != station_type:
            continue
        score = sum(word in query for word in entry["keywords"])
        if score:
            hits.append((-score, entry["id"], entry))
    for _, memory_id, entry in sorted(hits, key=lambda hit: hit[:2])[:limit]:
        print(f"{memory_id}@{entry['revision']}", root / entry["path"])
```

这条描述会命中 `proc.arrival-dwell-departure@12` 和 `sem.event-intervals@4`。要复核一次经历，可直接按 `ep.compile-regression@1` 从索引定位并阅读其复跑命令。

将 `station_type` 设为 `"high-speed"`、`query` 设为“保定到邯郸方向停站列车”，即可检索到高铁专用方法和默认值。宿主如何确定本次任务的站型，见[生成接口与预设](README.md#生成接口与后续扩展)。
