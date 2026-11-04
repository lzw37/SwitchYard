<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowLeft, ArrowRight } from '@element-plus/icons-vue'
import { analysisTime, type AnalysisBin } from '../resultAnalysis'

const props = defineProps<{ bins: AnalysisBin[]; values: number[]; title: string; percent?: boolean }>()
const { t, locale } = useI18n()
const pageSize = 24
const page = ref(0)
watch(() => props.bins, () => { page.value = 0 })
const pageCount = computed(() => Math.ceil(props.bins.length / pageSize))
const items = computed(() => props.bins.slice(page.value * pageSize, (page.value + 1) * pageSize)
    .map((bin, i) => ({ ...bin, value: props.values[page.value * pageSize + i] ?? 0 })))
const scale = computed(() => props.percent ? 100 : Math.max(1, ...props.values))
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }))
const label = (value: number) => number.value.format(value) + (props.percent ? '%' : '')
const interval = (bin: AnalysisBin) => analysisTime(bin.startSeconds) + ' – ' + analysisTime(bin.endSeconds)
</script>

<template>
    <div v-if="items.length" class="interval-chart" :class="{ percent }">
        <div class="chart-heading">
            <div class="measure">{{ t(percent ? 'resultAnalysis.percent' : 'resultAnalysis.count') }}</div>
            <div v-if="pageCount > 1" class="chart-pages">
                <el-button size="small" :icon="ArrowLeft" circle :aria-label="t('resultAnalysis.previous')" :disabled="!page" @click="page--" />
                <span>{{ t('resultAnalysis.range', { first: page * pageSize + 1, last: page * pageSize + items.length, total: bins.length }) }}</span>
                <el-button size="small" :icon="ArrowRight" circle :aria-label="t('resultAnalysis.next')" :disabled="page + 1 >= pageCount" @click="page++" />
            </div>
        </div>
        <div class="chart-body" role="img" :aria-label="title">
            <div class="axis"><span>{{ label(scale) }}</span><span>{{ label(scale / 2) }}</span><span>{{ label(0) }}</span></div>
            <div class="scroller" tabindex="0" :aria-label="title">
                <div class="columns" :style="{ gridTemplateColumns: 'repeat(' + items.length + ', minmax(41px, 1fr))' }">
                    <div v-for="item in items" :key="item.startSeconds" class="column" :title="interval(item) + ' · ' + label(item.value)">
                        <div class="bar-area"><div class="bar" :style="{ height: (100 * item.value / scale) + '%' }"><span>{{ label(item.value) }}</span></div></div>
                        <div class="time">{{ analysisTime(item.startSeconds) }}</div>
                    </div>
                </div>
            </div>
        </div>
        <details class="chart-values">
            <summary>{{ t('resultAnalysis.values') }}</summary>
            <table><thead><tr><th>{{ t('resultAnalysis.chartStart') }}</th><th>{{ t('resultAnalysis.chartEnd') }}</th><th>{{ t(percent ? 'resultAnalysis.percent' : 'resultAnalysis.count') }}</th></tr></thead>
                <tbody><tr v-for="item in items" :key="item.startSeconds"><td>{{ analysisTime(item.startSeconds) }}</td><td>{{ analysisTime(item.endSeconds) }}</td><td>{{ label(item.value) }}</td></tr></tbody>
            </table>
        </details>
    </div>
    <el-empty v-else :description="t('resultAnalysis.noData')" />
</template>

<style scoped>
.interval-chart { --bar: #287fa8; display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; overflow: auto; }
.interval-chart.percent { --bar: #d07b3a; }
.chart-heading, .chart-pages { display: flex; align-items: center; gap: 8px; }
.chart-heading { min-height: 28px; justify-content: space-between; color: #526578; font-size: 12px; }
.chart-body { display: flex; flex: 1 0 155px; margin-top: 6px; }
.axis { flex: 0 0 43px; margin: 13px 0 20px; display: flex; flex-direction: column; justify-content: space-between; font-size: 11px; color: #647688; padding-right: 5px; text-align: right; }
.scroller { display: flex; overflow-x: auto; flex: 1; min-width: 0; padding-top: 20px; }
.columns { flex: 1; display: grid; min-width: max-content; }
.column { display: grid; grid-template-rows: minmax(0, 1fr) 27px; }
.bar-area { border-bottom: 1px solid #b6c7d1; background: linear-gradient(to bottom, #dce4ea 1px, transparent 1px); background-size: 100% 50%; display: flex; align-items: flex-end; justify-content: center; }
.bar { width: 58%; max-width: 42px; background: var(--bar); position: relative; border-radius: 3px 3px 0 0; }
.bar span { position: absolute; left: 50%; top: -16px; transform: translateX(-50%); white-space: nowrap; font-size: 10px; color: #3f5565; }
.time { min-height: 27px; padding: 6px 2px 0; text-align: center; font-size: 10px; color: #5b6f7f; font-variant-numeric: tabular-nums; }
.chart-values { font-size: 12px; margin-top: 9px; color: #587080; }
.chart-values[open] { flex: none; max-height: 45%; overflow-y: auto; }
.chart-values summary { cursor: pointer; width: fit-content; }
.chart-values table { margin-top: 8px; width: 100%; border-collapse: collapse; }
.chart-values th, .chart-values td { padding: 3px 8px; line-height: 17px; text-align: left; border-bottom: 1px solid #e5ecf0; }
</style>
