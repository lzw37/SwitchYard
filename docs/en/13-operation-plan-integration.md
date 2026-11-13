# Standalone station operation-plan graphics integration

[Documentation index](README.md) · [简体中文](../zh-CN/13-operation-plan-integration.md) · [Frontend and station-layout integration](09-development-integration.md)

Reviewed against the source on 2026-11-13. This guide describes the frontend reuse boundary and contracts of `@switchyard/operation-plan` `0.1.0-alpha.1`. Commands identify validation entry points; they do not assert passes in a particular environment.

## 1. Module boundary

`SwitchYard.OperationPlan/frontend` follows the standalone station-layout package structure and provides these entry points:

| Entry | Contents |
| --- | --- |
| `@switchyard/operation-plan` | `StationPlanView` (station plan chart), `TrackOccupancyGantt` (resource occupancy chart), translation utilities, and public exports |
| `@switchyard/operation-plan/core` | Plan geometry, time/track editing, alignment, dwelling, conflict detection, Gantt geometry, types, and SVG snapshot utilities |
| `@switchyard/operation-plan/style.css` | Packaged styles for both components, explicitly imported by the host |

The package does not access Axios, Pinia, routing, user tokens, or SwitchYard databases, and makes no business API requests. `OperationPlan.vue` remains the SwitchYard host for plan selection, CRUD, process generation, chart configuration, loading/saving, and analysis. Reusing the graphics does not require reusing these pages or their backend.

`/core` does not load Vue components; pure calculations can run without a UI. SVG snapshot functions require rendered browser DOM and cannot run directly on a server without DOM. The SVG result type `ReportFigure` contains `svg`, `width`, `height`, and `caption`; downloading files and assembling Word/PDF documents belong to the host.

## 2. Installation and styles

Peer dependencies are Vue `>=3.5.0 <4`, Element Plus `>=2.10.0 <3`, and `@element-plus/icons-vue` `>=2.3.0 <3`. Components import their Element Plus controls explicitly; neither `app.use(ElementPlus)` nor a `vue-i18n` plugin is required. Element Plus base CSS is still required.

For another project, install a fixed `.tgz`. Run in a target Vue project with its dependencies available:

```powershell
npm install vue@^3.5 element-plus@^2.10 @element-plus/icons-vue@^2.3
npm install ./vendor/switchyard-operation-plan-0.1.0-alpha.1.tgz
```

For fully offline environments, prepare these dependencies and the target project's complete npm cache or internal registry in advance. The `.tgz` does not bundle peer dependencies; copying that file alone does not supply every dependency. Add `--offline` when the full cache is available.

Configure Vite with `resolve.dedupe: ['vue', 'element-plus', '@element-plus/icons-vue']`. Explicitly import the styles in the application entry or component module:

```ts
import 'element-plus/dist/index.css'
import '@switchyard/operation-plan/style.css'
```

## 3. Runnable minimal host

Save the following as `src/App.vue` in a Vite project with Vue, Element Plus, and this package installed. It needs no business service or global component registration and displays both charts. It starts readonly. Clearing the checkbox allows in-memory time edits on the station plan chart; reloading discards them. The resource occupancy chart remains in display mode in this example.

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

const translate = createOperationPlanTranslator('en')
const readOnly = ref(true)
const busy = ref(false)
const status = ref('In-memory demonstration')
const rows: StationPlanAxisRow[] = [
  { key: 'node:A', sourceID: 'A', label: 'Entrance A', kind: 'node' },
  { key: 'node:B', sourceID: 'B', label: 'Track B', kind: 'node' },
]
const movements = ref<StationPlanEditMovement[]>([{
  trainID: 'T1', movementID: 'M1', name: 'Arrival', routeID: '',
  startNodeID: 'A', endNodeID: 'B', startMinutes: 480,
  endMinutes: 490, sortOrder: 0,
}])
const trains = computed(() => buildStationPlanTrains(
  [{ id: 'T1', label: 'G101', color: '#2876c8', trainType: 'Passenger' }],
  movements.value, [],
))
const ganttRows = computed<TrackOccupancyGanttRow[]>(() => [{
  key: 'C1', label: 'Section C1', kind: 'cell',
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
    // Memory-only commit. A real host waits for storage, then uses its response.
    movements.value = movements.value.map(original => changed.find(item =>
      item.trainID === original.trainID && item.movementID === original.movementID,
    ) ?? original)
    status.value = 'Times updated in memory'
  } catch (error) {
    status.value = error instanceof Error ? error.message : String(error)
  } finally { busy.value = false }
}
</script>

<template>
  <main>
    <label><input v-model="readOnly" type="checkbox">Readonly</label>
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
        cell-axis-label="Section" time-axis-label="Time" />
    </section>
  </main>
</template>

<style scoped>
main { padding: 16px; }
.chart-host { height: 360px; min-width: 0; min-height: 0; margin: 16px 0; }
</style>
```

Station plan times use minutes, with fractional values representing seconds; keep IDs as strings. Resource chart `left`, `width`, `timelineWidth`, and `ticks.left` use unscaled pixels. Choose a consistent time origin and pixels/minute ratio in the host. `v-model:scale-x/y` applies display scaling afterward; do not multiply that scale into input coordinates again.

## 4. Component contracts

### 4.1 StationPlanView

Required props are `rows: StationPlanAxisRow[]` and `trains: StationPlanTrain[]`. Optional `tracks`, `movements`, `routes`, and `dwellingMovementIDs` support track/dwelling editing; `conflictMarkers` and `movementConflicts` display conflicts; `pickMode` and `draftPoints` support picking a new plan; `startMinutes` and `endMinutes` define the time range. Other UI props are `loading`, `refreshDisabled`, `emptyText`, `selectionScope`, `editable`, `readOnlyTrainIDs`, `undoCount`, `redoCount`, and `translate`.

- Models: `v-model:scale-x` and `v-model:scale-y`.
- Events: `refresh`, `edit`, `align`, `track-edit`, `dwelling-edit`, `point-pick`, `pick-cancel`, `undo`, `redo`, and `selection-change`.
- The `actions` slot adds host toolbar actions.
- Ref methods: `fitToViewport()`, `getReportViewState()`, asynchronous `applyReportViewState(state)`, and `exportReportFigure(caption, labels?)`, plus the `viewport` reference.

`editable` defaults to `true`. Readonly hosts must explicitly set it to `false`, disable `pickMode`, and disable their own write actions. `readOnlyTrainIDs` restricts only specified trains. Selection, display scaling, and figure export remain available. `selectionScope` clears selection when changing plans; a host can also key the component by project and plan.

### 4.2 TrackOccupancyGantt

Required props are `rows: TrackOccupancyGanttRow[]`, `ticks: TrackOccupancyGanttTick[]`, and `timelineWidth: number`. Optional `playheadLeft`, `highlightedRowKey`, and `trainSelection` control the cursor, target row, and train selection. `cellAxisLabel`, `timeAxisLabel`, `startHandleLabel`, `endHandleLabel`, `emptyText`, and `translate` control text. `editable`, `disabled`, `controlsDisabled`, `refreshDisabled`, and `refreshLoading` control interaction.

- Models: `scaleX`, `scaleY`, `autoFit`, and `selectedTrainIds`, expressed as `v-model:scale-x`, etc. in templates.
- Events: `drag-start` (original `PointerEvent`, `rowKey`, `blockKey`, and `mode`), `refresh`, and `viewport-scroll`.
- The `actions` slot adds host actions.
- Ref methods: `fitToViewport()`, `hitTestRow(clientX, clientY, allowedRowKeys?)`, `getReportViewState()`, asynchronous `applyReportViewState(state)`, and `exportReportFigure(caption, labels?)`, plus the `viewport` reference.

`editable` defaults to `false`. Editing also depends on the block's `editable` flag, handles, and conditions such as `disabled`. The component emits drag start; the host implements subsequent pointermove/up/cancel handling, previews, validation, commits, and failure recovery. Use `viewport-scroll` to recompute drag coordinates when needed. `controlsDisabled` constrains UI interaction and does not replace host write authorization.

## 5. Editing, persistence, and translation

`/core` functions such as `editStationPlanSegment`, `editStationPlanTrack`, `alignStationPlanEvents`, and `editStationPlanDwelling` compute candidate changes without writing to a database. On an event, the host validates the current scope and permissions, calculates changes, saves atomically using its storage mechanism, and replaces local data with the successful response. Preserve original data on failure. Identify scope changes and stale asynchronous responses. The host also manages undo/redo counts and execution; the server must independently enforce authorization and concurrency.

The station chart reports edit intentions; the resource chart provides drag start. `adjustOperationPlanGanttWindow` calculates time windows and `planOperationPlanTrackEdit` reuses linked track-change rules, without replacing host persistence. Readonly operation requires disabling both component editing and host write callbacks. The package requires no Gateway or shared backend.

The default language is Chinese. Use `createOperationPlanTranslator('en')` for English, or pass a `(key, parameters?) => string` `translate` callback to reuse host i18n. The package exports `operationPlanMessages` and the `OperationPlanTranslate` type. Replace the translator when switching languages, or read the host's reactive locale inside its callback. Translate data names, axis labels, and custom slot text in the host.

## 6. Source development, builds, and offline distribution

Within this repository, the main project uses `file:../SwitchYard.OperationPlan/frontend`; Vite/TypeScript map the main and `/core` entries to shared source. Keep those directories adjacent. Compatibility entries at the original host paths directly export the shared components, retaining their props, events, slots, and ref methods. Callers explicitly pass `:translate="t"` for host translation. Maintain the implementation in the new package; another project installs the release package without copying those compatibility entries.

Run in `SwitchYard.OperationPlan/frontend`:

```powershell
npm install
npm run build
npm run test:contract
npm test
npm pack
```

The new package source does not include a separate lockfile, so use `npm install` initially. Build before running tests because package tests read `dist`. By default, `npm pack` writes `switchyard-operation-plan-0.1.0-alpha.1.tgz` to the current directory; use `npm pack --pack-destination ../../artifacts` to collect deliverables in the repository root's `artifacts/` directory. Install that actual artifact in the target host, then run type checking and its production build. Record the package version and SHA-256 and commit the host lockfile. `test:contract` checks the public TypeScript integration contract; the existence of a command is not a passing test report.

The resource chart, station chart, and report rendering share the new package. Validate both the independent package and main project after shared changes. Check mounting without an i18n plugin, both languages, empty data, hidden-to-visible transitions, fit, selection, drag cancellation, readonly behavior, SVG export, and unmount cleanup.

## 7. Troubleshooting

| Symptom | Check |
| --- | --- |
| Blank, zero height, or failed fit | Explicit host height, `min-height:0` on flex children, and hidden tabs |
| Missing styles | Import both Element Plus base CSS and this package's `style.css` |
| Text remains Chinese | Pass an English translator; update host-owned axis/data names |
| Drag returns to the old position | The station chart needs applied event changes; the resource chart needs the full host drag workflow; neither saves automatically |
| Another plan's data appears after saving | Ignore stale responses using host scope/version checks |
| Abnormal Vue refs or state | Check peer versions and `resolve.dedupe` to avoid duplicate Vue instances |

Source references: [components and public entry directory](../../SwitchYard.OperationPlan/frontend/src/), [station chart algorithms](../../SwitchYard.OperationPlan/frontend/src/components/stationPlanView.ts), and [Gantt data types](../../SwitchYard.OperationPlan/frontend/src/components/trackOccupancyGantt.ts).
