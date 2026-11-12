<template>
    <el-card class="solve-job-manager" shadow="never">
        <template #header>
            <div class="manager-heading"><strong :title="t('modelSolving.manager.hint')">{{ t('modelSolving.manager.title') }}</strong><span class="task-count">{{ total }}</span><el-button class="new-task" type="primary" :icon="Plus" size="small" :disabled="!instanceId || busy" :aria-label="t('modelSolving.workspace.newTask')" :title="t('modelSolving.workspace.newTask')" @click="emit('new')" /></div>
            <div class="manager-toolbar">
                <el-select v-model="status" :disabled="!instanceId || busy" :aria-label="t('modelSolving.fields.status')" :placeholder="t('modelSolving.manager.all')" size="small">
                    <el-option :label="t('modelSolving.manager.all')" value="" />
                    <el-option :label="t('modelSolving.manager.active')" value="active" />
                    <el-option v-for="value in ['draft', 'completed', 'failed', 'cancelled']" :key="value" :label="t('modelSolving.jobs.' + value)" :value="value" />
                </el-select>
                <el-button :icon="Refresh" :loading="loading" :disabled="!instanceId || busy" :aria-label="t('modelSolving.actions.refreshJob')" :title="t('modelSolving.actions.refreshJob')" size="small" @click="refresh(false)" />
            </div>
            <div class="manager-selection">
                <el-checkbox :model-value="allChecked" :indeterminate="indeterminate" :disabled="busy || loading || !eligibleJobs.length" size="small" @change="togglePage($event === true)">{{ t('modelSolving.manager.selectAllPage') }}</el-checkbox>
                <el-button type="danger" plain :icon="Delete" size="small" :disabled="busy || !selectedJobs.length" @click="emit('delete-selected', selectedJobs)">{{ t('modelSolving.manager.deleteSelected', { count: selectedJobs.length }) }}</el-button>
            </div>
        </template>
        <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" show-icon />
        <div v-loading="loading && !jobs.length" class="task-list" role="list" :aria-label="t('modelSolving.manager.title')">
            <el-empty v-if="!jobs.length" :description="instanceId ? t('modelSolving.empty.noJob') : t('capacityMain.placeholders.selectInstance')" :image-size="50" />
            <article v-for="row in jobs" :key="row.jobId" class="task-item" :class="{ 'is-selected': row.jobId === selectedJobId }" role="listitem">
                <el-checkbox class="task-checkbox" :model-value="isChecked(row.jobId)" :disabled="busy || loading || !canDeleteSolveJob(row)" :aria-label="t('modelSolving.manager.selectTask', { name: row.name || row.jobId })" :title="canDeleteSolveJob(row) ? '' : t('modelSolving.manager.deleteActiveHint')" @change="toggle(row, $event === true)" />
                <button class="task-open" type="button" :disabled="busy" :aria-pressed="row.jobId === selectedJobId" :aria-label="t('modelSolving.manager.open') + ' ' + (row.name || row.jobId)" @click="selectRow(row)">
                    <span class="task-title"><span class="task-name" :title="row.name || row.jobId">{{ row.name || row.jobId }}</span><el-tag class="task-status" :type="solveJobTagType(row.status)" size="small" :title="row.warnings?.join('\n') || row.progressMessage">{{ t('modelSolving.jobs.' + solveJobDisplayStatus(row)) }}</el-tag><span class="task-percent" :title="t(isTrainByTrainJob(row) ? 'modelSolving.progress.trainCountHint' : 'modelSolving.progress.estimateHint')">{{ solveJobTiming(row, now).percentage }}%</span></span>
                    <span class="task-details"><span class="task-agent" :title="row.agentName || row.agentId">{{ row.agentName || row.agentId || '—' }}</span><time class="task-time" :datetime="row.submittedAt || row.createdAt" :title="formatDate(row.submittedAt || row.createdAt, true)">{{ formatDate(row.submittedAt || row.createdAt) }}</time></span>
                </button>
            </article>
        </div>
        <el-pagination v-model:current-page="page" :page-size="10" :pager-count="5" :total="total" :disabled="busy" layout="prev, pager, next" small hide-on-single-page />
    </el-card>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { Delete, Plus, Refresh } from '@element-plus/icons-vue'
import axios from '@/utils/axios'
import { isTrainByTrainJob, solveJobDisplayStatus, solveJobTagType, solveJobTiming, type SolveJob } from '../solveJobs'
import { useSolveJobList } from '../useSolveJobList'
import { canDeleteSolveJob, useSolveJobSelection } from '../useSolveJobSelection'

const props = withDefaults(defineProps<{ instanceId: string; selectedJobId: string; busy: boolean; now: number; autoSelect?: boolean }>(), { autoSelect: true })
const emit = defineEmits<{ select: [jobId: string]; new: []; 'delete-selected': [jobs: SolveJob[]] }>()
const { t } = useI18n()
const { jobs, status, page, total, loading, loadError, refresh } = useSolveJobList({
    instanceId: () => props.instanceId,
    selectedJobId: () => props.selectedJobId,
    autoSelect: () => props.autoSelect,
    loadPage: async params => (await axios.get<{ items: SolveJob[]; total: number }>('/api/capacity-agents/jobs/page', { params })).data,
    onSelect: selectRow,
    loadErrorMessage: () => t('modelSolving.manager.loadFailed'),
})
const { selectedJobs, eligibleJobs, allChecked, indeterminate, toggle, togglePage, remove: removeFromSelection, isChecked } = useSolveJobSelection({
    instanceId: () => props.instanceId,
    status: () => status.value,
    jobs: () => jobs.value,
})
let timer: number | undefined
function selectRow(job: SolveJob) { if (!props.busy && job.instanceId === props.instanceId) emit('select', job.jobId) }
function formatDate(value: string, full = false) {
    const date = new Date(value)
    if (!Number.isFinite(date.getTime())) return '—'
    if (full) return date.toLocaleString()
    const pad = (part: number) => String(part).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
onMounted(() => { timer = window.setInterval(() => void refresh(), 3000) })
onBeforeUnmount(() => window.clearInterval(timer))
async function revealJob() { status.value = ''; page.value = 1; await refresh(false) }

defineExpose({ refresh, revealJob, removeFromSelection })
</script>

<style scoped>
.solve-job-manager { height: 100%; display: flex; flex-direction: column; min-width: 0; border-radius: 6px; }
.solve-job-manager :deep(.el-card__header) { padding: 10px; }
.solve-job-manager :deep(.el-card__body) { display: flex; flex-direction: column; flex: 1; min-height: 0; padding: 0; }
.manager-heading { display: flex; gap: 6px; align-items: center; color: #263d55; font-size: 13px; margin-bottom: 8px; }
.task-count { border-radius: 10px; min-width: 20px; padding: 1px 5px; text-align: center; color: #6b7f94; background: #eef2f6; font-size: 11px; }
.new-task { margin-left: auto; padding: 0 6px; }
.manager-toolbar { display: flex; gap: 6px; }
.manager-toolbar .el-select { flex: 1; min-width: 0; }
.manager-selection { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 4px 6px; margin-top: 6px; }
.manager-selection .el-checkbox { margin-right: 0; }
.task-list { overflow: auto; flex: 1; min-height: 0; padding: 6px; }
.task-item { display: flex; align-items: center; border: 1px solid #e8edf3; border-radius: 5px; margin-bottom: 5px; background: #fff; transition: border-color .15s, background .15s; overflow: hidden; }
.task-item:hover { border-color: #a9bfdc; }
.task-item.is-selected { border-color: #6892c2; background: #f0f6ff; box-shadow: inset 2px 0 #477baa; }
.task-checkbox { flex-shrink: 0; margin: 0 0 0 8px; }
.task-open { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 5px; border: 0; background: transparent; padding: 8px 10px; text-align: left; cursor: pointer; color: inherit; font: inherit; }
.task-open:focus-visible { outline: 2px solid #477baa; outline-offset: -2px; }
.task-open:disabled { cursor: wait; }
.task-title, .task-details { display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%; min-width: 0; }
.task-name, .task-agent { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-name { flex: 1; font-size: 12px; font-weight: 600; color: #3b526a; }
.task-status { flex-shrink: 0; }
.task-percent { flex-shrink: 0; font-size: 12px; font-variant-numeric: tabular-nums; color: #477baa; }
.task-agent { color: #718298; font-size: 11px; }
.task-time { flex-shrink: 0; color: #8492a4; font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.el-pagination { justify-content: center; padding: 6px 4px; border-top: 1px solid #e8edf3; }
</style>
