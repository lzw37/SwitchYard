# 独立车站作业计划图形控件接入

[文档目录](README.md) · [English](../en/13-operation-plan-integration.md) · [前端开发与站场接入](09-development-integration.md)

本文核对至 2026-11-13，描述 `@switchyard/operation-plan` `0.1.0-alpha.1` 的前端复用边界和接入契约。命令是验证入口，不代表特定环境已经执行通过。

## 1. 模块边界

`SwitchYard.OperationPlan/frontend` 仿照独立站场布局包组织，提供以下入口：

| 入口 | 内容 |
| --- | --- |
| `@switchyard/operation-plan` | `StationPlanView`（作业计划大表）、`TrackOccupancyGantt`（资源占用图）、翻译工具及公共导出 |
| `@switchyard/operation-plan/core` | 计划几何、时刻与股道编辑、对齐、停留、冲突检测、Gantt 几何、类型和 SVG 快照工具 |
| `@switchyard/operation-plan/style.css` | 两个组件的打包样式，宿主显式导入 |

包不读取 Axios、Pinia、路由、用户令牌或 SwitchYard 数据库，不请求业务接口。`OperationPlan.vue` 继续作为 SwitchYard 宿主，负责计划选择、CRUD、过程生成、图表配置、加载保存和分析。复用图形不要求复用这些页面或后端。

`/core` 不载入 Vue 组件；纯计算函数可脱离界面使用。SVG 快照函数需要已渲染的浏览器 DOM，不能在无 DOM 的服务端直接执行。SVG 输出类型 `ReportFigure` 包含 `svg`、`width`、`height`、`caption`，后续文件下载、Word/PDF 组装由宿主处理。

## 2. 安装与样式

peer dependencies 为 Vue `>=3.5.0 <4`、Element Plus `>=2.10.0 <3`、`@element-plus/icons-vue` `>=2.3.0 <3`。组件内部显式导入 Element Plus 组件，无需 `app.use(ElementPlus)` 或 `vue-i18n` 插件；仍需加载 Element Plus 基础 CSS。

跨项目推荐安装固定 `.tgz`。在准备好依赖的目标 Vue 项目中执行：

```powershell
npm install vue@^3.5 element-plus@^2.10 @element-plus/icons-vue@^2.3
npm install ./vendor/switchyard-operation-plan-0.1.0-alpha.1.tgz
```

完全离线环境需提前准备这些依赖及目标项目所需的完整 npm 缓存或内网源。`.tgz` 不包含 peer dependencies，不能仅复制一个包就替代全部依赖。已有完整缓存时，安装命令可增加 `--offline`。

在 Vite 配置中使用 `resolve.dedupe: ['vue', 'element-plus', '@element-plus/icons-vue']`，并在应用入口或使用组件的模块显式导入：

```ts
import 'element-plus/dist/index.css'
import '@switchyard/operation-plan/style.css'
```

## 3. 可运行的最小宿主

将下列内容保存为已安装 Vue、Element Plus 和本包的 Vite 项目 `src/App.vue`。示例无需业务服务或全局组件注册，同时显示大表与资源占用图；默认只读。取消只读后，大表拖动时刻只修改内存，刷新页面即丢失。资源占用图在这个示例中保持展示模式。

```vue
<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  StationPlanView, TrackOccupancyGantt, createOperationPlanTranslator,
} from '@switchyard/operation-plan'
import {
  buildStationPlanTrains, editStationPlanSegment,
  type StationPlanAxisRow, type StationPlanEditMovement,
  type StationPlanSegmentEdit, type TrackOccupancyGanttRow,
} from '@switchyard/operation-plan/core'
import 'element-plus/dist/index.css'
import '@switchyard/operation-plan/style.css'

const translate = createOperationPlanTranslator('zh')
const readOnly = ref(true)
const busy = ref(false)
const status = ref('仅在内存中演示')
const rows: StationPlanAxisRow[] = [
  { key: 'node:A', sourceID: 'A', label: '入口 A', kind: 'node' },
  { key: 'node:B', sourceID: 'B', label: '股道 B', kind: 'node' },
]
const movements = ref<StationPlanEditMovement[]>([{
  trainID: 'T1', movementID: 'M1', name: '接车', routeID: '',
  startNodeID: 'A', endNodeID: 'B', startMinutes: 480,
  endMinutes: 490, sortOrder: 0,
}])
const trains = computed(() => buildStationPlanTrains(
  [{ id: 'T1', label: 'G101', color: '#2876c8', trainType: '旅客' }],
  movements.value, [],
))
const ganttRows = computed<TrackOccupancyGanttRow[]>(() => [{
  key: 'C1', label: '区段 C1', kind: 'cell',
  blocks: movements.value.map(movement => ({
    key: movement.movementID, trainID: movement.trainID,
    left: (movement.startMinutes - 480) * 10,
    width: (movement.endMinutes - movement.startMinutes) * 10,
    label: 'G101', color: '#2876c8',
  })),
}])
const ticks = [
  { key: '08:00', left: 0, label: '08:00', major: true },
  { key: '08:30', left: 300, label: '08:30', major: true },
  { key: '09:00', left: 600, label: '09:00', major: true },
]
async function onEdit(edit: StationPlanSegmentEdit) {
  if (readOnly.value || busy.value) return
  const train = trains.value.find(item => item.id === edit.trainID)
  if (!train) return
  busy.value = true
  try {
    const changed = editStationPlanSegment(train, edit, movements.value, [])
    // 内存提交点；真实宿主在此等待持久化成功，再应用服务端返回值。
    movements.value = movements.value.map(original => changed.find(item =>
      item.trainID === original.trainID && item.movementID === original.movementID,
    ) ?? original)
    status.value = '时刻已更新到内存'
  } catch (error) {
    status.value = error instanceof Error ? error.message : String(error)
  } finally { busy.value = false }
}
</script>

<template>
  <main>
    <label><input v-model="readOnly" type="checkbox">只读</label>
    <p role="status">{{ status }}</p>
    <section class="chart-host">
      <StationPlanView :rows="rows" :trains="trains" :movements="movements"
        :translate="translate" :start-minutes="480" :end-minutes="540"
        :editable="!readOnly && !busy" :refresh-disabled="true"
        @edit="onEdit" />
    </section>
    <section class="chart-host">
      <TrackOccupancyGantt :rows="ganttRows" :ticks="ticks" :timeline-width="600"
        :translate="translate" :editable="false" :refresh-disabled="true"
        cell-axis-label="区段" time-axis-label="时间" />
    </section>
  </main>
</template>

<style scoped>
main { padding: 16px; }
.chart-host { height: 360px; min-width: 0; min-height: 0; margin: 16px 0; }
</style>
```

大表的时间单位是分钟，可用小数表示秒；ID 全程使用字符串。资源占用图的 `left`、`width`、`timelineWidth` 和 `ticks.left` 是未缩放的像素坐标，须由宿主选择统一的时间原点与像素/分钟比例。`v-model:scale-x/y` 再应用显示缩放，不应重复乘入输入坐标。

## 4. 组件契约

### 4.1 StationPlanView

必填 `rows: StationPlanAxisRow[]`、`trains: StationPlanTrain[]`。可选 `tracks`、`movements`、`routes`、`dwellingMovementIDs` 支持股道编辑与停留操作；`conflictMarkers` 和 `movementConflicts` 展示冲突；`pickMode`、`draftPoints` 支持点选新计划；`startMinutes`、`endMinutes` 指定时间范围。其他界面参数为 `loading`、`refreshDisabled`、`emptyText`、`selectionScope`、`editable`、`readOnlyTrainIDs`、`undoCount`、`redoCount` 和 `translate`。

- 双向绑定：`v-model:scale-x`、`v-model:scale-y`。
- 事件：`refresh`、`edit`、`align`、`track-edit`、`dwelling-edit`、`point-pick`、`pick-cancel`、`undo`、`redo`、`selection-change`。
- `actions` 插槽供宿主加入自己的工具栏动作。
- ref 方法：`fitToViewport()`、`getReportViewState()`、异步 `applyReportViewState(state)`、`exportReportFigure(caption, labels?)`，以及 `viewport` 引用。

`editable` 默认 `true`。只读宿主须显式设为 `false`，关闭 `pickMode`，并禁止自己的写入动作。`readOnlyTrainIDs` 只限制指定列车。选择、显示缩放和图形导出仍可使用。`selectionScope` 用于切换计划时清理选择；宿主也可按项目和计划设置组件 key。

### 4.2 TrackOccupancyGantt

必填 `rows: TrackOccupancyGanttRow[]`、`ticks: TrackOccupancyGanttTick[]`、`timelineWidth: number`。可选 `playheadLeft`、`highlightedRowKey`、`trainSelection` 控制游标、目标行和列车选择；`cellAxisLabel`、`timeAxisLabel`、`startHandleLabel`、`endHandleLabel`、`emptyText`、`translate` 控制文本；`editable`、`disabled`、`controlsDisabled`、`refreshDisabled`、`refreshLoading` 控制交互。

- 双向绑定：`scaleX`、`scaleY`、`autoFit`、`selectedTrainIds`，模板使用 `v-model:scale-x` 等。
- 事件：`drag-start`（含原始 `PointerEvent`、`rowKey`、`blockKey`、`mode`）、`refresh`、`viewport-scroll`。
- `actions` 插槽供宿主加入动作。
- ref 方法：`fitToViewport()`、`hitTestRow(clientX, clientY, allowedRowKeys?)`、`getReportViewState()`、异步 `applyReportViewState(state)`、`exportReportFigure(caption, labels?)`，以及 `viewport` 引用。

`editable` 默认 `false`。启用编辑还需对应 block 的 `editable`、抓手与 `disabled` 等条件允许。组件发出拖动开始事件，后续 pointermove/up/cancel、预览、约束校验、提交及失败恢复由宿主实现；`viewport-scroll` 可用于拖动期间重新计算坐标。`controlsDisabled` 限制工具栏/交互，不替代宿主写入授权。

## 5. 编辑、持久化和翻译

`editStationPlanSegment`、`editStationPlanTrack`、`alignStationPlanEvents`、`editStationPlanDwelling` 等 `/core` 函数计算候选修改，不写入数据库。宿主收到事件后，校验当前作用域与权限，计算变更，按其存储方式原子保存，再用成功响应替换本地数据；失败时保留原数据。异步请求应识别作用域切换及过期响应。撤销/重做数量和执行结果也由宿主管理，服务端仍需独立检查权限和并发。

大表通过事件报告编辑意图；资源图提供拖动起点。`adjustOperationPlanGanttWindow` 可计算时间窗口，`planOperationPlanTrackEdit` 可复用股道联动规则，均不代替宿主的持久化逻辑。只读时应同时关闭组件编辑与宿主写入回调。包没有强制性的 Gateway 或共享后端。

默认文本为中文。英文使用 `createOperationPlanTranslator('en')`；也可传入 `(key, parameters?) => string` 类型的 `translate`，复用宿主 i18n。包导出 `operationPlanMessages` 及 `OperationPlanTranslate` 类型。切换语言时替换翻译函数或让回调读取宿主响应式 locale。数据名称、轴名称和自定义插槽文本由宿主翻译。

## 6. 源码开发、构建和离线发布

仓库内主工程使用 `file:../SwitchYard.OperationPlan/frontend`，Vite/TypeScript 将主入口和 `/core` 映射到共享源码，保持目录相邻。宿主原位置的兼容入口直接导出共享组件，保留其 props、事件、插槽及 ref 方法；调用者显式传入 `:translate="t"` 接入宿主翻译。核心实现维护在新包中，新项目通过发布包接入，无需复制这些兼容入口。

在 `SwitchYard.OperationPlan/frontend` 目录执行：

```powershell
npm install
npm run build
npm run test:contract
npm test
npm pack
```

新包源码未附带独立 lockfile，因此首次安装使用 `npm install`。先构建再运行测试，包测试会读取 `dist`。`npm pack` 默认将 `switchyard-operation-plan-0.1.0-alpha.1.tgz` 输出到当前目录；仓库交付制品可用 `npm pack --pack-destination ../../artifacts` 集中到根目录 `artifacts/`。在目标宿主安装该实际产物后再做类型检查和生产构建。记录包版本与 SHA-256，并提交宿主 lockfile。`test:contract` 检查公共 TypeScript 接入契约；命令存在不等于已经通过。

资源图、大表和报告渲染共用新包；修改共享实现后应验证独立包和主工程。重点检查无 i18n 插件挂载、中英文、空数据、隐藏后显示、自适应、选取、拖动取消、只读、SVG 导出及页面卸载清理。

## 7. 接入排错

| 现象 | 检查 |
| --- | --- |
| 空白、零高度或无法自适应 | 宿主容器的显式高度、flex 子项的 `min-height:0`、是否处于隐藏标签页 |
| 缺少样式 | 是否同时导入 Element Plus 基础 CSS 与本包 `style.css` |
| 文字仍为中文 | 是否传入英文翻译函数；轴名称与数据名称是否由宿主更新 |
| 拖动后恢复旧位置 | 大表需要宿主应用事件变更，资源图需要宿主处理完整拖动；组件不自动保存 |
| 保存后显示另一计划的数据 | 宿主需要作用域版本检查，忽略过期请求响应 |
| Vue ref 或组件状态异常 | 检查 peer 版本与 `resolve.dedupe`，避免重复 Vue 实例 |

源代码参考：[组件与公共入口目录](../../SwitchYard.OperationPlan/frontend/src/)、[大表算法](../../SwitchYard.OperationPlan/frontend/src/components/stationPlanView.ts)、[Gantt 数据类型](../../SwitchYard.OperationPlan/frontend/src/components/trackOccupancyGantt.ts)。
