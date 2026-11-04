<template>
    <section class="utilization-map">
        <header class="map-heading">
            <h3>{{ t('title') }}</h3>
            <div class="palette-controls" role="group" :aria-label="t('endpoints')">
                <div class="palette-heading">
                    <strong>{{ t('endpoints') }}</strong>
                    <span class="unmeasured"><i :style="{background: noMeasurement}" />{{ t('missing') }}</span>
                </div>
                <div class="palette-row">
                    <label v-for="side in sides" :key="side" class="endpoint-field" :class="side">
                        <span>{{ t(side === 'left' ? 'leftPercent' : 'rightPercent') }}</span>
                        <input type="number" min="0" max="100" step="any" :value="scale[side].percent"
                            :aria-label="t(side === 'left' ? 'leftPercent' : 'rightPercent')"
                            @change="changePercent(side, $event)" @keydown.enter.prevent="($event.target as HTMLInputElement).blur()" />
                        <span>%</span>
                    </label>
                    <div class="spectrum-track" :class="{ 'close-handles': scale.right.position - scale.left.position < 15 }" @pointerdown.self="pickPosition">
                        <span ref="rail" class="spectrum-rail" aria-hidden="true" :style="{ background: referenceGradient }"></span>
                        <input v-for="side in sides" :key="side" type="range" min="0" max="100" step="1"
                            :value="scale[side].position" :aria-label="t(side === 'left' ? 'leftPosition' : 'rightPosition')"
                            :aria-valuemin="side === 'left' ? 0 : scale.left.position + 1"
                            :aria-valuemax="side === 'left' ? scale.right.position - 1 : 100"
                            :aria-valuetext="t('position', { position: scale[side].position, percent: scale[side].percent })"
                            :title="t('position', { position: scale[side].position, percent: scale[side].percent })"
                            :style="{ '--thumb-color': spectrumColor(scale[side].position) }" @input="dragPosition(side, $event)" />
                    </div>
                </div>
                <p v-if="invalidPercent" class="palette-error" role="alert">{{ t('invalidPercent') }}</p>
            </div>
            <div class="map-actions">
                <el-radio-group v-model="kind" size="small" :aria-label="t('layer')">
                    <el-radio-button value="cells">{{ t('cells') }}</el-radio-button>
                    <el-radio-button value="switches">{{ t('switches') }}</el-radio-button>
                </el-radio-group>
                <ActionButton :icon="FullScreen" :label="t('fit')" :disabled="!hasGeometry" @click="fit" />
            </div>
        </header>
        <div ref="panels" class="map-panels" :style="{ gridTemplateRows: mapHeight + 'px 8px auto minmax(0, 1fr)' }">
            <div ref="viewport" class="map-viewport" v-loading="loading">
                <StationLayoutEditor v-if="hasGeometry && layout" ref="editor" readonly :auto-generate-topology="false"
                    :zoom-viewport="viewport" v-model:display-scale-x="scaleX" v-model:display-scale-y="scaleY"
                    :show-grid="false" :show-nodes="false" :display-styles="layout.metadata?.displayStyles || {}"
                    :cells="diagramCells" :show-cell-names="kind === 'cells'" :highlighted-routes="highlights" :switch-markers="switchMarkers" :highlight-route-equipment="false"
                    @pan-start="autoFit = false" @wheel-zoom="autoFit = false"
                    @cell-name-click="onCellClick" @selected-equipment-change="onEquipmentClick" />
                <div v-else-if="!loading" class="map-empty">
                    <span>{{ t(failed ? 'loadError' : 'emptyLayout') }}</span>
                    <el-button v-if="failed" size="small" @click="loadLayout">{{ t('retry') }}</el-button>
                </div>
            </div>
            <PaneDivider v-model="mapHeight" direction="vertical" :min="minMapHeight" :max="maxMapHeight"
                :reset-value="defaultMapHeight" :label="t('resizePanels')" @reset="mapFraction = null" />
            <div class="map-detail">
                <h4>{{ t('detail') }}</h4>
                <span class="detail-selected" aria-live="polite">{{ selected ? resourceLabel(selected) : '' }}</span>
            </div>
            <div class="resource-list">
                <table><thead><tr><th>{{ t(kind) }}</th><th>{{ t('busy') }}</th><th>{{ t('rate') }}</th></tr></thead>
                    <tbody><tr v-for="row in rows" :key="row.id" :class="{selected: row.id === selectedId}">
                        <th scope="row"><button type="button" :aria-pressed="row.id === selectedId" @click="selectedId = row.id">
                            <i :style="{background: colorFor(row.statistics?.utilizationPercent)}" />
                            {{ row.name }}<small v-if="row.id !== row.name">{{ row.id }}</small>
                        </button><small v-if="layout && !row.mapped">{{ t('unmapped') }}</small></th>
                        <td>{{ row.statistics ? format(row.statistics.busySeconds) : '—' }}</td>
                        <td>{{ row.statistics ? format(row.statistics.utilizationPercent) + '%' : '—' }}</td>
                    </tr><tr v-if="!rows.length"><td colspan="3">{{ t('noResources') }}</td></tr></tbody>
                </table>
            </div>
        </div>
    </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { FullScreen } from '@element-plus/icons-vue'
import { StationLayoutEditor, type StationLayoutDocument } from '@switchyard/station-layout'
import PaneDivider from '@/components/ui/PaneDivider.vue'
import ActionButton from '@/components/ui/ActionButton.vue'
import { useCapacityStore } from '@/stores/capacity'
import { switchyardStationLayoutGateway } from '../switchyardStationLayoutGateway'
import { createTrackOccupancyHighlights } from '../trackOccupancy'
import { mapResources, noMeasurement, spectrum, spectrumColor, utilizationColor, type MappedResource, type ResourceKind } from '../resultUtilizationMap'
import type { AnalysisResource } from '../resultAnalysis'

const props = defineProps<{ instanceId: string; stationSchemeId: string; cells: AnalysisResource[]; switches: AnalysisResource[] }>()
const { t, locale } = useI18n({ useScope: 'local', messages: {
    zh: { resizePanels: '调整站场图与设备明细高度', title: '站场利用率分布',
        layer: '资源类型', cells: '轨道电路', switches: '道岔', fit: '显示全图', retry: '重新加载',
        endpoints: '利用率色谱', leftPercent: '左滑块利用率', rightPercent: '右滑块利用率', leftPosition: '左滑块位置', rightPosition: '右滑块位置',
        position: '色谱位置 {position}%，对应利用率 {percent}%',
        invalidPercent: '两个利用率须为 0% 到 100% 之间的不同数值。',
        rate: '利用率', busy: '占用时间（秒）', missing: '无统计数据', unmapped: '未关联图形',
        emptyLayout: '此方案暂无站场图形', loadError: '站场图形加载失败', detail: '设备明细',
        noResources: '统计范围内无此类设备' },
    en: { resizePanels: 'Resize station diagram and resource details', title: 'Station utilization map',
        layer: 'Resource layer', cells: 'Track circuits', switches: 'Switches', fit: 'Fit diagram', retry: 'Retry',
        endpoints: 'Utilization color scale', leftPercent: 'Left handle utilization', rightPercent: 'Right handle utilization', leftPosition: 'Left handle position', rightPosition: 'Right handle position',
        position: 'Spectrum position {position}%, utilization {percent}%',
        invalidPercent: 'Enter two different utilization values between 0% and 100%.',
        rate: 'Utilization', busy: 'Occupied time (s)', missing: 'No measurement', unmapped: 'No diagram geometry',
        emptyLayout: 'No station geometry is available for this scheme', loadError: 'Could not load station geometry', detail: 'Resource details',
        noResources: 'No resources of this type in the selected scope' },
} })

const editor = ref<InstanceType<typeof StationLayoutEditor> | null>(null)
const panels = ref<HTMLElement | null>(null)
const panelHeight = ref(400)
const minMapHeight = 120
// Leave room for the divider, the details heading and one equipment row.
const maxMapHeight = computed(() => Math.max(0, panelHeight.value - 64))
const defaultMapHeight = ref(minMapHeight)
const mapFraction = ref<number | null>(null)
const mapHeight = computed({
    get: () => {
        const height = mapFraction.value === null ? defaultMapHeight.value : Math.round(panelHeight.value * mapFraction.value)
        return Math.min(maxMapHeight.value, Math.max(minMapHeight, height))
    },
    set: (height: number) => { mapFraction.value = height / panelHeight.value },
})
const viewport = ref<HTMLElement | null>(null)
const layout = shallowRef<StationLayoutDocument | null>(null)
const kind = ref<ResourceKind>('cells')
const { utilizationColorScale: scale } = storeToRefs(useCapacityStore())
const sides = ['left', 'right'] as const
type Side = typeof sides[number]
const rail = ref<HTMLSpanElement | null>(null)
const invalidPercent = ref(false)
const referenceGradient = `linear-gradient(90deg, ${spectrum.join(', ')})`
const colorFor = (percent?: number) => utilizationColor(percent, scale.value)

function moveHandle(side: Side, position: number) {
    const min = side === 'left' ? 0 : scale.value.left.position + 1
    const max = side === 'left' ? scale.value.right.position - 1 : 100
    const value = Math.max(min, Math.min(max, Math.round(position)))
    scale.value[side].position = value
    return value
}
function dragPosition(side: Side, event: Event) {
    const input = event.target as HTMLInputElement
    input.valueAsNumber = moveHandle(side, input.valueAsNumber)
}
function pickPosition(event: PointerEvent) {
    if (event.button !== 0 || !rail.value) return
    const rect = rail.value.getBoundingClientRect()
    const position = (event.clientX - rect.left) * 100 / rect.width
    const midpoint = (scale.value.left.position + scale.value.right.position) / 2
    moveHandle(position <= midpoint ? 'left' : 'right', position)
}
function changePercent(side: Side, event: Event) {
    const input = event.target as HTMLInputElement
    const value = input.valueAsNumber
    const other = side === 'left' ? 'right' : 'left'
    invalidPercent.value = !Number.isFinite(value) || value < 0 || value > 100 || value === scale.value[other].percent
    if (invalidPercent.value) input.valueAsNumber = scale.value[side].percent
    else scale.value[side].percent = value
}
const selectedId = ref('')
const failed = ref(false), loading = ref(false), autoFit = ref(true)
const scaleX = ref(1), scaleY = ref(1)
let version = 0
let observer: ResizeObserver | undefined
const hasGeometry = computed(() => !!(layout.value?.tracks?.length || layout.value?.nodes?.length || layout.value?.switches?.length))
const rows = computed(() => mapResources(kind.value, layout.value, props[kind.value]))
const byId = computed(() => new Map(rows.value.map(row => [row.id, row])))
const selected = computed(() => byId.value.get(selectedId.value))
const switchMarkers = computed(() => kind.value === 'switches' ? new Map(rows.value.map(row => [row.id, {
    color: colorFor(row.statistics?.utilizationPercent), label: resourceLabel(row), selected: row.id === selectedId.value,
}])) : null)
const diagramCells = computed(() => kind.value === 'cells' ? rows.value.filter(row => row.mapped).map(row =>
    ({ id: row.id, name: row.name, linkIDList: row.linkIds.join(',') })) : [])
const linkOwners = computed(() => {
    const owners = new Map<string, MappedResource>()
    if (kind.value === 'cells') {
        // On a shared Link the highest utilization owns the visible color and the click target.
        for (const row of rows.value) for (const link of row.linkIds) if (!owners.has(link)) owners.set(link, row)
    }
    return owners
})
const highlights = computed(() => {
    const colors = new Map([...linkOwners.value].map(([link, row]) => [link, [colorFor(row.statistics?.utilizationPercent)]]))
    const layers = createTrackOccupancyHighlights(colors)
    if (kind.value === 'cells' && selected.value?.linkIds.length) {
        layers.push({ key: 'selected-resource', color: colorFor(selected.value.statistics?.utilizationPercent), linkIds: selected.value.linkIds,
            occupancy: true, arrowVisible: false, nodeIds: [], arrowNodeIds: [] })
    }
    return layers
})
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }))
const format = (value: number) => number.value.format(value)
function resourceLabel(row?: MappedResource) {
    if (!row) return ''
    const name = row.id === row.name ? row.name : row.name + ' (' + row.id + ')'
    return name + ' · ' + (row.statistics ? format(row.statistics.utilizationPercent) + '%' : t('missing'))
}
function onCellClick(cell: { id: string }) {
    if (kind.value === 'cells') selectedId.value = cell.id
}
function onEquipmentClick(item: { kind: string; id: string } | null) {
    if (item?.kind === 'switch' && kind.value === 'switches') selectedId.value = String(item.id)
    if (item?.kind === 'link' && kind.value === 'cells') selectedId.value = linkOwners.value.get(String(item.id))?.id ?? ''
}
function fit() {
    autoFit.value = true
    editor.value?.fitFullView(viewport.value, (scale: number) => { scaleX.value = scale; scaleY.value = scale })
}
async function loadLayout() {
    const current = ++version
    selectedId.value = ''; layout.value = null; failed.value = false; loading.value = false
    if (!props.instanceId || !props.stationSchemeId) return
    loading.value = true
    try {
        const document = await switchyardStationLayoutGateway.getJson({ instanceId: props.instanceId, stationSchemeId: props.stationSchemeId })
        if (version !== current) return
        layout.value = document
        await nextTick()
        if (version !== current) return
        editor.value?.loadDataFromJson(document)
        await nextTick()
        if (version === current) fit()
    } catch {
        if (version === current) { failed.value = true; layout.value = null }
    } finally {
        if (version === current) loading.value = false
    }
}
watch([() => props.instanceId, () => props.stationSchemeId], loadLayout, { immediate: true })
watch(kind, () => { selectedId.value = '' })
onMounted(() => {
    observer = new ResizeObserver(entries => {
        defaultMapHeight.value = Math.round(window.innerHeight / 3)
        for (const entry of entries) {
            if (entry.target === panels.value && entry.contentRect.height > 0) panelHeight.value = entry.contentRect.height
            if (entry.target === viewport.value && autoFit.value) fit()
        }
    })
    if (panels.value) observer.observe(panels.value)
    if (viewport.value) observer.observe(viewport.value)
})
onBeforeUnmount(() => { version++; observer?.disconnect() })
</script>

<style scoped>
.utilization-map { display: flex; flex-direction: column; flex: 1 0 0; min-height: 0; min-width: 0; padding: 12px; border: 1px solid #dce5ea; border-radius: 8px; background: var(--el-bg-color, #fff); color: var(--el-text-color-primary); }
.map-heading, .map-actions, .map-detail, .palette-controls, .palette-heading { display: flex; align-items: center; gap: 8px; }
.map-heading { flex: none; overflow-x: auto; white-space: nowrap; padding: 2px; margin-bottom: 6px; }
.map-heading h3, .map-actions { flex: none; }
.map-actions { margin-left: auto; }
.map-actions :deep(.sy-action-button--icon) { width: 24px; min-width: 24px; height: 24px; }
.map-heading h3, .map-detail h4 { margin: 0; font-size: 15px; }
.palette-controls { flex: 1 0 auto; color: var(--el-text-color-regular); font-size: 12px; }

.palette-row { display: grid; flex: 1; grid-template-columns: auto minmax(100px, 1fr) auto; gap: 6px; align-items: center; }
.endpoint-field { display: flex; align-items: center; gap: 4px; }
.endpoint-field.right { grid-column: 3; }
.endpoint-field input { width: 58px; height: 24px; box-sizing: border-box; padding: 2px 4px; font: inherit; border: 1px solid var(--el-border-color); border-radius: 4px; text-align: center; }
.spectrum-track { grid-area: 1 / 2; position: relative; height: 30px; cursor: pointer; }
.spectrum-rail { position: absolute; inset: 10px 10px; border-radius: 5px; pointer-events: none; }
.spectrum-track input { appearance: none; position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; background: transparent; pointer-events: none; touch-action: none; }
/* Keep both grips reachable when their centers are less than a thumb-width apart. */
.close-handles input:first-of-type { transform: translateY(-6px); }
.close-handles input:last-of-type { transform: translateY(6px); }
.spectrum-track input:focus-visible { z-index: 1; outline: 2px solid var(--el-color-primary); outline-offset: 1px; }
.spectrum-track input::-webkit-slider-runnable-track { height: 10px; background: transparent; }
.spectrum-track input::-moz-range-track { height: 10px; background: transparent; }
.spectrum-track input::-webkit-slider-thumb { appearance: none; box-sizing: border-box; width: 20px; height: 20px; margin-top: -5px; border: 2px solid white; border-radius: 50%; background: var(--thumb-color); box-shadow: 0 0 0 1px #506071; cursor: grab; pointer-events: auto; }
.spectrum-track input::-moz-range-thumb { box-sizing: border-box; width: 20px; height: 20px; border: 2px solid white; border-radius: 50%; background: var(--thumb-color); box-shadow: 0 0 0 1px #506071; cursor: grab; pointer-events: auto; }
.palette-error { margin: 5px 0 0; }
.palette-error { color: var(--el-color-danger); }
.map-panels { display: grid; flex: 1; min-height: 0; min-width: 0; }
.map-viewport { min-height: 0; overflow: auto; position: relative; border-radius: 6px; background: #31363f; }
.map-empty { display: flex; align-items: center; justify-content: center; gap: 12px; height: 100%; color: #dce1e8; font-size: 13px; }
.map-viewport :deep([data-route-key="selected-resource"]) { filter: drop-shadow(0 0 2px white); }
.unmeasured { display: inline-flex; align-items: center; gap: 5px; }
.unmeasured i, .resource-list button i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; flex: none; }
.map-detail { margin: 3px 0 6px; }
.detail-selected { font-size: 12px; color: var(--el-text-color-secondary); }
.resource-list { min-height: 0; overflow: auto; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.resource-list table { width: 100%; border-collapse: collapse; font-size: 12px; }
.resource-list :is(th,td) { padding: 3px 8px; line-height: 17px; font-weight: 400; border-bottom: 1px solid var(--el-border-color-lighter); }
.resource-list thead th { position: sticky; top: 0; background: var(--el-fill-color-light); font-weight: 600; }
.resource-list :is(th,td):first-child { text-align: left; }
.resource-list :is(th,td):not(:first-child) { text-align: right; font-variant-numeric: tabular-nums; }
.resource-list button { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; text-align: left; }
.resource-list small { color: var(--el-text-color-secondary); font-size: 11px; }
.resource-list tr.selected { background: var(--el-color-primary-light-9); }
@media (max-width: 680px) {
    .utilization-map { padding: 11px; }
}
</style>
