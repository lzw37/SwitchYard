# 作业编排 Agent 的 Markdown 记忆库

在作业过程编排器点击 **AI 生成编排** 时，宿主检索适用的 Markdown，向所选 Agent 提供本站进路、拓扑和计算参数。内置 DeepSeek 每次都调用模型，由模型选取活动、进路、时长与次序，并在说明中列出采用的默认值。模型完成一份草稿，界面即展示该份生成结果。生成回执列出本轮检索到的记忆 ID、类别和版本。维护者可从[记忆索引](index.md)查看和编辑条目。

| 记忆 | 它回答的问题 | 本库中的实例 |
| --- | --- | --- |
| Procedural · 操作方法 | 遇到这类任务，应怎样编排、补全缺省条件并验收？ | [把接车、停留、发车编成事件图](procedural/arrival-dwell-departure.md) |
| Semantic · 领域知识 | 一个术语、字段或站场别名在什么范围内成立？ | [“立即”“至少”和“同时”的事件约束](semantic/event-intervals.md) |
| Episodic · 任务经历 | 一次具体尝试用了哪些输入、反馈和修订，最后发生了什么？ | [“Ⅰ道停留 8 分钟”的离线回放](episodic/compile-regression.md) |

这里采用 SimSkill 的三类外部记忆、先检索摘要再按需读正文、从已评估经历中提炼方法与事实。下文的站场权限、文件格式、检索预算和编排器接入口是 SwitchYard 的设计选择。[SimSkill §3.2](https://arxiv.org/html/2609.03753v3#S3.SS2) · [SimSkill §3.4](https://arxiv.org/html/2609.03753v3#S3.SS4)

## 一次调用怎么用

以车站类型尚未确定的任务为例，用户说“由左端接入Ⅰ道，接车结束立即停留，至少停 8 分钟，再由右端发车”。

1. 宿主读取已授权的站场上下文，匹配到 `proc.arrival-dwell-departure@12` 与 `sem.event-intervals@4`，把两篇正文交给提供方。
2. 程序记忆建议拆为接、停、发三个活动，语义记忆规定两处直接衔接均为“严格等于”。本例两处间隔均为 0 分钟。用户给出的停留下限是 8 分钟，通用停站上限是 30 分钟，因此草稿采用 8–30 分钟。接发车时间读取当前参数集。若接发进路都缺少作业时间，按匹配的记忆样例补齐相应活动的时长。没有适用样例时，缺失界限留空。按布置图上的左右咽喉和Ⅰ道核对接发路径。有歧义时列出候选。
3. 模型完成意图后，预览展示该意图中的时间和资源。活动与次序的 `sourceText` 仍须引用**本次描述或答复**；另行记录命中的记忆 ID 与版本。
4. 若需复现库里的演示，可单独打开 Episodic 卡片查看当时的请求及结果。本次生成仅检索 Procedural 和 Semantic。

若任务已确认属于高铁站，可以调取[高铁站作业编排方法](procedural/high-speed-train-process.md)和[列车分类、停留默认值与进路惯例](semantic/high-speed-station-conventions.md)。例如，“本站立即折返”在高铁站场景中对应同端接发，省略停留时长时可直接填写 12–180 分钟。

“保定到邯郸方向停站列车”给出了接车来向、发车去向及停站方式。应用高铁站规则时，依据当前站场中“保定”和“邯郸”的区间标记匹配端点，从可衔接的阿拉伯数字到发线中保留全部候选，并采用语义记忆的默认停留上下限。接车和发车时长分别从已选计算参数集的进路作业时间换算。这条简短请求同样发送给 DeepSeek。缺少发车进路作业时间时，模型从匹配的同类作业样例补缺失的时长界限，并在草稿说明中注明依据。草稿保留模型提交的进路。

在仓库根目录可以直接定位并读取某条方法：

```sh
rg -l '^id: proc\.arrival-dwell-departure$' docs/assets/process-agent-memory/v1/procedural
cat docs/assets/process-agent-memory/v1/procedural/arrival-dwell-departure.md
```

## 文件契约

每条记忆一个 UTF-8 Markdown 文件，开头的 YAML 保存检索元数据，正文保存方法、知识或观察。复制[方法模板](templates/procedural.md)、[知识模板](templates/semantic.md)或[经历模板](templates/episodic.md)即可新建。模板目录不参与索引。

| 字段 | 约定 |
| --- | --- |
| `schema`、`kind` | 本版为 `switchyard.process-memory/v1`。类型为 `procedural`、`semantic` 或 `episodic`。 |
| `id`、`revision` | 在同一作用域内唯一。以 `proc.`、`sem.`、`ep.` 开头；版本为从 1 起递增的整数。运行记录固定引用作用域及 `id@revision`。 |
| `scope` | `global` 用于跨站规则；`scheme` 必须带 `instanceID`、`stationSchemeID`；`fixture` 必须带 `fixtureID`。站场别名和生产任务经历默认属于具体方案。 |
| `appliesTo`（可选） | 在上述作用域内限定业务条件。例如 `stationType: high-speed` 仅匹配已明确为高铁站的任务。检索先核对此条件，再计算关键词得分。 |
| `stopoverDefaults`（语义记忆，可选） | `minDwellMinutes`、`maxDwellMinutes` 给出停站通过列车的停留范围。`minTurnaroundMinutes`、`maxTurnaroundMinutes` 给出立即折返范围，`minDepotMinutes`、`maxDepotMinutes` 给出出入段范围。`trackNamePattern` 是完整匹配真实股道名称的非回溯正则。宿主与模型均从命中条目的这个字段读取默认值。 |
| `status` | 方法与知识使用 `draft → active → retired`。任务经历封存为 `recorded`。索引默认向生成任务提供生效的方法与知识。 |
| `summary`、`keywords`、`updated` | 一句话说明适用情形，关键词取自业务用语，日期使用 ISO 8601。时间戳只记录实际采集的时间。 |
| `related`、`sources` | 前者用于导航，不代表某次实际使用。后者给出可核验依据，如仓库根相对路径、规范 URL 或带版本的模板与记忆标识。依赖其他作用域时写全作用域。 |

方法正文写触发条件、输入、步骤、缺省值、验收。语义正文写可检验的命题、适用边界、正反例、来源。经历正文按发生顺序写当次请求、尝试、证据及最终处置。为了按结果查询，经历附 `outcome`，分别记录可行性、是否采用、正式保存结果。`memoryUses` 存当次实际装入的记忆版本；`[]` 表示明确未使用，`null` 表示未采集。

建议 `outcome.adoption` 取 `adopted / discarded / unobserved`，`outcome.persistence` 取 `saved / failed / unobserved`。缺参数导致的 `unknown` 可以支持一条“需要哪些数据”的知识，但无法证明该编排可行。生产经历按项目的留存期限保存必要的原文或脱敏摘要；归档前过滤认证头、模型密钥和数据库连接串。

## 存放和检索

- **共享种子。** 本目录可与代码一同版本管理，包含通用方法、通用知识和合成夹具。索引是从条目头部重建的目录；Markdown 条目保存正文和版本。
- **真实业务。** 建议在服务端单独设置可写的 `MemoryRoot`。每个实例和方案有自己的目录，例如 `schemes/<instance-key>/<scheme-key>/{procedural,semantic,episodic}/`，经历可再按年月分目录。由宿主将已授权的实例和方案映射为目录键。原始需求、草稿采用的默认值及内部站名存放在该私有目录。读取摘要、正文和通过关联追溯来源时都沿用宿主的访问权限。
- **运行时查询。** 构建和发布会把本库的方法与知识复制到服务输出目录的 `ProcessAgentMemory/{procedural,semantic}`。每次生成从卡片的 YAML 头部检索已启用、全局适用且符合站型的条目。按描述与补充答复命中的不同关键词数降序排列，同分按 ID 排列。最多装入 2 条 Procedural、3 条 Semantic，正文合计最多 6000 个 UTF-16 字符，放不下的条目整条跳过。零命中时继续使用当前站场生成。新增规则时同步维护供人浏览的索引，重新构建或发布可更新服务中的副本。
- **有效性。** “Ⅰ道对应某进路”这类站场知识，应注明进路 ID、适用方案、依据和核对时的 `contextVersion`。站场变化后用当前目录重验。已删除的进路、被撤回共享的范例及依赖它的知识退出生成检索。带有适用业务条件的范例时长可作为相应活动的默认值。仅演示字段写法或记录单次用户指定值的数字须保留其原有适用范围。相互矛盾的别名保留来源，并在诊断中标明冲突。

## 经历写回与长期记忆维护的后续设计

| 时机 | 宿主记录与处理 |
| --- | --- |
| 首次生成或外部意图首次预览 | 分配 `episodeID`。记录提供方、作用域、参数集、站场版本、输入与实际命中的记忆。外部意图缺少原文或模型尝试轨迹时，明确标记“未采集”。 |
| 用户编辑、编译或复核 | 同一次工作沿用 `episodeID`，为每个事件分配 `eventID`，重试时去重。保留失败诊断、修订内容和成功见证。可行性使用宿主原值 `feasible / infeasible / invalid / unknown`，尚未检测时记为 `null`。 |
| 用户采用、修改、保存或放弃 | 采用记作独立事件，编辑可保留变更摘要。只有实际保存成功才填写正式模板 ID 和 revision。用户未保存或最终动作不可观察时，保留对应状态。 |
| 提炼和维护 | 有可重复的方法时拟一条 Procedural；有权威依据或能核验的术语事实时拟一条 Semantic。先查重，已有条目则提出新修订，并链接证据。失败经历同样可支持一条适用边界。业务人员确认或维护者以领域契约、夹具验收后再发布。取消共享或规则变更时，沿来源链接撤回或复核相关条目。 |

例如，2026-11-25 的回放记录了一次历史格式修订，当前协议将格式错误直接返回给用户。这条合成请求单独指定了 8 分钟停留。若要发布本站固定时长，应另有本站适用的业务依据。

历史按修订保存。建议宿主在同一作用域内使用预期版本检查、文件锁及临时文件原子替换；先保存不可变历史版本，再发布当前条目，最后重建索引。经历可在运行中按事件追加并去重，在结束时封存；后续纠错追加勘误。回放读取固定版本。资料撤回时同时更新索引和检索缓存。测试模式冻结方法与语义库，单独保留测试经历。

## 生成接口与后续扩展

`GenerateDraft` 在授权和站场版本检查通过后检索。可选字段 `stationType` 支持 `high-speed`、`district`（区段站）或 `other`，显式选择优先。省略时，宿主参考用户对本站的明确说明及当前方案布局的 `metadata.stationType`。内置 DeepSeek 对“A到B方向停站列车”这类请求另支持部署预设 `OperationProcessAgent:NamedStopoverStationType`。命名方向停站请求在站型和预设均省略时按 `high-speed` 规则生成，回执注明该假设。

所有注册的 .NET 提供方均可读取 `ProcessAgentContext.Memories` 中的 `{id, revision, kind, body}`；带有停站与折返规则的语义记忆另含 `stopoverDefaults`。DeepSeek 在每次生成时接收这些条目、本站进路和经用户勾选的参考模板。一批作业共享一次模型生成请求。

生成回执中的 `agentID` 和 `generationAttempts` 记录生成提供方及调用尝试次数。`memoryUses` 记录本轮宿主实际装入的 `{id, revision, kind}`。例如只说“通过列车”时，草稿按停站通过生成，假设说明中注明这项选择。站场版本仍由站场数据决定。独立调用 `CompileAgentDraft` 时，宿主仅编译传入的意图，该请求的 `memoryUses` 为空。点击“采用为新草稿”将本次所有作业保存到当前方案，无论当前查看哪一份。[编排 API](../../../zh-CN/10-api-data-reference.md#process-agent-v1)

若后续扩展到私有站场记忆和经历写回，可在上述生成接口之外增加以下操作。

| 建议操作 | 输入与输出 |
| --- | --- |
| `Retrieve` | 传入已授权作用域、用户描述、站场上下文和预算，返回有序的 `{scope, id, revision, kind, summary}`。 |
| `Read` | 按作用域和确切版本加载正文与来源。宿主将实际装入的条目组成 `memoryBundle`，可保留文件内容摘要用于回放。 |
| `RecordEvent` | 接收 `episodeID`、`eventID` 与生成、编译、采用或保存结果，更新该次经历。由掌握实际结果的宿主或编辑器提交。 |
| `ProposeRevision / PublishRevision` | 从证据提出候选修订、检查来源和反例。发布时检查权限与预期版本，并更新索引。 |

在经历写回设计中，编译、采用与保存之间应传递独立的 `episodeID`。草稿对象 ID 会在复编时重新分配，适合作为单个草稿内的引用。

## 验收

区段站使用[图 3-5-2 的来源记录](sources/district-station-figure-3-5-2.md)。运行 `dotnet run --project tools/ProcessAgentChecks -- --district` 验证区段站记忆检索和模型请求；将参数换为 `--district-live` 可使用配置好的 DeepSeek 在合成站场中实际生成。合成站场额外提供通过进路，以覆盖旅客不停站情形。

在仓库根目录运行 `dotnet run --project tools/ProcessAgentChecks` 可离线回归。配置好服务端 DeepSeek 后，运行 `dotnet run --project tools/ProcessAgentChecks -- --five-live` 可用同一合成站场和真实模型复核。五种情形均检查活动间的结束到开始约束、停留上下限、进路候选、记忆版本和求解器实际选用的进路。夹具提供了同端不同行别、同向不同股道及独立动车段进出口。[验证用例](../../../../tools/ProcessAgentChecks/HighSpeedMemoryChecks.cs)

| 合成站的请求 | 预期进路顺序 | 停留范围（分钟） |
| --- | --- | --- |
| 左端上行接入，停站后由右端继续上行 | R01 接车 → R07 在 3 道停留 → R04 发车 | 2–30 |
| 由右端向左端下行，不停站 | R09 经Ⅰ道贯通 | 无停留活动 |
| 左端上行接入，立即折返，由左端下行发出 | R01 接车 → R07 在 3 道停留 → R05 发车 | 12–180 |
| 动车段出段始发，由右端上行发出 | R03 从段口接车 → R07 在 3 道停留 → R04 发车 | 18–180 |
| 右端下行终到，随后回段 | R02 接车 → R07 在 3 道停留 → R06 经段口发车 | 18–180 |

这五条请求都将接发或通过作业的时长明确给为 3 分钟，留给 Agent 从记忆确定的时长只有停留上下限。表内的进路 ID 仅用于复现此测试站的结果。要单独复核某项，可运行 `dotnet run --project tools/ProcessAgentChecks -- --live --case 立即折返`。

1. 给定“接车后停留 8 分钟，停留结束 2 分钟后发车”，查询应选中接停发方法与事件间隔语义。两条次序都应为“严格等于”，间隔依次为 0、2 分钟，停留时长为 8 分钟。
2. 在另一站场使用同名“Ⅰ道”，以及撤回一份已共享的范例，验证两次查询都无法使用已越界或失效的数据。
3. [重跑测试经历](episodic/compile-regression.md)，验证固定意图、夹具和参数下的活动类型、进路、时间关系与可行性结论。改变生成的临时 ID、耗时或等价排布应保持回放结果一致。
4. 用相同的留出描述、站场、模型及预算，对比无记忆、仅 Procedural、仅 Semantic、两者都开。以人工对照的意图正确率、无依据的资源绑定数、采用的默认项、修订次数及 token 消耗评估各组合。Episodic 留作审计，测试用例退出生成检索，效果由实测确定。
