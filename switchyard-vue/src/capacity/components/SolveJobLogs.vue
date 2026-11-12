<template>
    <section class="solve-job-logs">
        <div class="log-toolbar"><span class="log-state"><span class="log-lamp" :class="{ 'is-live': running || syncing }" />{{ t(running ? 'modelSolving.logs.live' : syncing ? 'modelSolving.logs.syncing' : 'modelSolving.logs.history') }}<span v-if="entries.length"> · {{ t('modelSolving.logs.lineCount', { count: entries.length }) }}</span></span><el-checkbox v-model="followLatest" size="small">{{ t('modelSolving.logs.follow') }}</el-checkbox><ActionButton :icon="Refresh" :label="t('modelSolving.logs.refresh')" :loading="loading" :disabled="!jobId" @click="refresh" /><ActionButton :icon="Download" :label="t('modelSolving.logs.download')" :disabled="!entries.length || loading || hasMore || complete === false" @click="download" /></div>
        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
        <div ref="viewport" v-loading="loading && !entries.length" class="log-viewport" tabindex="0" role="region" :aria-label="t('modelSolving.logs.title')" @scroll="onScroll">
            <div v-if="entries.length" class="log-spacer" :style="{ height: entries.length * rowHeight + 'px' }"><div class="log-window" :style="{ paddingTop: start * rowHeight + 'px' }"><div v-for="entry in visibleEntries" :key="entry.sequence" class="log-line"><time :datetime="entry.timestamp">{{ formatTime(entry.timestamp) }}</time><span>{{ cleanText(entry.text) || ' ' }}</span></div></div></div>
            <div v-else-if="!loading" class="log-empty">{{ t(jobId ? 'modelSolving.logs.empty' : 'modelSolving.logs.selectTask') }}</div>
        </div>
    </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Download, Refresh } from '@element-plus/icons-vue'
import ActionButton from '@/components/ui/ActionButton.vue'
import axios from '@/utils/axios'
import { isSolveJobActive, type SolveJobStatus } from '../solveJobs'
import { useSolveJobLogs, type SolveLogPage } from '../useSolveJobLogs'

const props = defineProps<{ jobId: string; instanceId: string; name?: string; status?: SolveJobStatus; enabled: boolean }>()
const { t } = useI18n()
const { entries, loading, error, hasMore, complete, refresh } = useSolveJobLogs({
    jobId: () => props.jobId, instanceId: () => props.instanceId, enabled: () => props.enabled,
    loadPage: async (jobId, after, signal) => (await axios.get<SolveLogPage>('/api/capacity-agents/jobs/' + encodeURIComponent(jobId) + '/logs', { params: { after, limit: 1000 }, signal })).data,
    errorMessage: () => t('modelSolving.logs.loadFailed'),
})
const running = computed(() => props.status !== undefined && isSolveJobActive(props.status))
const syncing = computed(() => !running.value && complete.value === false)
const viewport = ref<HTMLElement>()
const followLatest = ref(true), scrollTop = ref(0), viewportHeight = ref(400)
const rowHeight = 20
const start = computed(() => Math.max(0, Math.floor(scrollTop.value / rowHeight) - 10))
const visibleEntries = computed(() => entries.value.slice(start.value, start.value + Math.ceil(viewportHeight.value / rowHeight) + 20))
let timer: number | undefined, observer: ResizeObserver | undefined, frame: number | undefined
let adjustingScroll = false
async function scrollToLatest() {
    if (!followLatest.value) return
    adjustingScroll = true
    await nextTick()
    if (viewport.value) { viewport.value.scrollTop = viewport.value.scrollHeight; scrollTop.value = viewport.value.scrollTop }
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
        if (followLatest.value && viewport.value) { viewport.value.scrollTop = viewport.value.scrollHeight; scrollTop.value = viewport.value.scrollTop }
        adjustingScroll = false
    })
}
function onScroll() {
    const element = viewport.value
    if (!element) return
    scrollTop.value = element.scrollTop
    if (!adjustingScroll && element.scrollHeight - element.clientHeight - element.scrollTop > 40) followLatest.value = false
}
function formatTime(value: string) { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString() : value }
function cleanText(value: string) { return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') }
function download() {
    const text = entries.value.map(entry => '[' + formatTime(entry.timestamp) + '] ' + cleanText(entry.text)).join('\n')
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a'); link.href = url; link.download = (props.name || props.jobId).replace(/[\\/:*?"<>|]/g, '_') + '.log'; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
}
watch(() => entries.value.length, () => { void scrollToLatest() }, { flush: 'sync' })
watch(followLatest, value => { if (value) void scrollToLatest() })
watch([() => props.jobId, () => props.instanceId, () => props.enabled], () => { followLatest.value = true; scrollTop.value = 0 }, { flush: 'sync' })
watch(() => props.status, () => { void refresh() }) // Includes a final read after completion.
onMounted(() => {
    observer = new ResizeObserver(([entry]) => { if (entry) { viewportHeight.value = entry.contentRect.height; void scrollToLatest() } })
    if (viewport.value) observer.observe(viewport.value)
    timer = window.setInterval(() => { if (props.enabled && (running.value || hasMore.value || complete.value === false)) void refresh() }, 250)
})
onBeforeUnmount(() => { observer?.disconnect(); window.clearInterval(timer); if (frame !== undefined) cancelAnimationFrame(frame) })
</script>

<style scoped>
.solve-job-logs { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 8px; }
.log-toolbar { display: flex; align-items: center; gap: 8px; min-height: 24px; flex-wrap: wrap; }
.log-state { margin-right: auto; color: #718298; font-size: 11px; }
.log-lamp { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #93a0b1; margin-right: 5px; }
.log-lamp.is-live { background: #38a675; }
.log-toolbar :deep(.el-checkbox) { margin-right: 0; }
.log-toolbar :deep(.el-checkbox__label) { font-size: 11px; }
.log-viewport { flex: 1; min-height: 180px; overflow: auto; overflow-anchor: none; background: #121c2a; color: #d2dce8; border-radius: 5px; padding: 8px 10px; box-sizing: border-box; font: 12px/20px ui-monospace, Consolas, monospace; }
.log-viewport:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
.log-spacer { min-width: 100%; width: max-content; }
.log-window { box-sizing: border-box; }
.log-line { height: 20px; white-space: pre; }
.log-line time { color: #7d93ac; margin-right: 12px; }
.log-empty { color: #91a3b7; padding: 20px 8px; text-align: center; }
</style>
