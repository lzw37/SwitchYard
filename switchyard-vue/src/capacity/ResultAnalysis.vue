<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { DataAnalysis, Histogram, MapLocation, Plus, Refresh, ScaleToOriginal } from '@element-plus/icons-vue'
import axios from '@/utils/axios'
import { useCapacityStore } from '@/stores/capacity'
import { useStationSchemeSelection } from './useStationSchemeSelection'
import AnalysisIntervalChart from './components/AnalysisIntervalChart.vue'
import ResultUtilizationMap from './components/ResultUtilizationMap.vue'
import {
    analysisTime, analysisWindow, type AnalysisComparison, type AnalysisPlan, type AnalysisReport,
    type AnalysisSummary, type AnalysisTemplate, type AnalysisWindow,
} from './resultAnalysis'

const props = defineProps<{ selectedInstanceId: string; active: boolean }>()
const { t, locale } = useI18n()
const text = (key: string) => t('resultAnalysis.' + key)
const capacity = useCapacityStore()
const modules = [
    { id: 'trains', icon: Histogram }, { id: 'utilization', icon: MapLocation },
    { id: 'bottlenecks', icon: DataAnalysis }, { id: 'comparison', icon: ScaleToOriginal },
] as const
const moduleId = ref<typeof modules[number]['id']>('trains')
const comparing = computed(() => moduleId.value === 'comparison')
const stationSchemeId = useStationSchemeSelection(() => props.selectedInstanceId)
const planId = ref('')
const schemes = ref<{ id: string; name: string }[]>([])
const plans = ref<{ operationPlanID: string; name: string }[]>([])
const plansSchemeId = ref('')
const scheme = computed(() => schemes.value.find(item => item.id === stationSchemeId.value))
const plan = computed(() => plansSchemeId.value === scheme.value?.id ? plans.value.find(item => item.operationPlanID === planId.value) : undefined)
const report = shallowRef<AnalysisReport | null>(null)
const comparedPlans = ref<AnalysisPlan[]>([])
const comparisonLabels = ref<Record<string, { stationSchemeName: string; operationPlanName: string }>>({})
const comparisonKey = (item: AnalysisPlan) => JSON.stringify([item.stationSchemeId, item.operationPlanId])
const labeledComparedPlans = computed(() => comparedPlans.value.map(item => ({ ...item, ...comparisonLabels.value[comparisonKey(item)],
    stationSchemeName: schemes.value.find(scheme => scheme.id === item.stationSchemeId)?.name || comparisonLabels.value[comparisonKey(item)]?.stationSchemeName || item.stationSchemeName,
})))
const comparison = shallowRef<AnalysisComparison[]>([])
const busySchemes = ref(false), busyPlans = ref(false), busyReport = ref(false), busyComparison = ref(false)
const schemeError = ref(''), planError = ref(''), reportError = ref(''), compareError = ref('')
const formStart = ref('00:00'), formEnd = ref('24:00'), formStep = ref<number | undefined>(60)
const applied = ref<AnalysisWindow>({ startSeconds: 0, endSeconds: 86400, stepMinutes: 60 })
const invalidWindow = ref(false)
const refreshIndex = ref(0)
const planRevision = computed(() => capacity.operationPlanUpdate?.instanceID === props.selectedInstanceId ? capacity.operationPlanUpdate.revision : 0)
const isSelected = computed(() => comparedPlans.value.some(item => item.stationSchemeId === scheme.value?.id && item.operationPlanId === plan.value?.operationPlanID))
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }))
const percent = (value: number | null) => value == null ? text('noValue') : number.value.format(value) + '%'
const templateName = (row: AnalysisTemplate) => row.templateId === null ? text('unbound') : row.name || row.templateId
const templateKey = (row: AnalysisTemplate) => row.templateId === null ? 'unbound' : 'template:' + row.templateId
const metricKeys = ['planTrainCount', 'trainCount', 'untimedTrainCount', 'trainsPerHour', 'movementCount', 'routeUseCount', 'usedRouteCount',
    'meanCellUtilizationPercent', 'peakCellUtilizationPercent', 'meanSwitchUtilizationPercent', 'peakSwitchUtilizationPercent', 'busiestCellName'] as const
function metric(summary: AnalysisSummary, key: typeof metricKeys[number]) {
    if (key === 'busiestCellName') return summary.busiestCellName || summary.busiestCellId || text('noValue')
    if (key.endsWith('Percent')) return percent(summary[key])
    return number.value.format(summary[key] ?? 0)
}
function errorText(error: unknown, fallback: string): string {
    const body: unknown = axios.isAxiosError(error) ? error.response?.data : null
    if (typeof body === 'string' && body.length < 350) return body || text(fallback)
    if (body && typeof body === 'object' && 'message' in body && typeof body.message === 'string') return body.message
    return text(fallback)
}

watch([() => props.active, () => props.selectedInstanceId, refreshIndex], async ([active, instanceID], _, onCleanup) => {
    schemes.value = []; schemeError.value = ''; busySchemes.value = false
    if (!active || !instanceID) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    busySchemes.value = true
    try {
        const { data } = await axios.get<typeof schemes.value>('/StationLayout/GetStationSchemes', { params: { instanceID }, signal: controller.signal })
        if (controller.signal.aborted) return
        schemes.value = data
        if (data.length && !stationSchemeId.value) stationSchemeId.value = data[0]!.id
    } catch (error) {
        if (!controller.signal.aborted) schemeError.value = errorText(error, 'schemeListError')
    } finally { if (!controller.signal.aborted) busySchemes.value = false }
}, { immediate: true })

// Names are reference data; refreshing them must not replace the user's comparison selection.
watch([() => props.active, () => props.selectedInstanceId, () => comparedPlans.value.map(comparisonKey).join('|'), refreshIndex, planRevision],
    async ([active, instanceID], _, onCleanup) => {
        if (!active || !instanceID || !comparedPlans.value.length) return
        const selected = comparedPlans.value.slice()
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        const labels: typeof comparisonLabels.value = {}
        await Promise.all([...new Set(selected.map(item => item.stationSchemeId))].map(async stationSchemeID => {
            try {
                const { data } = await axios.get<typeof plans.value>('/OperationPlan/GetOperationPlans', {
                    params: { instanceID, stationSchemeID }, signal: controller.signal,
                })
                for (const item of selected.filter(item => item.stationSchemeId === stationSchemeID)) {
                    labels[comparisonKey(item)] = {
                        stationSchemeName: schemes.value.find(scheme => scheme.id === stationSchemeID)?.name || item.stationSchemeName,
                        operationPlanName: data.find(plan => plan.operationPlanID === item.operationPlanId)?.name || item.operationPlanName,
                    }
                }
            } catch { /* Keep existing labels on a transient failure or a removed plan. */ }
        }))
        if (!controller.signal.aborted) comparisonLabels.value = { ...comparisonLabels.value, ...labels }
    }, { immediate: true })

watch([() => props.active, () => props.selectedInstanceId, () => scheme.value?.id, planRevision], async ([active, instanceID, stationSchemeID], _, onCleanup) => {
    plans.value = []; plansSchemeId.value = ''; planError.value = ''; busyPlans.value = false
    if (!active || !instanceID || !stationSchemeID) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    busyPlans.value = true
    try {
        const { data } = await axios.get<typeof plans.value>('/OperationPlan/GetOperationPlans', { params: { instanceID, stationSchemeID }, signal: controller.signal })
        if (controller.signal.aborted) return
        plans.value = data; plansSchemeId.value = stationSchemeID
        if (!data.some(item => item.operationPlanID === planId.value)) {
            planId.value = (data.find(item => item.operationPlanID === 'default') || data[0])?.operationPlanID || ''
        }
    } catch (error) {
        if (!controller.signal.aborted) planError.value = errorText(error, 'planListError')
    } finally { if (!controller.signal.aborted) busyPlans.value = false }
}, { immediate: true })

watch([() => props.active, comparing, () => props.selectedInstanceId, () => scheme.value?.id, () => plan.value?.operationPlanID, applied, planRevision],
    async ([active, compare, instanceId, stationSchemeId, operationPlanId, window], _, onCleanup) => {
        report.value = null; reportError.value = ''; busyReport.value = false
        if (!active || compare || !instanceId || !stationSchemeId || !operationPlanId) return
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        busyReport.value = true
        try {
            const { data } = await axios.post<AnalysisReport>('/OperationPlan/GetResultAnalysis',
                { instanceId, stationSchemeId, operationPlanId, ...window }, { signal: controller.signal })
            if (!controller.signal.aborted) report.value = data
        } catch (error) {
            if (!controller.signal.aborted) reportError.value = errorText(error, 'loadError')
        } finally { if (!controller.signal.aborted) busyReport.value = false }
    }, { immediate: true })

watch([() => props.active, comparing, () => props.selectedInstanceId, comparedPlans, applied, planRevision],
    async ([active, compare, instanceId, selected, window], _, onCleanup) => {
        comparison.value = []; compareError.value = ''; busyComparison.value = false
        if (!active || !compare || !instanceId || selected.length < 2) return
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        busyComparison.value = true
        try {
            const { data } = await axios.post<{ items: AnalysisComparison[] }>('/OperationPlan/CompareResultAnalysis', {
                instanceId, ...window, plans: selected.map(({ stationSchemeId, operationPlanId }) => ({ stationSchemeId, operationPlanId })),
            }, { signal: controller.signal })
            if (!controller.signal.aborted) comparison.value = data.items
        } catch (error) {
            if (!controller.signal.aborted) compareError.value = errorText(error, 'loadError')
        } finally { if (!controller.signal.aborted) busyComparison.value = false }
    }, { immediate: true })

function applyFilters() {
    const window = analysisWindow(formStart.value, formEnd.value, formStep.value)
    invalidWindow.value = !window
    if (!window) return
    applied.value = window
    refreshIndex.value++
}
function addPlan() {
    if (!scheme.value || !plan.value || isSelected.value || comparedPlans.value.length >= 12) return
    comparedPlans.value = [...comparedPlans.value, { stationSchemeId: scheme.value.id, stationSchemeName: scheme.value.name,
        operationPlanId: plan.value.operationPlanID, operationPlanName: plan.value.name }]
}
function removePlan(plan: AnalysisPlan) {
    comparedPlans.value = comparedPlans.value.filter(item => item.stationSchemeId !== plan.stationSchemeId || item.operationPlanId !== plan.operationPlanId)
}

const selectedTemplate = ref<string>(), selectedCell = ref(''), routeFilter = ref('')
watch(report, data => {
    if (!data) return
    if (!data.templates.some(row => templateKey(row) === selectedTemplate.value)) {
        const mostFrequent = data.templates.reduce<AnalysisTemplate | undefined>((best, row) =>
            !best || row.count > best.count ? row : best, undefined)
        selectedTemplate.value = mostFrequent && templateKey(mostFrequent)
    }
    if (!data.cells.some(cell => cell.id === selectedCell.value)) {
        selectedCell.value = data.summary.busiestCellId || data.cells[0]?.id || ''
    }
})
const templateRow = computed(() => report.value?.templates.find(row => templateKey(row) === selectedTemplate.value))
const cellRow = computed(() => report.value?.cells.find(cell => cell.id === selectedCell.value))
const filteredRoutes = computed(() => {
    const query = routeFilter.value.trim().toLocaleLowerCase()
    return report.value?.routes.filter(route => !query || (route.name + ' ' + route.id).toLocaleLowerCase().includes(query)) ?? []
})
</script>

<template>
    <section class="analysis-workspace">
        <aside class="analysis-sidebar">
            <h2>{{ text('title') }}</h2>
            <nav :aria-label="text('nav')">
                <button v-for="entry in modules" :key="entry.id" type="button" :class="{ active: moduleId === entry.id }"
                    :aria-current="moduleId === entry.id ? 'page' : undefined" @click="moduleId = entry.id">
                    <el-icon><component :is="entry.icon" /></el-icon><span>{{ text(entry.id) }}</span>
                </button>
            </nav>
        </aside>
        <main class="analysis-main">
            <section class="analysis-card filter-card">
                <form class="filters" @submit.prevent="applyFilters">
                    <h3 :title="text('currentWindow') + ' · ' + analysisTime(applied.startSeconds) + ' – ' + analysisTime(applied.endSeconds)">{{ text('scope') }}</h3>
                    <label class="select-field"><span>{{ text('scheme') }}</span>
                        <el-select v-model="stationSchemeId" :aria-label="text('scheme')" filterable :loading="busySchemes" :disabled="!schemes.length">
                            <el-option v-for="item in schemes" :key="item.id" :value="item.id" :label="item.name || item.id" />
                            <el-option v-if="stationSchemeId && !schemes.some(item => item.id === stationSchemeId)" :value="stationSchemeId" :label="t('stationLayout.placeholders.missingStationScheme')" disabled />
                        </el-select>
                    </label>
                    <label class="select-field"><span>{{ text('plan') }}</span>
                        <el-select v-model="planId" :aria-label="text('plan')" filterable :loading="busyPlans" :disabled="!plans.length">
                            <el-option v-for="item in plans" :key="item.operationPlanID" :value="item.operationPlanID" :label="item.name || item.operationPlanID" />
                        </el-select>
                    </label>
                    <label class="time-field"><span>{{ text('start') }}</span><el-input v-model="formStart" :aria-label="text('start')" placeholder="00:00" /></label>
                    <label class="time-field"><span>{{ text('end') }}</span><el-input v-model="formEnd" :aria-label="text('end')" placeholder="24:00" /></label>
                    <label class="step-field"><span>{{ text('step') }}</span><el-input-number v-model="formStep" :aria-label="text('step')" :min="1" :max="1440" controls-position="right" step-strictly /></label>
                    <el-button native-type="submit" :icon="Refresh" size="small">{{ text('apply') }}</el-button>
                </form>
                <el-alert v-if="invalidWindow || schemeError || planError" :title="invalidWindow ? text('invalidWindow') : schemeError || planError" type="error" :closable="false" />
            </section>
            <template v-if="comparing">
                <section class="analysis-card">
                    <div class="heading"><h3>{{ text('selectedPlans') }} <small>{{ comparedPlans.length }} / 12</small></h3>
                        <el-button :icon="Plus" type="primary" plain size="small" :disabled="!plan || isSelected || comparedPlans.length >= 12" @click="addPlan">
                            {{ text(isSelected ? 'inComparison' : 'addPlan') }}</el-button></div>
                    <div class="plan-chips"><el-tag v-for="item in labeledComparedPlans" :key="JSON.stringify([item.stationSchemeId, item.operationPlanId])" closable
                        @close="removePlan(item)">{{ item.stationSchemeName || item.stationSchemeId }} / {{ item.operationPlanName || item.operationPlanId }}</el-tag></div>
                </section>
                <section class="analysis-card data-panel comparison-panel">
                    <div class="heading"><h3>{{ text('compareTable') }}</h3></div>
                    <el-alert v-if="compareError" :title="compareError" type="error" :closable="false" />
                    <p v-else-if="busyComparison" class="state" role="status">{{ text('loading') }}</p>
                    <el-empty v-else-if="!comparison.length" :description="text('selectMore')" />
                    <div v-else class="table-scroll"><table class="comparison-table"><thead><tr><th>{{ text('indicator') }}</th>
                        <th v-for="item in comparison" :key="JSON.stringify([item.stationSchemeId, item.operationPlanId])">
                            <span>{{ item.stationSchemeName || item.stationSchemeId }}</span>{{ item.operationPlanName || item.operationPlanId }}</th></tr></thead>
                        <tbody><tr v-for="key in metricKeys" :key="key"><th>{{ text(key === 'trainCount' ? 'windowTrains' : key) }}</th>
                            <td v-for="item in comparison" :key="JSON.stringify([item.stationSchemeId, item.operationPlanId])">{{ metric(item.summary, key) }}</td></tr></tbody>
                    </table></div>
                </section>
            </template>
            <el-alert v-else-if="reportError" :title="reportError" type="error" :closable="false" />
            <p v-else-if="busyReport || busySchemes || busyPlans" class="state" role="status">{{ text('loading') }}</p>
            <el-empty v-else-if="!report" :description="text('noScope')" />
            <template v-else-if="moduleId === 'trains'">
                <div class="metrics">
                    <div v-for="key in (['planTrainCount','trainCount','movementCount','routeUseCount'] as const)" :key="key" class="metric">
                        <span>{{ text(key === 'trainCount' ? 'windowTrains' : key) }}</span><strong>{{ metric(report.summary, key) }}</strong>
                    </div>
                </div>
                <div class="report-grid">
                    <section class="analysis-card data-panel"><div class="heading"><h3>{{ text('templateTotals') }}</h3></div>
                        <div class="table-scroll"><table><thead><tr><th>{{ text('template') }}</th><th>{{ text('planTrainCount') }}</th><th>{{ text('windowTrains') }}</th><th>{{ text('untimedTrainCount') }}</th></tr></thead>
                            <tbody><tr v-for="row in report.templates" :key="templateKey(row)" :class="{ selected: templateKey(row) === selectedTemplate }">
                                <td><button class="row-button" type="button" @click="selectedTemplate = templateKey(row)">{{ templateName(row) }}</button></td><td>{{ row.planTrainCount }}</td><td>{{ row.count }}</td><td>{{ row.untimedCount }}</td>
                            </tr></tbody></table></div>
                        <p v-if="!report.templates.length" class="hint">{{ text('noData') }}</p>
                    </section>
                    <section class="analysis-card data-panel"><div class="heading"><h3>{{ text('trainDistribution') }}</h3>
                        <el-select v-if="report.templates.length" v-model="selectedTemplate" :aria-label="text('template')" size="small" filterable class="detail-select">
                            <el-option v-for="row in report.templates" :key="templateKey(row)" :label="templateName(row)" :value="templateKey(row)" /></el-select></div>
                        <AnalysisIntervalChart v-if="templateRow" :bins="report.bins" :values="templateRow.counts" :title="templateName(templateRow)" />
                        <el-empty v-else :description="text('noData')" />
                    </section>
                </div>
                <section class="analysis-card data-panel table-panel"><div class="heading"><h3>{{ text('routeCounts') }}</h3>
                    <el-input v-model="routeFilter" clearable size="small" class="route-filter" :placeholder="text('filterRoutes')" :aria-label="text('filterRoutes')" /></div>
                    <div v-if="filteredRoutes.length" class="table-scroll"><table><thead><tr><th>{{ text('route') }}</th><th>ID</th><th>{{ text('uses') }}</th></tr></thead>
                        <tbody><tr v-for="route in filteredRoutes" :key="route.id"><td>{{ route.name || route.id }}</td><td>{{ route.id }}</td><td>{{ route.count }}</td></tr></tbody>
                    </table></div>
                    <p v-else class="hint">{{ text(report.routes.length ? 'noData' : 'noRoutes') }}</p>
                </section>
            </template>
            <ResultUtilizationMap v-else-if="moduleId === 'utilization'" :instance-id="selectedInstanceId" :station-scheme-id="report.stationSchemeId" :cells="report.cells" :switches="report.switches" />
            <template v-else-if="moduleId === 'bottlenecks'">
                <section class="analysis-card data-panel chart-panel"><div class="heading"><h3>{{ text('cellChart') }}</h3>
                    <el-select v-if="report.cells.length" v-model="selectedCell" size="small" filterable :aria-label="text('cell')" class="detail-select">
                        <el-option v-for="row in report.cells" :key="row.id" :label="row.name || row.id" :value="row.id" /></el-select></div>
                    <AnalysisIntervalChart v-if="cellRow" :bins="report.bins" :values="cellRow.binPercentages" :title="cellRow.name || cellRow.id" percent />
                    <el-empty v-else :description="text('noCells')" />
                </section>
                <section v-if="report.cells.length" class="analysis-card data-panel table-panel"><div class="heading"><h3>{{ text('cellTotals') }}</h3></div>
                    <div class="table-scroll"><table><thead><tr><th>{{ text('cell') }}</th><th>ID</th><th>{{ text('busyTime') }}</th><th>{{ text('percent') }}</th></tr></thead>
                        <tbody><tr v-for="row in report.cells" :key="row.id" :class="{ selected: row.id === selectedCell }">
                            <td><button class="row-button" type="button" @click="selectedCell = row.id">{{ row.name || row.id }}</button></td>
                            <td>{{ row.id }}</td><td>{{ number.format(row.busySeconds) }}</td><td>{{ percent(row.utilizationPercent) }}</td></tr></tbody></table></div>
                </section>
            </template>
        </main>
    </section>
</template>

<style scoped>
.analysis-workspace { height: 100%; min-width: 0; display: grid; grid-template-columns: minmax(142px, 188px) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); overflow: hidden; background: #f4f7f9; color: #233c50; }
.analysis-sidebar { padding: 20px 10px; background: #fff; border-right: 1px solid #dce5eb; overflow-y: auto; }
.analysis-sidebar h2 { font-size: 16px; margin: 0 8px 18px; }
.analysis-sidebar nav { display: grid; gap: 5px; }
.analysis-sidebar button { border: 0; background: transparent; border-left: 3px solid transparent; border-radius: 4px; padding: 7px 8px; display: flex; align-items: center; gap: 9px; text-align: start; color: #536979; font: inherit; font-size: 13px; cursor: pointer; }
.analysis-sidebar button:hover { background: #f0f5f8; }
.analysis-sidebar button.active { color: #116e87; background: #e8f3f6; border-left-color: #188397; font-weight: 600; }
.analysis-main { min-width: 0; overflow: auto; display: flex; flex-direction: column; gap: 12px; padding: 14px; }
.analysis-main > * { flex-shrink: 0; }
.analysis-main > .el-empty, .analysis-main > .state { flex: 1; align-content: center; }
.analysis-card { min-width: 0; padding: 12px; border: 1px solid #dce5ea; border-radius: 8px; background: #fff; }
.heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.heading { margin-bottom: 12px; }
.heading h3 { margin: 0; font-size: 14px; font-weight: 650; }
.heading small { margin-inline-start: 8px; color: #647888; font-weight: 450; }
.filters { display: flex; align-items: center; gap: 8px; overflow-x: auto; white-space: nowrap; padding: 2px; }
.filters h3 { flex: none; margin: 0; font-size: 14px; }
.filters label { display: flex; align-items: center; gap: 4px; flex: none; font-size: 12px; color: #526676; }
.filters .select-field { flex: 1 0 auto; }
.select-field .el-select { min-width: 100px; width: 100%; }
.time-field .el-input { width: 66px; }
.step-field .el-input-number { width: 76px; }
.filters .el-button { flex: none; }
.hint { margin: 7px 0 0; font-size: 12px; line-height: 1.55; color: #627684; }
.filter-card .el-alert { margin-top: 9px; }
.metrics { display: flex; flex-wrap: wrap; gap: 6px; }
.metric { flex: 1 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 8px; white-space: nowrap; line-height: 20px; border: 1px solid #dbe5e9; border-radius: 6px; background: #fff; padding: 3px 10px; }
.metric span { color: #566c7a; font-size: 12px; }
.metric strong { color: #19495d; font-size: 16px; font-variant-numeric: tabular-nums; }
.report-grid { min-height: 0; flex: 3 0 260px; display: grid; grid-template-rows: minmax(0, 1fr); grid-template-columns: minmax(225px, 0.8fr) minmax(0, 1.8fr); gap: 12px; }
.data-panel { display: flex; flex-direction: column; min-height: 0; }
.data-panel > .heading { flex: none; }
.data-panel > .el-empty { flex: 1; overflow: auto; }
.chart-panel { flex: 3 0 260px; }
.table-panel { flex: 2 0 145px; }
.comparison-panel { flex: 1 0 180px; }
.table-scroll { flex: 1; min-height: 0; overflow: auto; }
.table-scroll table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 12px; font-variant-numeric: tabular-nums; }
.table-scroll th, .table-scroll td { text-align: start; padding: 3px 8px; line-height: 17px; border-bottom: 1px solid #e5ebef; }
.table-scroll thead th { position: sticky; top: 0; z-index: 1; background: #f2f6f8; color: #486171; font-weight: 550; }
.table-scroll tbody tr.selected td { background: #eaf5f7; }
.row-button { border: 0; background: none; color: #16718b; font: inherit; padding: 0; cursor: pointer; text-align: start; }
.row-button:hover { text-decoration: underline; }
.detail-select { width: min(220px, 100%); }
.route-filter { width: min(230px, 100%); }
.state { color: #617685; padding: 20px; margin: 0; text-align: center; }
.plan-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.comparison-table th, .comparison-table td { min-width: 145px; }
.comparison-table th span { display: block; font-weight: 400; color: #637c8a; font-size: 11px; }
.comparison-table tbody th { background: #f8fafb; font-weight: 500; }
.comparison-table :is(th, td):first-child { position: sticky; left: 0; }
.comparison-table thead th:first-child { z-index: 2; }
@media (max-width: 1000px) {
    .report-grid { flex-basis: 405px; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(130px, 1fr) minmax(250px, 2fr); }
}
@media (max-width: 680px) {
    .analysis-workspace { grid-template-columns: 84px minmax(0, 1fr); }
    .analysis-sidebar { padding: 12px 3px; }
    .analysis-sidebar button { flex-direction: column; gap: 4px; text-align: center; font-size: 11px; }
    .analysis-sidebar h2 { font-size: 13px; margin: 0 3px 13px; text-align: center; }
    .analysis-main { padding: 8px; }
    .analysis-card { padding: 11px; }
}
</style>
