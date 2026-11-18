<template>
    <Teleport to="body">
        <section ref="panel" class="station-route-preview" :class="{ 'is-transforming': !!windowGesture }" :style="windowStyle"
            role="region" :aria-label="panelTitle"
            @pointermove="moveWindowGesture" @pointerup="endWindowGesture" @pointercancel="cancelWindowGesture" @lostpointercapture="finishWindowGesture">
            <header class="station-route-preview-header" tabindex="0" :title="t('stationRoutePreview.moveHint')" :aria-label="t('stationRoutePreview.moveHint')"
                @pointerdown="startWindowGesture($event, 'move')" @keydown="adjustWindowWithKeyboard($event, 'move')">
                <strong>{{ panelTitle }}</strong>
                <span class="station-route-preview-count">{{ selectionCount }}</span>
                <ActionButton :icon="FullScreen" :label="t('capacityGantt.fit')" :active="autoFit" :disabled="!layout || busy" @click="fitLayout" />
                <ActionButton :icon="ZoomIn" :label="t('stationLayout.tools.freeZoom')" :active="!!editor?.freeZoomActive" :disabled="!layout || busy" @click="toggleFreeZoom" />
                <ActionButton :icon="Close" :label="t('stationRoutePreview.close')" @click="emit('close')" />
            </header>
            <p class="station-route-preview-hint">{{ t(routeMode ? 'stationRoutePreview.routeSelectionHint' : 'stationRoutePreview.selectionHint') }} {{ t('stationRoutePreview.wheelZoomHint') }}</p>
            <div v-if="legend.length" class="station-route-preview-legend">
                <span v-for="entry in legend" :key="entry.id" :title="entry.title">
                    <i :style="{ background: entry.color }" />{{ entry.label }}
                </span>
                <span v-if="preview.conflicts.length" class="station-route-preview-conflict-label"><i />{{ t('stationRoutePreview.conflictLegend') }}</span>
            </div>
            <div ref="viewport" class="station-route-preview-viewport" v-loading="busy">
                <div v-if="error || layoutFailed" class="station-route-preview-empty" role="alert">
                    <span>{{ t('stationRoutePreview.loadFailed') }}</span>
                    <ActionButton :icon="Refresh" :label="t('operationPlan.stationPlanCharts.retry')" @click="retryLayout" />
                </div>
                <StationLayoutEditor v-else-if="layout" ref="editor" readonly :auto-generate-topology="false"
                    v-model:display-scale-x="scaleX" v-model:display-scale-y="scaleY" :display-styles="displayStyles"
                    :zoom-viewport="viewport" :wheel-zoom-enabled="!busy && !error && !layoutFailed && !windowGesture"
                    :pan-enabled="!busy && !error && !layoutFailed && !windowGesture" @pan-start="disableAutoFit"
                    @wheel-zoom="disableAutoFit"
                    :show-grid="false" :show-nodes="false" :cells="layoutCells" show-cell-names
                    :grid-spacing="gridSpacing" :highlighted-routes="preview.highlights" :highlight-route-equipment="false" />
                <div v-else-if="!busy" class="station-route-preview-empty">{{ t('stationRoutePreview.emptyLayout') }}</div>
            </div>
            <div class="station-route-preview-status" role="status" aria-live="polite">
                <span v-if="routeMode && !selectedRouteIds.length">{{ t('stationRoutePreview.selectRoute') }}</span>
                <span v-else-if="!routeMode && !selectedTrainIds.length">{{ t('stationRoutePreview.selectTrain') }}</span>
                <span v-else-if="preview.missingRouteCount">{{ t(routeMode ? 'stationRoutePreview.missingRoutePaths' : 'stationRoutePreview.missingRoutes', { count: preview.missingRouteCount }) }}</span>
                <span v-else-if="routeMode">{{ t('stationRoutePreview.routeStatus') }}</span>
                <span v-else-if="!preview.conflicts.length">{{ t('stationRoutePreview.noConflicts') }}</span>
                <template v-if="preview.conflicts.length">
                    <strong class="station-route-preview-conflict-label">{{ t('stationRoutePreview.conflicts', { count: preview.conflicts.length }) }}</strong>
                    <ul>
                        <li v-for="conflict in preview.conflicts" :key="conflict.key">{{ conflictLabel(conflict) }}</li>
                    </ul>
                </template>
            </div>
            <span v-for="handle in previewWindowHandles" :key="handle" class="station-route-preview-resize" :class="`is-${handle}`"
                :data-resize-handle="handle" role="separator" tabindex="0"
                :aria-label="t('stationRoutePreview.resizeHint', { edge: t(`stationRoutePreview.edges.${handle}`) })"
                :title="t('stationRoutePreview.resizeHint', { edge: t(`stationRoutePreview.edges.${handle}`) })"
                @pointerdown.stop="startWindowGesture($event, handle)" @keydown="adjustWindowWithKeyboard($event, handle)" />
        </section>
    </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Close, FullScreen, Refresh, ZoomIn } from '@element-plus/icons-vue'
import axios from '@/utils/axios'
import ActionButton from '@/components/ui/ActionButton.vue'
import StationLayoutEditor from './StationLayoutEditor.vue'
import { buildSelectedRoutePreview, buildStationRoutePreview, previewTrainColor, type PreviewCell, type PreviewMovement, type PreviewRoute } from './stationRoutePreview'
import { routeHighlightColors } from '../routeColors'
import { stationPlanTimeLabel } from './stationPlanView'
import { constrainPreviewWindow, transformPreviewWindow, previewWindowHandles, type PreviewWindowHandle, type PreviewWindowRect } from './stationRoutePreviewWindow'

const props = withDefaults(defineProps<{
    instanceId: string
    stationSchemeId: string
    selectionMode?: 'trains' | 'routes'
    selectedTrainIds?: string[]
    trains?: { id: string; label: string }[]
    movements?: PreviewMovement[]
    routes: PreviewRoute[]
    cells?: PreviewCell[]
    selectedRouteIds?: string[]
    layoutDocument?: Record<string, any> | null
    layoutPending?: boolean
    layoutFailed?: boolean
}>(), { selectionMode: 'trains', selectedTrainIds: () => [], trains: () => [], movements: () => [], cells: () => [], selectedRouteIds: () => [], layoutPending: false, layoutFailed: false })
const emit = defineEmits<{ close: []; 'reload-layout': [] }>()
const { t } = useI18n()
const panel = ref<HTMLElement | null>(null)
const viewport = ref<HTMLElement | null>(null)
const editor = ref<InstanceType<typeof StationLayoutEditor> | null>(null)
const layout = shallowRef<Record<string, any> | null>(null)
const loading = ref(false), error = ref(false), scaleX = ref(1), scaleY = ref(1)
const busy = computed(() => loading.value || props.layoutPending)
const routeMode = computed(() => props.selectionMode === 'routes')
const panelTitle = computed(() => t(routeMode.value ? 'stationRoutePreview.routeTitle' : 'stationRoutePreview.title'))
const selectionCount = computed(() => t(routeMode.value ? 'stationRoutePreview.selectedRoutes' : 'stationRoutePreview.selected', {
    count: routeMode.value ? props.selectedRouteIds.length : props.selectedTrainIds.length,
}))
const autoFit = ref(true)
const windowRect = ref<PreviewWindowRect | null>(null)
const windowGesture = shallowRef<{ pointerID: number; x: number; y: number; rect: PreviewWindowRect;
    handle: PreviewWindowHandle | 'move'; target: HTMLElement } | null>(null)
const windowStyle = computed(() => windowRect.value ? { left: `${windowRect.value.left}px`, top: `${windowRect.value.top}px`,
    width: `${windowRect.value.width}px`, height: `${windowRect.value.height}px`, right: 'auto', bottom: 'auto' } : undefined)
let loadVersion = 0
let resizeObserver: ResizeObserver | undefined
let fitFrame: number | null = null
const windowViewport = () => ({ width: window.innerWidth, height: window.innerHeight })
function readWindowRect(): PreviewWindowRect | null {
    if (windowRect.value) return { ...windowRect.value }
    const rect = panel.value?.getBoundingClientRect()
    return rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
}
function constrainWindow() {
    finishWindowGesture()
    const rect = readWindowRect()
    if (rect) windowRect.value = constrainPreviewWindow(rect, windowViewport())
}
function startWindowGesture(event: PointerEvent, handle: PreviewWindowHandle | 'move') {
    if (event.button !== 0 || windowGesture.value) return
    if (handle === 'move' && (event.target as Element).closest('button, a, input, select, textarea, [role="button"]')) return
    const rect = readWindowRect(), target = event.currentTarget as HTMLElement
    if (!rect) return
    event.preventDefault()
    event.stopPropagation()
    windowGesture.value = { pointerID: event.pointerId, x: event.clientX, y: event.clientY, rect, handle, target }
    target.setPointerCapture(event.pointerId)
    window.addEventListener('keydown', handleWindowEscape, true)
    window.addEventListener('blur', finishWindowGesture)
}
function moveWindowGesture(event: PointerEvent) {
    const gesture = windowGesture.value
    if (!gesture || event.pointerId !== gesture.pointerID) return
    event.preventDefault()
    windowRect.value = transformPreviewWindow(gesture.rect, gesture.handle, event.clientX - gesture.x, event.clientY - gesture.y, windowViewport())
}
function endWindowGesture(event: PointerEvent) {
    if (event.pointerId === windowGesture.value?.pointerID) finishWindowGesture()
}
function finishWindowGesture() {
    const gesture = windowGesture.value
    windowGesture.value = null
    window.removeEventListener('keydown', handleWindowEscape, true)
    window.removeEventListener('blur', finishWindowGesture)
    if (gesture?.target.hasPointerCapture(gesture.pointerID)) gesture.target.releasePointerCapture(gesture.pointerID)
}
function cancelWindowGesture() {
    if (windowGesture.value) windowRect.value = { ...windowGesture.value.rect }
    finishWindowGesture()
}
function handleWindowEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    cancelWindowGesture()
}
function adjustWindowWithKeyboard(event: KeyboardEvent, handle: PreviewWindowHandle | 'move') {
    if (event.target !== event.currentTarget || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    const rect = readWindowRect()
    if (!rect) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 40 : 10
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
    windowRect.value = transformPreviewWindow(rect, handle, dx, dy, windowViewport())
}
const displayStyles = computed(() => layout.value?.metadata?.displayStyles || {})
const gridSpacing = computed(() => {
    const value = Number(layout.value?.metadata?.gridSettings?.spacing ?? 20)
    return Number.isFinite(value) && value > 0 ? value : 20
})
const layoutCells = computed(() => (layout.value?.cells || []) as { id: string; name: string; linkIDList: string }[])
const cells = computed(() => {
    const result = new Map(props.cells.map(cell => [cell.id, cell]))
    for (const cell of layoutCells.value) {
        if (!result.get(cell.id)?.linkIDs?.length) result.set(cell.id, { ...cell, linkIDs: cell.linkIDList?.split(',').map(id => id.trim()).filter(Boolean) || [] })
    }
    return [...result.values()]
})
const preview = computed(() => routeMode.value
    ? { ...buildSelectedRoutePreview(props.selectedRouteIds, props.routes), conflicts: [] }
    : buildStationRoutePreview(props.selectedTrainIds, props.movements, props.routes, cells.value))
const trainLabels = computed(() => new Map(props.trains.map(train => [train.id, train.label])))
const legend = computed(() => {
    if (routeMode.value) return props.selectedRouteIds.map((id, index) => ({ id,
        label: props.routes.find(route => route.id === id)?.name || id, color: previewTrainColor(index), title: id }))
    const visibleColors = new Set(preview.value.highlights.filter(highlight => !highlight.occupancy).map(highlight => highlight.color))
    return Object.entries(routeHighlightColors).filter(([, color]) => visibleColors.has(color)).map(([type, color]) => {
        const label = t(`stationPlanView.colors.routeTypes.${type.charAt(0).toUpperCase()}${type.slice(1)}`)
        return { id: type, label, color, title: label }
    })
})
function conflictLabel(conflict: ReturnType<typeof buildStationRoutePreview>['conflicts'][number]) {
    const routeName = (trainID: string, movementID: string) => {
        const routeID = props.movements.find(m => m.trainID === trainID && m.movementID === movementID)?.routeID
        return props.routes.find(route => route.id === routeID)?.name || routeID || movementID
    }
    return t('stationRoutePreview.conflictDetail', {
        train: trainLabels.value.get(conflict.trainID) || conflict.trainID,
        route: routeName(conflict.trainID, conflict.movementID),
        otherTrain: trainLabels.value.get(conflict.otherTrainID) || conflict.otherTrainID,
        otherRoute: routeName(conflict.otherTrainID, conflict.otherMovementID),
        cell: cells.value.find(cell => cell.id === conflict.cellID)?.name || conflict.cellID,
        start: stationPlanTimeLabel(conflict.startSeconds / 60), end: stationPlanTimeLabel(conflict.endSeconds / 60),
    })
}
function fitLayout() {
    autoFit.value = true
    return editor.value?.fitFullView?.(viewport.value, (value: number) => { scaleX.value = value; scaleY.value = value })
}
function scheduleAutoFit() {
    if (!autoFit.value || fitFrame !== null) return
    fitFrame = requestAnimationFrame(() => {
        fitFrame = null
        if (autoFit.value) void fitLayout()
    })
}
function toggleFreeZoom() {
    const active = editor.value?.toggleFreeZoom?.(viewport.value, (x: number, y: number) => { scaleX.value = x; scaleY.value = y })
    // A completed box zoom exits the editor's selection mode. It is still a manual
    // view: legend changes, scrollbars and window resizing must not reset it.
    if (active) disableAutoFit()
    return active
}
function disableAutoFit() { autoFit.value = false }
async function loadLayout() {
    const version = ++loadVersion
    layout.value = null
    error.value = false
    loading.value = true
    try {
        // Reuse the traction workspace's document so its refreshes reach this view.
        const data = props.layoutDocument !== undefined ? props.layoutDocument : (await axios.post('/StationLayout/GetJson', null, {
            params: { instanceID: props.instanceId, stationSchemeID: props.stationSchemeId },
        })).data
        if (version !== loadVersion) return
        layout.value = data && typeof data === 'object' ? data : null
        await nextTick()
        if (version !== loadVersion) return
        editor.value?.loadDataFromJson?.(data)
        await nextTick()
        if (version === loadVersion) await fitLayout()
    } catch {
        if (version === loadVersion) { layout.value = null; error.value = true }
    } finally {
        if (version === loadVersion) loading.value = false
    }
}
function retryLayout() {
    if (props.layoutDocument !== undefined) emit('reload-layout')
    else void loadLayout()
}
watch(() => [props.instanceId, props.stationSchemeId, props.layoutDocument], loadLayout, { immediate: true })
onMounted(() => {
    constrainWindow()
    window.addEventListener('resize', constrainWindow)
    resizeObserver = new ResizeObserver(scheduleAutoFit)
    if (viewport.value) resizeObserver.observe(viewport.value)
})
onBeforeUnmount(() => {
    loadVersion++
    finishWindowGesture()
    window.removeEventListener('resize', constrainWindow)
    resizeObserver?.disconnect()
    if (fitFrame !== null) cancelAnimationFrame(fitFrame)
})
</script>

<style scoped>
.station-route-preview { position: fixed; z-index: 1900; right: 16px; bottom: 16px; display: flex; flex-direction: column; width: min(700px, calc(100vw - 32px)); height: min(460px, calc(100dvh - 100px)); box-sizing: border-box; overflow: hidden; border: 1px solid var(--el-border-color); border-radius: 10px; background: var(--el-bg-color, #fff); color: var(--el-text-color-primary); box-shadow: 0 8px 32px #0f172a30; }
.station-route-preview-header { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--el-border-color-lighter); cursor: move; touch-action: none; user-select: none; }
.station-route-preview.is-transforming { user-select: none; }
.station-route-preview.is-transforming .station-route-preview-header { cursor: grabbing; }
.station-route-preview-header strong { margin-right: auto; font-size: 14px; }
.station-route-preview-count { color: var(--el-text-color-secondary); font-size: 12px; }
.station-route-preview-hint { margin: 8px 12px; font-size: 12px; color: var(--el-text-color-secondary); }
.station-route-preview-legend { display: flex; flex-wrap: wrap; gap: 6px 14px; max-height: 55px; overflow: auto; padding: 0 12px 8px; font-size: 12px; }
.station-route-preview-legend span { display: inline-flex; align-items: center; gap: 5px; }
.station-route-preview-legend i { display: inline-block; width: 16px; height: 4px; border-radius: 2px; }
.station-route-preview-conflict-label { color: #dc2626; }
.station-route-preview-conflict-label i { background: #dc2626; }
.station-route-preview-viewport { flex: 1; min-height: 80px; position: relative; overflow: auto; background: #f8fafc; }
.station-route-preview-empty { display: flex; height: 100%; align-items: center; justify-content: center; gap: 12px; font-size: 13px; }
.station-route-preview-status { display: flex; flex-direction: column; gap: 4px; max-height: 100px; overflow: auto; padding: 8px 12px; border-top: 1px solid var(--el-border-color-lighter); font-size: 12px; }
.station-route-preview-status ul { margin: 0; padding-left: 18px; line-height: 1.6; }
.station-route-preview-viewport :deep([data-route-key^="conflict:"]) { filter: drop-shadow(0 0 3px #dc2626); }
.station-route-preview-viewport :deep([data-route-key^="conflict:"] .route-highlight-line),
.station-route-preview-viewport :deep([data-route-key^="conflict:"] .route-highlight-curve) { stroke-width: 9 !important; }
.station-route-preview-resize { position: absolute; z-index: 2; touch-action: none; }
.station-route-preview-resize:is(:hover, :focus-visible) { background: #409eff55; outline: none; }
.station-route-preview-resize.is-n, .station-route-preview-resize.is-s { left: 14px; right: 14px; height: 6px; cursor: ns-resize; }
.station-route-preview-resize.is-n { top: 0; }
.station-route-preview-resize.is-s { bottom: 0; }
.station-route-preview-resize.is-e, .station-route-preview-resize.is-w { top: 14px; bottom: 14px; width: 6px; cursor: ew-resize; }
.station-route-preview-resize.is-e { right: 0; }
.station-route-preview-resize.is-w { left: 0; }
.station-route-preview-resize:is(.is-nw, .is-ne, .is-sw, .is-se) { width: 14px; height: 14px; }
.station-route-preview-resize.is-nw { left: 0; top: 0; cursor: nwse-resize; }
.station-route-preview-resize.is-ne { right: 0; top: 0; cursor: nesw-resize; }
.station-route-preview-resize.is-sw { left: 0; bottom: 0; cursor: nesw-resize; }
.station-route-preview-resize.is-se { right: 0; bottom: 0; cursor: nwse-resize; }
.station-route-preview-resize.is-se::after { content: ''; position: absolute; right: 3px; bottom: 3px; width: 7px; height: 7px; border-right: 2px solid #94a3b8; border-bottom: 2px solid #94a3b8; }
@media (max-width: 600px) { .station-route-preview { right: 8px; bottom: 8px; width: calc(100vw - 16px); height: min(400px, 60dvh); } }
</style>
