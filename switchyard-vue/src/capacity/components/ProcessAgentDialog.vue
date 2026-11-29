<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Connection, MagicStick, Refresh } from '@element-plus/icons-vue'
import { useAuthStore } from '@/stores/auth'
import { createClientId } from '@/utils/clientId'
import { activityLabels, api, type ActivityType, type ProcessScope, type ProcessTemplate } from '../operationProcess'
import { hasBatchOutput, inferLegacyRetryCounts, processAgentApi, processAgentSchemaVersion, type ProcessAgentBatchCheck, type ProcessAgentContext, type ProcessAgentDraftResult, type ProcessAgentMemoryUse, type ProcessAgentProgress, type ProcessAgentProposal, type ProcessAgentRetry, type ProcessAgentRetryCounts, type ProcessAgentReviewBatch, type ProcessAgentStationType, type SavedBatchSource } from '../processAgent'
import { projectGeneratedDiagram } from '../processAgentDiagram'
import ProcessDiagram from './ProcessDiagram.vue'
import ProcessFeasibilityReport from './ProcessFeasibilityReport.vue'

const props = defineProps<{ scope: ProcessScope; proposal?: ProcessAgentProposal | null; savedSource?: SavedBatchSource | null; pendingBatch?: ProcessAgentReviewBatch | null; batchCheckSignal?: AbortSignal }>()
const emit = defineEmits<{
    close: []
    batch: [value: ProcessAgentReviewBatch | null]
    saved: [templates: ProcessTemplate[], selectedIndex: number, station: ProcessAgentContext]
}>()
const { locale } = useI18n()
function ui(zh: string, en: string) { return locale.value.startsWith('en') ? en : zh }

const retained = !props.savedSource && !props.proposal && props.pendingBatch?.instanceID === props.scope.instanceID &&
    props.pendingBatch.stationSchemeID === props.scope.stationSchemeID ? props.pendingBatch : null
const description = ref(props.proposal?.intent.description || props.proposal?.intent.name || retained?.description || '')
const agentID = ref(retained?.agentID || '')
const auth = useAuthStore()
const stationPreferenceKey = computed(() => {
    const username = auth.username.trim().toLowerCase()
    const { instanceID, stationSchemeID } = props.scope
    if (props.proposal || !username || !instanceID || !stationSchemeID) return ''
    return 'capacity:process-agent:station-type:' + JSON.stringify([username, instanceID, stationSchemeID])
})
const selectedStationType = ref<ProcessAgentStationType | 'auto'>('auto')
watch(stationPreferenceKey, key => {
    let stored: string | null = null
    try { if (key) stored = localStorage.getItem(key) } catch { /* Storage is optional. */ }
    selectedStationType.value = stored === 'high-speed' || stored === 'district' || stored === 'other' ? stored : 'auto'
}, { immediate: true, flush: 'sync' })
if (retained) selectedStationType.value = retained.stationType
const stationType = computed({
    get: () => selectedStationType.value,
    set(value: ProcessAgentStationType | 'auto') {
        selectedStationType.value = value
        const key = stationPreferenceKey.value
        if (!key) return
        try {
            if (value === 'auto') localStorage.removeItem(key)
            else localStorage.setItem(key, value)
        } catch { /* Keep the current selection when browser storage is unavailable. */ }
    },
})
const parameterSetID = ref(retained?.calculationParameterSetID || '')
const context = shallowRef<ProcessAgentContext | null>(null)
const singleDraft = shallowRef<ProcessAgentDraftResult | null>(null)
const batch = shallowRef<ProcessAgentReviewBatch | null>(null)
interface DraftTab { index: number; draft: ProcessAgentDraftResult; accepted?: boolean }
const liveTabs = shallowRef<DraftTab[]>([])
const liveIndex = ref(0)
const savedDraft = computed(() => batch.value?.drafts[batch.value.selectedIndex] ?? singleDraft.value)
const error = ref('')
const staleContext = ref(false)
const activeTab = ref('routes')
const routeSearch = ref('')
const loading = ref(false)
const generating = ref(false)
const draftTabs = computed<DraftTab[]>(() => generating.value ? liveTabs.value :
    (batch.value?.drafts ?? (singleDraft.value ? [singleDraft.value] : [])).map((draft, index) => ({ index, draft })))
const result = computed(() => generating.value ? liveTabs.value.find(tab => tab.index === liveIndex.value)?.draft ?? null : savedDraft.value)
const reviewDiagram = computed(() => result.value?.template ?? projectGeneratedDiagram(result.value, props.scope, context.value?.catalog))
const checkProgressLabel = computed(() => {
    if (generating.value || !batch.value) return ''
    const checks = batch.value.drafts.flatMap(draft => draft.batchCheck ? [draft.batchCheck] : [])
    if (!checks.length) return ''
    const done = checks.filter(check => check.state !== 'queued' && check.state !== 'running').length
    return ui(`合法性检测 · 已处理 ${done}/${checks.length} 份`, `Feasibility check · ${done}/${checks.length} items processed`)
})
function draftTabName(index: number) { return index === 0 ? 'proposal' : `proposal-${index + 1}` }
function handleDraftProgress(update: ProcessAgentProgress) {
    if (update.retry?.scope === 'batch') {
        liveTabs.value = []
        liveIndex.value = 0
        activeTab.value = 'routes'
    }
    if (update.stage !== 'preview' || !update.itemIndex || update.draft?.schemaVersion !== processAgentSchemaVersion) return
    const index = update.itemIndex - 1
    if (!liveTabs.value.length) {
        liveIndex.value = index
        activeTab.value = draftTabName(index)
    }
    const entry = { index, draft: update.draft, accepted: update.accepted }
    liveTabs.value = [...liveTabs.value.filter(tab => tab.index !== index), entry].sort((a, b) => a.index - b.index)
}
function switchReviewTab(name: string | number) {
    const tab = draftTabs.value.find(tab => draftTabName(tab.index) === name)
    if (tab && generating.value) liveIndex.value = tab.index
    else if (tab) selectDraft(tab.index)
    activeTab.value = String(name)
}
type DisplayProgress = ProcessAgentProgress & { revision?: boolean }
const progress = shallowRef<DisplayProgress | null>(null)
function isModelStage(stage?: ProcessAgentProgress['stage']) {
    return stage === 'request' || stage === 'repair' || stage === 'reasoning' || stage === 'output'
}
const modelActive = computed(() => generating.value && isModelStage(progress.value?.stage))
const showReasoning = ref(false)
const reasoningLog = ref<{ requestNumber?: number; itemIndex?: number; processName?: string; revision?: boolean; text: string }[]>([])
const reasoningPanel = ref<HTMLElement | null>(null)
const retryHistory = shallowRef<ProcessAgentRetry[]>([])
const legacyRetryCounts = shallowRef<ProcessAgentRetryCounts>()
const requestCount = ref(0)
const latestRetries = computed(() => retryHistory.value.slice().reverse())
const elapsedSeconds = ref(0)
const generationCancelled = ref(false)
const adopting = ref(false)
const recovering = ref(false)
let individualSaveID = createClientId()
const busy = computed(() => generating.value || adopting.value || recovering.value)
let request: AbortController | undefined
let disposed = false

watch(generating, (active, _previous, onCleanup) => {
    if (!active) return
    elapsedSeconds.value = 0
    const start = performance.now()
    const timer = setInterval(() => { elapsedSeconds.value = Math.floor((performance.now() - start) / 1000) }, 1000)
    onCleanup(() => clearInterval(timer))
}, { flush: 'sync' })
const progressLabel = computed(() => {
    const step = progress.value
    const agent = agentLabel(agentID.value)
    switch (step?.stage) {
        case 'context': return ui('已读取站场数据，正在检索编排记忆', 'Station data loaded. Retrieving process memories')
        case 'memory': return step.memoryCount == null ? ui('正在检索编排记忆', 'Retrieving process memories')
            : ui(`已检索到 ${step.memoryCount} 条编排记忆`, `Retrieved ${step.memoryCount} process memories`)
        case 'request': return ui(`正在等待 ${agent} 返回编排`, `Waiting for ${agent} to return the draft`)
        case 'reasoning': return step.revision
            ? ui(`${agent} 正在推理如何修订草稿`, `${agent} is preparing a draft revision`)
            : ui(`${agent} 正在推理如何生成草稿`, `${agent} is preparing the draft`)
        case 'output': return step.outputChars === 0
            ? ui(`${agent} 已开始处理，正在等待编排正文`, `${agent} has started processing. Waiting for the draft text`)
            : step.revision ? ui(`正在接收 ${agent} 修订的草稿`, `Receiving the revised draft from ${agent}`)
            : ui(`正在接收 ${agent} 的编排`, `Receiving the draft from ${agent}`)
        case 'review': return ui('本程序正在核对草稿的原文、活动和候选进路', 'Checking the draft against its source, activities and candidate routes in SwitchYard')
        case 'validation': return ui('本程序正在校验时间、空间及资源占用约束', 'Checking time, space and resource occupancy in SwitchYard')
        case 'repair': return step.retry?.scope === 'batch' ? ui(`正在请求 ${agent} 重试整批编排`, `Requesting a batch retry from ${agent}`)
            : ui(`正在请求 ${agent} 修订编排`, `Requesting a revision from ${agent}`)
        case 'validated': return programValidationLabel(step.feasibilityStatus, step.accepted)
        default: return ui('正在等待编排服务响应', 'Waiting for the generation service')
    }
})
const progressItem = computed(() => {
    const step = progress.value
    if (!step?.itemIndex) return step?.processName || ''
    const index = step.itemCount ? ui(`第 ${step.itemIndex}/${step.itemCount} 份`, `Draft ${step.itemIndex} of ${step.itemCount}`)
        : ui(`第 ${step.itemIndex} 份`, `Draft ${step.itemIndex}`)
    return step.processName ? `${index} · ${step.processName}` : index
})
function showProgress(update: ProcessAgentProgress) {
    if (update.stage === 'waiting') return
    const previous = progress.value
    const startsRequest = update.stage === 'request' || update.stage === 'repair'
    const sameRequest = !startsRequest && isModelStage(update.stage) && isModelStage(previous?.stage) &&
        (update.requestNumber == null || previous?.requestNumber == null || previous.requestNumber === update.requestNumber)
    // Only chunks from the same model response share output, scope and retry metadata.
    const next: DisplayProgress = { ...(sameRequest ? previous : {}), ...update }
    delete next.reasoningDelta
    if (startsRequest) {
        next.revision = update.stage === 'repair'
        next.requestNumber ??= update.retry?.requestNumber
        next.itemIndex ??= update.retry?.itemIndex
        next.processName ??= update.retry?.processName
    }
    if (update.stage === 'validated' && (previous?.stage === 'review' || previous?.stage === 'validation') &&
        (update.itemIndex == null || update.itemIndex === previous.itemIndex)) {
        next.itemIndex ??= previous.itemIndex
        next.itemCount ??= previous.itemCount
        next.processName ??= previous.processName
    }
    progress.value = next
    if (showReasoning.value && (startsRequest || update.stage === 'reasoning')) {
        const panel = reasoningPanel.value
        const followLatest = panel && panel.scrollHeight - panel.scrollTop - panel.clientHeight < 12
        let entry = next.requestNumber != null ? reasoningLog.value.find(entry => entry.requestNumber === next.requestNumber)
            : sameRequest ? reasoningLog.value[reasoningLog.value.length - 1] : undefined
        if (!entry) {
            reasoningLog.value.push({ requestNumber: next.requestNumber, itemIndex: next.itemIndex,
                processName: next.processName, revision: next.revision, text: '' })
            entry = reasoningLog.value[reasoningLog.value.length - 1]!
        }
        if (update.stage === 'reasoning' && typeof update.reasoningDelta === 'string') entry.text += update.reasoningDelta
        if (followLatest) void nextTick(() => { if (reasoningPanel.value === panel) panel.scrollTop = panel.scrollHeight })
    }
    const retry = update.retry
    if (retry && !retryHistory.value.some(entry => entry.requestNumber === retry.requestNumber)) {
        retryHistory.value = [...retryHistory.value, retry]
        requestCount.value = retry.requestNumber
    }
}
function draftProgressLabel(index: number) {
    const step = progress.value
    if (step?.itemIndex === index + 1 && (step.stage === 'review' || step.stage === 'validation' || step.stage === 'validated'))
        return progressLabel.value
    if (step?.itemIndex === index + 1 && step.revision && modelActive.value)
        return ui(`${agentLabel(agentID.value)} 正在修订这份草稿`, `${agentLabel(agentID.value)} is revising this draft`)
    return ui('已生成，等待程序校验', 'Generated · Awaiting validation in SwitchYard')
}
const routes = computed(() => {
    const catalog = context.value?.catalog
    if (!catalog) return []
    const nodes = new Map(catalog.nodes.map(node => [node.id, node.name]))
    const query = routeSearch.value.trim().toLocaleLowerCase()
    return catalog.routes.map(route => ({
        ...route,
        label: activityLabel(route.type),
        endpoints: [route.startNodeID, route.endNodeID].map(id => id ? nodes.get(id) || id : '—').join(' → '),
    })).filter(route => !query || [route.id, route.name, route.label, route.endpoints]
        .some(value => value.toLocaleLowerCase().includes(query)))
})
const asGenerated = computed(() => result.value?.processingMode === 'asGenerated')
const originalOutput = computed(() => result.value?.rawOutput ??
    (asGenerated.value && result.value?.intent ? JSON.stringify(result.value.intent, null, 2) : null))
const incompleteResponse = computed(() => !asGenerated.value && !!(result.value?.questions?.length || result.value?.intent?.questions?.length))
const canGenerate = computed(() => !props.savedSource && !loading.value && !busy.value && !staleContext.value &&
    !!context.value?.agents.includes(agentID.value) && !!description.value.trim())
const canAdopt = computed(() => !loading.value && !busy.value && !staleContext.value && !!result.value &&
    (!props.savedSource || !!batch.value) &&
    (!batch.value || (batch.value.instanceID === props.scope.instanceID && batch.value.stationSchemeID === props.scope.stationSchemeID)) &&
    (batch.value?.drafts ?? [result.value]).every(draft => draft.schemaVersion === processAgentSchemaVersion &&
        (!draft.template || (draft.template.instanceID === props.scope.instanceID && draft.template.stationSchemeID === props.scope.stationSchemeID))))
const routeNames = computed(() => new Map(context.value?.catalog.routes.map(route => [route.id, route.name])))
const intentActivities = computed(() => (result.value?.intent?.activities || []).filter(Boolean))
const intentPrecedences = computed(() => (result.value?.intent?.precedences || []).filter(Boolean))
const intentActivityNames = computed(() => new Map(intentActivities.value.map(activity => [activity.key, activity.name])))
function eventLabel(reference: string) {
    if (!reference) return '…'
    const separator = reference.lastIndexOf('.')
    if (separator < 0) return reference
    const activity = intentActivityNames.value.get(reference.slice(0, separator))
    const side = reference.slice(separator + 1)
    return activity ? `${activity} · ${side === 'start' ? ui('开始', 'start') : ui('结束', 'end')}` : reference
}
function activityLabel(type: string) { return ui(activityLabels[type as ActivityType] || type, type) }
function agentLabel(id: string) { return id.toLowerCase() === 'deepseek' ? 'DeepSeek' : id }
function memoryKindLabel(kind: ProcessAgentMemoryUse['kind']) {
    return { procedural: ui('程序性记忆', 'Procedural'), semantic: ui('语义记忆', 'Semantic'), episodic: ui('情景记忆', 'Episodic') }[kind] || kind
}
function minutes(seconds: number) { return Number((seconds / 60).toFixed(4)) }
function failureMessage(reason: unknown, fallback: string) {
    const value = reason as { response?: { data?: { message?: string; title?: string; errors?: Record<string, string[]> } } } | null
    const data = value?.response?.data
    return data?.message || (data?.errors && Object.values(data.errors).flat().join(' · ')) || data?.title || fallback
}
function rememberBatch(value: ProcessAgentReviewBatch | null) {
    if (!value && !batch.value) return
    batch.value = value
    emit('batch', value)
}
function selectDraft(index: number) {
    if (!busy.value && batch.value?.drafts[index]) {
        rememberBatch({ ...batch.value, selectedIndex: index })
        if (!staleContext.value) error.value = ''
    }
}
function draftName(draft: ProcessAgentDraftResult, index: number) {
    return draft.processName || draft.template?.name || draft.intent?.name || ui(`作业过程 ${index + 1}`, `Process ${index + 1}`)
}
function programValidationLabel(status: ProcessAgentProgress['feasibilityStatus'], accepted?: boolean) {
    switch (status) {
        case 'unknown': return ui('本程序尚未判定可行性', 'SwitchYard could not determine feasibility')
        case 'invalid': return ui('草稿需完善后再验证', 'The draft needs completion before verification')
        case 'infeasible': return ui('程序已确认约束冲突，编排不可行', 'SwitchYard confirmed a constraint conflict and found no feasible schedule')
        case 'feasible': return ui('本程序校验通过', 'SwitchYard found a feasible schedule')
    }
    return accepted === false ? ui('草稿需完善后再验证', 'The draft needs completion before verification') : ui('可行性待验证', 'Feasibility pending verification')
}
function batchCheckLabel(check: ProcessAgentBatchCheck) {
    switch (check.state) {
        case 'queued': return ui('待检测', 'Queued')
        case 'running': return ui('检测中', 'Checking')
        case 'unavailable': return ui('无法检测', 'Unable to check')
        case 'error': return ui('检测出错', 'Check error')
        case 'complete':
            switch (check.result?.status) {
                case 'feasible': return ui('可行', 'Feasible')
                case 'infeasible': return ui('不可行', 'Infeasible')
                case 'invalid': return ui('模板需完善', 'Template needs completion')
                default: return ui('待验证', 'Unverified')
            }
    }
}
function draftTabLabel(tab: DraftTab) {
    const name = draftName(tab.draft, tab.index)
    if (tab.draft.batchCheck) return `${name} · ${batchCheckLabel(tab.draft.batchCheck)}`
    if (tab.draft.processingMode === 'asGenerated') return name
    switch (tab.draft.feasibility?.status) {
        case 'feasible': return name
        case 'unknown': return name + ui(' · 待验证', ' · Unverified')
        case 'infeasible': return name + ui(' · 不可行', ' · Infeasible')
        case 'invalid': return name + ui(' · 需完善', ' · Needs completion')
    }
    return tab.accepted === false || tab.draft.diagnostics.length
        ? name + ui(' · 需完善', ' · Needs completion') : name
}
function retryLabel(entry: ProcessAgentRetry) {
    const requestLabel = ui(`第 ${entry.requestNumber} 次模型请求`, `Model request ${entry.requestNumber}`)
    if (entry.scope === 'batch') return requestLabel + ui(' · 整批重试', ' · Retry entire batch')
    const scope = entry.itemIndex != null ? ui(`修订第 ${entry.itemIndex} 份`, `Revise draft ${entry.itemIndex}`) : ui('修订草稿', 'Revise draft')
    return [requestLabel, scope, entry.processName].filter(Boolean).join(' · ')
}
function resetProposal() {
    liveTabs.value = []
    rememberBatch(null)
    singleDraft.value = null
    showReasoning.value = false
    reasoningLog.value = []
    retryHistory.value = []
    legacyRetryCounts.value = undefined
    requestCount.value = 0
    generationCancelled.value = false
    error.value = ''
    activeTab.value = 'routes'
}
async function loadContext(selectedSet = props.proposal?.calculationParameterSetID || parameterSetID.value, restore?: ProcessAgentReviewBatch | null) {
    request?.abort()
    const pending = new AbortController()
    request = pending
    resetProposal()
    staleContext.value = false
    context.value = null
    loading.value = true
    generating.value = false
    try {
        const data = await processAgentApi.context(props.scope, restore ? undefined : selectedSet || undefined, pending.signal)
        if (pending.signal.aborted || disposed) return
        if (data.schemaVersion !== processAgentSchemaVersion || data.instanceID !== props.scope.instanceID ||
            data.stationSchemeID !== props.scope.stationSchemeID) {
            error.value = ui('站场上下文的范围或协议版本不匹配，请重新加载。', 'The station context has a different scope or protocol version. Reload it.')
            return
        }
        context.value = data
        parameterSetID.value = data.calculationParameterSetID
        if (!data.agents.includes(agentID.value)) {
            agentID.value = data.agents.includes(data.defaultAgentID) ? data.defaultAgentID : data.agents[0] || ''
        }
        if (props.savedSource) {
            singleDraft.value = { schemaVersion: '1', processingMode: 'asGenerated', rawOutput: props.savedSource.rawOutput,
                processName: ui('模型输出', 'Model output'), diagnostics: [], questions: [] }
            activeTab.value = 'proposal'
            await recoverOutput()
        } else if (props.proposal) {
            if (data.contextVersion !== props.proposal.contextVersion || data.calculationParameterSetID !== props.proposal.calculationParameterSetID) {
                staleContext.value = true
                error.value = ui('站场数据已变化。请让生成此方案的 Agent 读取最新站场数据并重新提交。', 'The station has changed. Have the source agent reload it and resubmit its intent.')
                return
            }
            const preview = await processAgentApi.preview({
                ...props.scope, calculationParameterSetID: selectedSet || undefined, contextVersion: data.contextVersion, intent: props.proposal.intent,
            }, pending.signal)
            if (pending.signal.aborted || disposed) return
            if (preview.schemaVersion !== processAgentSchemaVersion) {
                error.value = ui('此结果使用了不兼容的 Agent 协议版本。', 'This result uses an incompatible agent protocol version.')
                return
            }
            singleDraft.value = { ...preview, intent: preview.intent ?? props.proposal.intent }
            individualSaveID = createClientId()
            activeTab.value = 'proposal'
        } else if (restore) {
            batch.value = restore
            if (!restore.saveRequestID) rememberBatch({ ...restore, saveRequestID: createClientId() })
            retryHistory.value = restore.retryHistory ?? []
            legacyRetryCounts.value = restore.legacyRetryCounts
            requestCount.value = restore.generationAttempts ?? 0
            activeTab.value = draftTabName(restore.selectedIndex)
        }
    } catch (reason) {
        if (!pending.signal.aborted && !disposed) error.value = failureMessage(reason, ui('无法读取站场数据。', 'Could not read the station context.'))
    } finally { if (!pending.signal.aborted && !disposed) loading.value = false }
}
function keepGeneratedBatch(drafts: ProcessAgentDraftResult[], selectedIndex: number, diagnostics: string[], agent: string, attempts?: number, saveRequestID = createClientId()) {
    if (!context.value || !drafts.length) return
    singleDraft.value = null
    rememberBatch({ ...props.scope, description: description.value, stationType: stationType.value,
        calculationParameterSetID: parameterSetID.value, contextVersion: context.value.contextVersion,
        agentID: agent, generationAttempts: attempts, saveRequestID,
        retryHistory: retryHistory.value, legacyRetryCounts: legacyRetryCounts.value,
        drafts, selectedIndex, diagnostics })
}
function keepCompletedPreviews() {
    const completed = liveTabs.value.filter(tab => tab.draft.processingMode === 'asGenerated')
    if (!completed.length) return false
    const index = Math.max(0, completed.findIndex(tab => tab.index === liveIndex.value))
    keepGeneratedBatch(completed.map(tab => tab.draft), index, [], agentID.value, progress.value?.requestNumber)
    return true
}
async function checkGeneratedBatch(drafts: ProcessAgentDraftResult[], setID: string, scope: ProcessScope, signal?: AbortSignal) {
    // These report objects belong to the editor's batch and outlive the review dialog.
    for (const { template, batchCheck: check } of drafts) {
        if (signal?.aborted) return
        if (!check) continue
        if (!template || !setID || template.instanceID !== scope.instanceID || template.stationSchemeID !== scope.stationSchemeID) {
            check.message = !template ? ui('此项没有可供检测的作业过程模板。', 'This item has no process template to check.')
                : !setID ? ui('当前车站方案没有选定的计算参数集。', 'No calculation parameter set is selected for this station.')
                : ui('此模板不属于当前站场方案。', 'This template is outside the current station scope.')
            check.state = 'unavailable'
            continue
        }
        check.state = 'running'
        try {
            const receipt = await api.checkFeasibility(template, setID, signal)
            if (signal?.aborted) return
            if (!receipt || !['feasible', 'infeasible', 'unknown', 'invalid'].includes(receipt.status) ||
                !Array.isArray(receipt.issues) || !Array.isArray(receipt.schedule))
                throw new Error(ui('合法性检测接口未返回完整报告。', 'The feasibility service returned an incomplete report.'))
            check.result = receipt
            check.state = 'complete'
        } catch (reason) {
            if (signal?.aborted) return
            check.message = failureMessage(reason, reason instanceof Error ? reason.message : ui('合法性检测请求失败。', 'The feasibility check request failed.'))
            check.state = 'error'
        }
    }
}

async function recoverOutput() {
    const source = result.value
    if (!context.value || disposed || busy.value || staleContext.value || !hasBatchOutput(source) || !source?.rawOutput) return
    const previous = batch.value
    const originalIndex = previous?.selectedIndex ?? 0
    const pending = new AbortController()
    request = pending
    recovering.value = true
    error.value = ''
    try {
        const receipt = await processAgentApi.previewBatchOutput(props.scope, source.rawOutput, pending.signal)
        if (pending.signal.aborted || disposed) return
        if (receipt.schemaVersion !== processAgentSchemaVersion || !Array.isArray(receipt.drafts) || !receipt.drafts.length ||
            receipt.drafts.some(draft => draft?.schemaVersion !== processAgentSchemaVersion || (draft.template &&
                (draft.template.instanceID !== props.scope.instanceID || draft.template.stationSchemeID !== props.scope.stationSchemeID)))) {
            throw new Error(ui('原文恢复回执的站场或格式有误。', 'The recovered batch has an invalid scope or format.'))
        }
        const recovered = receipt.drafts
        let items: ProcessAgentDraftResult[]
        if (props.savedSource) {
            // The archive may already have some members from previews emitted before parsing failed.
            const saved = props.savedSource.savedItems
            items = recovered.filter((draft, index) => !draft.rawOutput || saved.get(index) !== draft.rawOutput)
            if (!items.length) {
                error.value = ui('原文中的作业已全部保存到当前方案。', 'Every process in this output is already saved in this scheme.')
                return
            }
        } else {
            const siblings = previous?.drafts ?? [source]
            const prefix = siblings.slice(0, originalIndex)
            if (prefix.some((draft, index) => !draft.rawOutput || draft.rawOutput !== recovered[index]?.rawOutput))
                throw new Error(ui('已显示的作业与原文顺序不一致，已保留原草稿。', 'The displayed drafts differ from the original order. The original drafts are still available.'))
            items = [...prefix, ...recovered.slice(prefix.length), ...siblings.slice(originalIndex + 1)]
        }
        const toCheck = recovered.length > 1 ? items.filter(draft => !draft.batchCheck) : []
        for (const draft of toCheck) draft.batchCheck = shallowReactive<ProcessAgentBatchCheck>({ state: 'queued' })
        const index = Math.min(originalIndex, items.length - 1)
        keepGeneratedBatch(items, index, receipt.diagnostics ?? [], previous?.agentID || '', previous?.generationAttempts, props.savedSource?.saveRequestID)
        activeTab.value = draftTabName(index)
        if (toCheck.length) void checkGeneratedBatch(toCheck, parameterSetID.value, props.scope, props.batchCheckSignal)
    } catch (reason) {
        if (!pending.signal.aborted && !disposed) error.value = failureMessage(reason,
            reason instanceof Error ? reason.message : ui('无法从原文恢复作业。', 'Could not recover the processes from this output.'))
    } finally { if (!disposed) recovering.value = false }
}
async function generate() {
    if (!canGenerate.value || !context.value) return
    const pending = new AbortController()
    request = pending
    error.value = ''
    generationCancelled.value = false
    progress.value = null
    liveTabs.value = []
    liveIndex.value = 0
    activeTab.value = 'routes'
    showReasoning.value = agentID.value === 'deepseek'
    reasoningLog.value = []
    retryHistory.value = []
    legacyRetryCounts.value = undefined
    requestCount.value = 0
    generating.value = true
    try {
        const response = await processAgentApi.generate({
            ...props.scope, calculationParameterSetID: parameterSetID.value || undefined, contextVersion: context.value.contextVersion,
            agentID: agentID.value, description: description.value.trim(),
            ...(stationType.value === 'auto' ? {} : { stationType: stationType.value }),
        }, pending.signal, update => {
            if (!pending.signal.aborted && !disposed) {
                handleDraftProgress(update)
                if (update.stage !== 'preview') showProgress(update)
            }
        })
        if (pending.signal.aborted || disposed) return
        if (response.schemaVersion !== processAgentSchemaVersion) {
            error.value = ui('此结果使用了不兼容的 Agent 协议版本。', 'This result uses an incompatible agent protocol version.')
            return
        }
        retryHistory.value = response.retryHistory ?? retryHistory.value
        requestCount.value = response.generationAttempts ?? requestCount.value
        if ('drafts' in response || response.processingMode === 'asGenerated') {
            if ('drafts' in response && !response.retryHistory && !retryHistory.value.length) legacyRetryCounts.value = inferLegacyRetryCounts(response)
            const items: ProcessAgentDraftResult[] = ('drafts' in response ? response.drafts : [response]).map(draft => ({
                ...draft, processingMode: draft.processingMode ?? response.processingMode, agentID: draft.agentID ?? response.agentID,
                generationAttempts: draft.generationAttempts ?? response.generationAttempts,
                memoryUses: draft.memoryUses ?? response.memoryUses, assumptions: draft.assumptions ?? response.assumptions,
            }))
            if ('drafts' in response && response.rawOutput != null)
                items.push({ schemaVersion: response.schemaVersion, processingMode: response.processingMode, rawOutput: response.rawOutput,
                    processName: ui('模型输出', 'Model output'), agentID: response.agentID, generationAttempts: response.generationAttempts,
                    memoryUses: response.memoryUses, diagnostics: response.diagnostics, questions: [] })
            const generated = items.length > 0 && items.every(draft => draft.processingMode === 'asGenerated')
            if (items.length > 1 || generated) {
                if (items.length > 1)
                    for (const draft of items) draft.batchCheck = shallowReactive<ProcessAgentBatchCheck>({ state: 'queued' })
                keepGeneratedBatch(items, Math.min(liveIndex.value, items.length - 1), response.diagnostics,
                    response.agentID || agentID.value, response.generationAttempts)
                if (items.length > 1) void checkGeneratedBatch(items, parameterSetID.value, props.scope, props.batchCheckSignal)
            } else {
                rememberBatch(null)
                singleDraft.value = items[0] ?? null
                individualSaveID = createClientId()
                if (items.length === 1 && !response.retryHistory) retryHistory.value = items[0]!.retryHistory ?? retryHistory.value
                error.value = response.diagnostics.join(' · ') || (items.length ? '' : ui('本次未生成作业过程。', 'No processes were generated.'))
            }
        } else {
            rememberBatch(null)
            singleDraft.value = response
            individualSaveID = createClientId()
        }
    } catch (reason) {
        if (pending.signal.aborted || disposed) return
        staleContext.value = (reason as { response?: { status: number } }).response?.status === 409
        error.value = keepCompletedPreviews()
            ? ui('生成已中断，已收到的作业过程仍可整批保存。', 'Generation was interrupted. You can save the drafts already received.')
            : (reason as { code?: string })?.code === 'ERR_PROCESS_STREAM'
            ? ui('生成进度连接中断，请重新生成。', 'The progress connection was interrupted. Generate the drafts again.')
            : failureMessage(reason, ui('生成失败，请重试。', 'Generation failed. Try again.'))
    } finally {
        if (!pending.signal.aborted && !disposed) finishPreview()
    }
}
function finishPreview() {
    generating.value = false
    liveTabs.value = []
    activeTab.value = savedDraft.value ? draftTabName(batch.value?.selectedIndex ?? 0) : 'routes'
}
function cancelGeneration() {
    if (!generating.value) return
    request?.abort()
    keepCompletedPreviews()
    finishPreview()
    generationCancelled.value = true
}
function close() {
    if (adopting.value) return
    if (generating.value) keepCompletedPreviews()
    request?.abort()
    generating.value = false
    disposed = true
    emit('close')
}
async function adopt() {
    const preview = result.value
    const reviewedContext = context.value
    if (!canAdopt.value || !preview || !reviewedContext || disposed) return
    const pending = new AbortController()
    request = pending
    adopting.value = true
    error.value = ''
    try {
        const drafts = batch.value?.drafts ?? [preview]
        const saved = await processAgentApi.saveGeneratedDrafts(props.scope, batch.value?.saveRequestID ?? individualSaveID, drafts, pending.signal)
        if (pending.signal.aborted || disposed) return
        if (!Array.isArray(saved) || saved.length !== drafts.length || saved.some(item => !item?.id ||
            item.instanceID !== props.scope.instanceID || item.stationSchemeID !== props.scope.stationSchemeID))
            throw new Error('Unexpected template receipt')
        emit('saved', saved, batch.value?.selectedIndex ?? 0, reviewedContext)
    } catch (reason) {
        if (pending.signal.aborted || disposed) return
        error.value = failureMessage(reason, ui('保存未完成，已保留本批草稿，可再次保存。', 'The save was not confirmed. This batch is available to retry.'))
    } finally { if (!pending.signal.aborted && !disposed) adopting.value = false }
}

watch(description, resetProposal, { flush: 'sync' })
watch(stationType, () => {
    if (busy.value) {
        request?.abort()
        generating.value = false
        adopting.value = false
    }
    resetProposal()
}, { flush: 'sync' })
onMounted(() => { void loadContext(undefined, retained) })
onBeforeUnmount(() => { disposed = true; request?.abort(); generating.value = false })
</script>

<template>
    <el-dialog :model-value="true" :title="savedSource ? ui('从原文恢复编排', 'Recover processes from original output') : proposal ? ui('预览 Agent 编排', 'Review agent proposal') : ui('AI 生成作业编排', 'Generate operation processes')" width="min(1100px, 96vw)"
        top="5vh" append-to-body :close-on-click-modal="false" :show-close="!adopting" :close-on-press-escape="!adopting" @close="close">
        <div class="agent-workspace">
            <section class="agent-input" :aria-label="ui('生成设置', 'Generation settings')">
                <div v-if="context" class="station-summary">
                    <el-icon><Connection /></el-icon>
                    <div><strong>{{ context.stationSchemeName || scope.stationSchemeID }}</strong>
                        <small>{{ ui(`${context.layout.nodes.length} 个节点 · ${context.layout.links.length} 条线路 · ${context.catalog.routes.length} 条进路`, `${context.layout.nodes.length} nodes · ${context.layout.links.length} links · ${context.catalog.routes.length} routes`) }}</small></div>
                </div>
                <p v-if="loading" class="agent-status" role="status">{{ ui('正在读取站场布置图和进路…', 'Loading station layout and routes…') }}</p>
                <el-form v-if="!savedSource" label-position="top" :disabled="busy || loading">
                    <el-form-item v-if="context && !proposal" :label="ui('编排 Agent', 'Process agent')">
                        <el-select v-if="context.agents.length > 1" v-model="agentID" @change="resetProposal">
                            <el-option v-for="id in context.agents" :key="id" :value="id" :label="agentLabel(id)" />
                        </el-select>
                        <span v-else class="agent-value">{{ agentLabel(agentID) || ui('暂无可用 Agent', 'No agent available') }}</span>
                    </el-form-item>
                    <el-form-item v-if="context" :label="ui('计算参数集', 'Calculation parameter set')">
                        <el-select v-if="context.parameterSets.length" :model-value="parameterSetID" :disabled="!!proposal" @change="loadContext">
                            <el-option v-for="set in context.parameterSets" :key="set.id" :value="set.id"
                                :label="set.name + (set.isDefault ? ui('（默认）', ' (default)') : '')" />
                        </el-select>
                        <span v-else class="agent-value">{{ ui('暂无参数集，可生成待验证草稿', 'No parameter set. Drafts can be generated for review.') }}</span>
                    </el-form-item>
                    <el-form-item v-if="!proposal" :label="ui('车站类型', 'Station type')">
                        <el-select v-model="stationType">
                            <el-option value="auto" :label="ui('自动（描述、站场或预设）', 'Automatic (description, station or preset)')" />
                            <el-option value="high-speed" :label="ui('高铁站', 'High-speed station')" />
                            <el-option value="district" :label="ui('区段站', 'District station')" />
                            <el-option value="other" :label="ui('普通站或其他车站', 'Conventional or other station')" />
                        </el-select>
                    </el-form-item>
                    <el-form-item :label="ui('作业过程描述', 'Operation description')">
                        <el-input v-model="description" :readonly="!!proposal" type="textarea" :rows="5" maxlength="4000" show-word-limit resize="vertical"
                            :placeholder="ui('例如：分别生成保定至邯郸的停站列车作业，以及邯郸至保定的不停站通过作业。', 'For example, generate a stopping service from Baoding to Handan and a separate non-stop service in the opposite direction.')" />
                    </el-form-item>
                </el-form>
                <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
                <el-button v-if="!loading && !proposal && (!context || staleContext)" :icon="Refresh" @click="loadContext('')">{{ ui('重新读取站场数据', 'Reload station data') }}</el-button>
                <el-button v-else-if="!proposal && !savedSource" type="primary" :icon="MagicStick" :disabled="!canGenerate" :loading="generating" @click="generate">
                    {{ result ? ui('重新生成', 'Regenerate') : ui('生成编排', 'Generate process') }}
                </el-button>
                <section v-if="retryHistory.length || requestCount > 1" class="agent-retries" :aria-label="ui('本次生成的重试记录', 'Retries in this generation')">
                    <h4>{{ ui('本次生成的重试记录', 'Retries in this generation') }}</h4>
                    <ul v-if="retryHistory.length" tabindex="0">
                        <li v-for="entry in latestRetries" :key="entry.requestNumber">
                            <strong>{{ retryLabel(entry) }}</strong>
                            <span>{{ entry.reasons.join(' · ') }}</span>
                        </li>
                    </ul>
                    <template v-else>
                        <ul v-if="legacyRetryCounts" tabindex="0">
                            <li v-if="legacyRetryCounts.batchRetries">{{ ui(`整批重试 ${legacyRetryCounts.batchRetries} 次`, `Retries of the entire batch · ${legacyRetryCounts.batchRetries}`) }}</li>
                            <li v-for="draft in legacyRetryCounts.draftRepairs" :key="draft.itemIndex">
                                {{ [ui(`第 ${draft.itemIndex} 份`, `Draft ${draft.itemIndex}`), draft.processName, ui(`单份修订 ${draft.count} 次`, `Individual revisions · ${draft.count}`)].filter(Boolean).join(' · ') }}
                            </li>
                        </ul>
                        <p>{{ ui(`共发送 ${requestCount} 次模型请求，此结果未包含具体原因。`, `The model received ${requestCount} requests. This result has no reason details.`) }}</p>
                    </template>
                </section>
            </section>
            <section class="agent-preview" :aria-label="ui('编排核对', 'Process review')" :aria-busy="adopting">
                <details v-if="showReasoning && (modelActive || reasoningLog.length || !generating)" class="agent-reasoning" :open="modelActive">
                    <summary>{{ modelActive ? ui('DeepSeek 编排推理 · 当前模型请求', 'DeepSeek draft reasoning · Active request')
                        : ui('DeepSeek 编排推理 · 历史记录', 'DeepSeek draft reasoning · Request history') }}</summary>
                    <div ref="reasoningPanel" class="reasoning-scroll" tabindex="0">
                        <p v-if="!reasoningLog.length">{{ modelActive
                            ? ui('等待模型返回推理文本…', 'Waiting for reasoning text…')
                            : ui('未收到模型的推理文本。', 'No reasoning text received.') }}</p>
                        <div v-for="(entry, index) in reasoningLog" :key="index">
                            <strong>{{ [entry.requestNumber && ui(`第 ${entry.requestNumber} 次模型请求`, `Model request ${entry.requestNumber}`),
                                entry.revision ? ui('草稿修订', 'Draft revision') : ui('草稿生成', 'Draft generation'),
                                entry.itemIndex ? ui(`第 ${entry.itemIndex} 份`, `Draft ${entry.itemIndex}`) : ui('整批', 'Entire batch'), entry.processName].filter(Boolean).join(' · ') }}</strong>
                            <pre v-if="entry.text">{{ entry.text }}</pre>
                            <p v-else>{{ modelActive && index === reasoningLog.length - 1 && progress?.stage !== 'output'
                                ? ui('等待模型返回推理文本…', 'Waiting for reasoning text…') : ui('未收到模型的推理文本。', 'No reasoning text received.') }}</p>
                        </div>
                    </div>
                </details>
                <p v-if="checkProgressLabel" class="agent-check-progress" role="status">{{ checkProgressLabel }}</p>
                <el-tabs :model-value="activeTab" @update:model-value="switchReviewTab">
                    <el-tab-pane v-for="tab in draftTabs" :key="tab.index" :name="draftTabName(tab.index)" :disabled="adopting || recovering"
                        :label="draftTabLabel(tab)">
                        <template v-if="activeTab === draftTabName(tab.index) && result">
                            <p v-if="asGenerated && !result.batchCheck && !result.feasibility" class="agent-status">{{ ui('生成原稿 · 未检测', 'As generated · Unchecked') }}</p>
                            <p v-else-if="generating && tab.accepted == null && !result.feasibility && !result.diagnostics.length" class="agent-status">{{ draftProgressLabel(tab.index) }}</p>
                            <ul v-if="!generating && batch?.diagnostics.length" class="agent-issues"><li v-for="message in batch.diagnostics" :key="message">{{ message }}</li></ul>
                            <p v-if="result.sourceTexts?.length" class="draft-source">{{ result.sourceTexts.join(' · ') }}</p>
                            <p v-if="!generating && batch?.generationAttempts" class="agent-status">
                                {{ ui(`生成模型 ${agentLabel(batch.agentID)} · 本批请求 ${batch.generationAttempts} 次`, `Generator ${agentLabel(batch.agentID)} · Batch requests ${batch.generationAttempts}`) }}
                            </p>
                            <p v-else-if="result.agentID && result.generationAttempts" class="agent-status">
                                {{ ui(`生成模型 ${result.agentID} · 请求 ${result.generationAttempts} 次`, `Generator ${result.agentID} · Requests ${result.generationAttempts}`) }}
                            </p>
                            <p v-if="result.intent?.description && result.intent.description !== result.intent.name">{{ result.intent.description }}</p>
                            <section v-if="result.batchCheck" class="agent-check">
                                <h4>{{ ui('合法性检测', 'Feasibility check') }}</h4>
                                <ProcessFeasibilityReport v-if="result.batchCheck.result" :result="result.batchCheck.result" :title="batchCheckLabel(result.batchCheck)" :ui="ui" show-parameter-set />
                                <el-alert v-else-if="result.batchCheck.state === 'error' || result.batchCheck.state === 'unavailable'"
                                    :title="batchCheckLabel(result.batchCheck)" :description="result.batchCheck.message" type="warning" :closable="false" show-icon />
                                <p v-else class="agent-status" role="status">{{ batchCheckLabel(result.batchCheck) }}</p>
                            </section>
                            <el-alert v-if="incompleteResponse" :title="ui('草稿含有未填写的字段，保存时保留生成内容。', 'The service returned an incomplete process. Its generated content will be preserved.')" type="warning" :closable="false" show-icon />
                            <el-alert v-else-if="!result.batchCheck && result.feasibility" :title="programValidationLabel(result.feasibility.status, tab.accepted)" :description="result.feasibility.summary"
                                :type="result.feasibility.status === 'infeasible' ? 'error' : result.feasibility.status === 'feasible' ? 'success' : 'warning'"
                                :closable="false" show-icon />
                            <el-alert v-else-if="!result.batchCheck && !asGenerated && result.diagnostics.length" :title="ui('草稿需完善', 'The draft needs completion')" type="warning" :closable="false" show-icon />
                            <section v-if="result.assumptions?.length" class="agent-defaults">
                                <h4>{{ ui('本次采用的默认值', 'Defaults used') }}</h4>
                                <ul class="agent-issues"><li v-for="item in result.assumptions" :key="item">{{ item }}</li></ul>
                            </section>
                            <ul v-if="result.diagnostics.length" class="agent-issues"><li v-for="message in result.diagnostics" :key="message">{{ message }}</li></ul>
                            <div v-if="reviewDiagram && context" class="agent-diagram" tabindex="0" :aria-label="ui('可滚动的作业过程图', 'Scrollable process diagram')">
                                <div inert><ProcessDiagram :model="reviewDiagram" :catalog="context.catalog" :zoom="0.78" /></div>
                            </div>
                            <el-button v-if="!generating && hasBatchOutput(result)" :disabled="!context || staleContext || busy" :loading="recovering"
                                :icon="Refresh" @click="recoverOutput">{{ ui('从原文恢复编排', 'Recover processes from original output') }}</el-button>
                            <details v-if="originalOutput != null" class="agent-detail agent-original" :open="!reviewDiagram">
                                <summary>{{ ui('查看模型原始输出', 'View original model output') }}</summary>
                                <pre tabindex="0">{{ originalOutput }}</pre>
                            </details>
                            <ul v-if="!result.batchCheck && !incompleteResponse && result.feasibility?.issues.length" class="agent-issues"><li v-for="issue in result.feasibility.issues" :key="issue.message">{{ issue.message }}</li></ul>
                            <details v-if="result.memoryUses?.length" class="agent-detail agent-memory">
                                <summary>{{ ui(`本次检索的记忆（${result.memoryUses.length}）`, `Retrieved memories (${result.memoryUses.length})`) }}</summary>
                                <ul>
                                    <li v-for="memory in result.memoryUses" :key="memory.id">
                                        {{ memoryKindLabel(memory.kind) }} · <code>{{ memory.id }}@{{ memory.revision }}</code>
                                    </li>
                                </ul>
                            </details>
                            <details v-if="intentActivities.length || intentPrecedences.length" class="agent-detail" :open="!reviewDiagram">
                                <summary>{{ ui('核对活动与原文', 'Review constraints against the description') }}</summary>
                                <ul class="agent-evidence">
                                    <li v-for="(activity, index) in intentActivities" :key="index">
                                        <strong>{{ activity.name || activity.key }}</strong>
                                        <span>{{ activityLabel(activity.type) }} · {{ activity.minDuration ?? '…' }}–{{ activity.maxDuration ?? '…' }} {{ ui('分钟', 'min') }}</span>
                                        <span v-if="activity.routeIDs?.length">{{ activity.routeIDs.map(id => routeNames.get(id) || id).join(ui('、', ', ')) }}</span>
                                        <q v-if="activity.sourceText">{{ activity.sourceText }}</q>
                                    </li>
                                    <li v-for="(link, index) in intentPrecedences" :key="index">
                                        <strong>{{ eventLabel(link.leadingEvent) }} → {{ eventLabel(link.followingEvent) }}</strong>
                                        <span>{{ link.isExact == null ? '…' : link.isExact ? '=' : '≥' }} {{ link.interval ?? '…' }} {{ ui('分钟', 'min') }}</span><q v-if="link.sourceText">{{ link.sourceText }}</q>
                                    </li>
                                </ul>
                            </details>
                            <details v-if="!result.batchCheck && !incompleteResponse && result.feasibility?.schedule.length" class="agent-detail">
                                <summary>{{ ui('查看一组可行排布', 'View a feasible schedule') }}</summary>
                                <el-table :data="result.feasibility.schedule" size="small" max-height="300">
                                    <el-table-column prop="name" :label="ui('活动', 'Activity')" min-width="100" />
                                    <el-table-column prop="routeName" :label="ui('进路', 'Route')" min-width="120" />
                                    <el-table-column :label="ui('相对起止（分钟）', 'Relative time (min)')" min-width="140"><template #default="{ row }">{{ minutes(row.startSeconds) }}–{{ minutes(row.endSeconds) }}</template></el-table-column>
                                </el-table>
                            </details>
                        </template>
                    </el-tab-pane>
                    <el-tab-pane name="routes" :disabled="adopting" :label="ui('站场进路', 'Station routes')">
                        <el-input v-model="routeSearch" clearable :aria-label="ui('搜索进路', 'Search routes')" :placeholder="ui('搜索进路名称、类型或端点', 'Search by route name, type or endpoint')" />
                        <el-table :data="routes" size="small" max-height="355" :empty-text="ui('暂无匹配进路', 'No matching routes')">
                            <el-table-column prop="name" :label="ui('进路', 'Route')" min-width="120" />
                            <el-table-column prop="label" :label="ui('类型', 'Type')" width="90" />
                            <el-table-column prop="endpoints" :label="ui('起点 → 终点', 'Start → End')" min-width="130" />
                        </el-table>
                    </el-tab-pane>
                </el-tabs>
            </section>
        </div>
        <template #footer>
            <div class="agent-footer">
                <div v-if="generating" class="generation-progress">
                    <strong role="status">{{ progressLabel }}</strong>
                    <div class="progress-metrics">
                        <span>{{ ui(`已用 ${elapsedSeconds} 秒`, `${elapsedSeconds}s elapsed`) }}</span>
                        <span v-if="modelActive && progress?.requestNumber">{{ ui(`第 ${progress.requestNumber} 次模型请求`, `Model request ${progress.requestNumber}`) }}</span>
                        <span v-if="modelActive && progress?.attempt && !progress.requestNumber">{{ progress.itemIndex
                            ? ui(`本份第 ${progress.attempt} 次尝试`, `Draft attempt ${progress.attempt}`)
                            : ui(`整批第 ${progress.attempt} 次尝试`, `Batch attempt ${progress.attempt}`) }}</span>
                        <span v-if="modelActive && progress?.outputChars">{{ ui(`已接收 ${progress.outputChars.toLocaleString()} 个字符`, `${progress.outputChars.toLocaleString()} characters received`) }}</span>
                        <span v-if="progressItem">{{ progressItem }}</span>
                    </div>
                    <details v-if="modelActive && progress?.outputPreview?.trim()" class="progress-output">
                        <summary>{{ ui('查看模型正在输出的编排', 'View the latest draft output') }}</summary>
                        <pre tabindex="0">{{ progress.outputPreview }}</pre>
                    </details>
                </div>
                <span v-else-if="generationCancelled" class="agent-status" role="status">{{ ui('已取消生成', 'Generation cancelled') }}</span>
                <div class="agent-actions">
                    <el-button v-if="generating" @click="cancelGeneration">{{ ui('取消生成', 'Cancel generation') }}</el-button>
                    <el-button v-else :disabled="adopting" @click="close">{{ ui('关闭', 'Close') }}</el-button>
                    <el-button v-if="result && !generating" type="primary" :icon="Check" :loading="adopting" :disabled="!canAdopt" @click="adopt">
                        {{ ui(`采用为新草稿（保存全部 ${batch?.drafts.length ?? 1} 份）`, `Save all ${batch?.drafts.length ?? 1} as new drafts`) }}
                    </el-button>
                </div>
            </div>
        </template>
    </el-dialog>
</template>

<style scoped>
.agent-workspace { display: grid; grid-template-columns: minmax(250px, 0.85fr) minmax(0, 1.5fr); min-height: 355px; max-height: 70vh; overflow: auto; color: var(--el-text-color-primary); }
.agent-input, .agent-preview { min-width: 0; overflow: auto; padding: 2px 6px; }
.agent-input { border-right: 1px solid var(--el-border-color-lighter); padding-right: 22px; }
.agent-preview { padding-left: 22px; }
.agent-check-progress { margin: 6px 0; color: var(--el-text-color-regular); font-size: 13px; font-variant-numeric: tabular-nums; }
.agent-check { margin: 12px 0; }
.agent-check h4 { margin: 0 0 6px; font-size: 14px; }
.agent-check p { margin: 0; }
.agent-reasoning { margin-bottom: 8px; font-size: 13px; }
.agent-reasoning summary { cursor: pointer; font-weight: 600; }
.reasoning-scroll { max-height: min(16vh, 9rem); margin-top: 4px; padding: 5px 8px; overflow: auto; background: var(--el-fill-color-light); }
.reasoning-scroll strong { font-size: 12px; }
.reasoning-scroll pre, .reasoning-scroll p { margin: 4px 0 6px; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
.station-summary { display: flex; align-items: center; gap: 12px; background: var(--el-fill-color-light); border-radius: 6px; padding: 11px 12px; margin-bottom: 14px; }
.station-summary > .el-icon { color: var(--el-color-primary); font-size: 20px; }
.station-summary strong, .station-summary small { display: block; }
.station-summary small, .agent-status, .agent-value { color: var(--el-text-color-secondary); }
.station-summary small { margin-top: 3px; }
.agent-input :deep(.el-form-item) { margin-bottom: 12px; }
.agent-input :deep(.el-form-item__label) { line-height: 1.5; height: auto; margin-bottom: 5px; }
.agent-status, .agent-issues, .agent-evidence { line-height: 1.6; font-size: 13px; }
.agent-issues { padding-left: 20px; }
.agent-input > .el-alert { margin: 10px 0; }
.agent-input > .el-button { margin: 4px 0; }
.agent-retries { margin-top: 12px; font-size: 13px; text-align: start; }
.agent-retries h4, .agent-retries p { margin: 0 0 6px; }
.agent-retries ul { margin: 0; padding: 0; list-style: none; max-height: 12rem; overflow: auto; }
.agent-retries li { border-inline-start: 2px solid var(--el-border-color); padding-inline-start: 8px; margin: 0 0 8px; overflow-wrap: anywhere; }
.agent-retries li > * { display: block; }
.agent-retries span, .agent-retries p { color: var(--el-text-color-secondary); }
.agent-preview :deep(.el-tabs__item) { max-width: 20rem; overflow: hidden; text-overflow: ellipsis; }
.batch-selector label { color: var(--el-text-color-regular); font-size: 13px; }
.draft-source { color: var(--el-text-color-secondary); font-size: 13px; overflow-wrap: anywhere; }
.agent-defaults h4 { margin: 12px 0 4px; font-size: 13px; }
.agent-defaults ul { margin: 0; }
.agent-diagram { margin: 14px 0; max-height: 275px; overflow: auto; border: 1px solid var(--el-border-color-light); border-radius: 6px; }
.agent-detail { border-bottom: 1px solid var(--el-border-color-lighter); margin-top: 8px; padding: 5px 0 10px; }
.agent-detail summary { font-size: 13px; cursor: pointer; font-weight: 600; }
.agent-original pre { max-height: 22rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.agent-memory ul { padding-left: 20px; font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.agent-evidence { padding: 0; list-style: none; }
.agent-evidence li { margin-bottom: 10px; }
.agent-evidence li > * { display: block; }
.agent-evidence q { color: var(--el-text-color-secondary); }
.agent-preview :deep(.el-table) { margin-top: 10px; }
.agent-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.generation-progress { min-width: 0; text-align: start; flex: 1 1 240px; }
.generation-progress strong { font-size: 14px; }
.progress-metrics { display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 4px; color: var(--el-text-color-secondary); font-size: 12px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.progress-output { margin-top: 4px; font-size: 12px; }
.progress-output summary { cursor: pointer; color: var(--el-color-primary); }
.progress-output pre { max-height: 5rem; margin: 4px 0 0; padding: 6px 8px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--el-fill-color-light); border-radius: 4px; }
.agent-actions { margin-inline-start: auto; }
@media (max-width: 760px) {
    .agent-workspace { display: block; max-height: 66vh; }
    .agent-input, .agent-preview { overflow: visible; padding: 4px; border: 0; }
    .agent-preview { margin-top: 14px; }
}
</style>
