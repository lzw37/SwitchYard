import axios from 'axios'
import SHA256 from 'crypto-js/sha256.js'
import type { CalculationParameterSet } from './calculationParameterSets'
import type { ActivityType, ProcessCatalog, ProcessFeasibilityResult, ProcessScope, ProcessTemplate } from './operationProcess'

export const processAgentSchemaVersion = '1' as const
export type ProcessAgentStationType = 'high-speed' | 'district' | 'other'
export interface ProcessAgentMemoryUse {
    id: string
    revision: number
    kind: 'procedural' | 'semantic' | 'episodic'
}

export interface ProcessAgentIntent {
    name: string
    description?: string
    activities: {
        key: string
        name: string
        type: ActivityType
        minDuration?: number | null
        maxDuration?: number | null
        startTime?: number | null
        endTime?: number | null
        routeIDs: string[]
        sourceText: string
    }[]
    precedences: {
        leadingEvent: string
        followingEvent: string
        interval?: number | null
        isExact?: boolean | null
        sourceText: string
    }[]
    /** Spatial attachment to the anchor owned by a Dwelling activity in this intent. */
    eventAnchorBindings?: { event: string; dwellingKey: string }[] | null
    questions: string[]
}

export interface ProcessAgentContext extends ProcessScope {
    instanceName?: string
    schemaVersion: '1'
    contextVersion: string
    stationSchemeName: string
    catalog: ProcessCatalog
    references: {
        templateID: string; revision: number; name: string; description: string
        activities: Omit<ProcessAgentIntent['activities'][number], 'sourceText'>[]
        precedences: Omit<ProcessAgentIntent['precedences'][number], 'sourceText'>[]
    }[]
    layout: {
        nodes: { id: string; name: string; x: number; y: number; actualX: number | null }[]
        platforms?: { id: string; name: string | null; x: number; y: number; width: number; height: number }[]
        links: { id: string; name: string | null; fromNodeID: string; toNodeID: string }[]
        cells: { id: string; name: string | null; linkIDs: string[] }[]
        signals: { id: string; name: string | null; type: string | null; direction: string | null; bindingNodeID: string | null }[]
        routeEnds: { id: string; bindingNodeID: string | null; type: string | null; segmentTag: string | null; sidingTag: string | null }[]
        routePaths: { routeID: string; nodeIDs: string[]; linkIDs: string[]; cellIDs: string[]; signalIDs: string[]; trainTypes?: string[] }[]
    }
    routeTimings: Record<string, {
        operationTimeSeconds: number | null
        occupations: { cellID: string; cellName: string; startSeconds: number; endSeconds: number }[]
        missingParameters: string[]
    }>
    parameterSets: CalculationParameterSet[]
    calculationParameterSetID: string
    agents: string[]
    defaultAgentID: string
}

export interface ProcessAgentRetry {
    requestNumber: number
    scope: 'batch' | 'draft'
    itemIndex?: number
    processName?: string
    reasons: string[]
}

export interface ProcessAgentRetryCounts {
    batchRetries: number
    draftRepairs: { itemIndex: number; processName?: string; count: number }[]
}

export interface ProcessAgentBatchCheck {
    state: 'queued' | 'running' | 'complete' | 'unavailable' | 'error'
    result?: ProcessFeasibilityResult
    message?: string
}

export interface ProcessAgentDraftResult {
    schemaVersion: '1'
    processingMode?: 'asGenerated'
    rawOutput?: string | null
    processName?: string
    sourceTexts?: string[]
    agentID?: string
    generationAttempts?: number
    retryHistory?: ProcessAgentRetry[]
    memoryUses?: ProcessAgentMemoryUse[]
    assumptions?: string[]
    template?: ProcessTemplate | null
    intent?: ProcessAgentIntent | null
    diagnostics: string[]
    questions: string[]
    feasibility?: ProcessFeasibilityResult | null
    /** Editor session report, kept separate from the generated source. */
    batchCheck?: ProcessAgentBatchCheck
}

export interface ProcessAgentBatchResult {
    schemaVersion: '1'
    processingMode?: 'asGenerated'
    rawOutput?: string | null
    drafts: ProcessAgentDraftResult[]
    diagnostics: string[]
    agentID?: string
    generationAttempts?: number
    retryHistory?: ProcessAgentRetry[]
    memoryUses?: ProcessAgentMemoryUse[]
    assumptions?: string[]
}

export interface ProcessAgentProgress {
    stage: 'context' | 'memory' | 'request' | 'reasoning' | 'output' | 'preview' | 'review' | 'validation' | 'repair' | 'validated' | 'waiting'
    draft?: ProcessAgentDraftResult
    attempt?: number
    requestNumber?: number
    reasoningDelta?: string
    itemIndex?: number
    itemCount?: number
    processName?: string
    outputChars?: number
    outputPreview?: string
    memoryCount?: number
    accepted?: boolean
    feasibilityStatus?: ProcessFeasibilityResult['status']
    retry?: ProcessAgentRetry
}

type GenerationResult = ProcessAgentBatchResult | ProcessAgentDraftResult
type OnProgress = (progress: ProcessAgentProgress) => void

class GenerationStreamError extends Error {
    readonly code = 'ERR_PROCESS_STREAM'
}

async function readGenerationStream(stream: ReadableStream<Uint8Array>, onProgress: OnProgress, signal?: AbortSignal): Promise<GenerationResult> {
    const reader = stream.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const fragments: string[] = []
    const cancel = () => { void reader.cancel().catch(() => {}) }
    const checkCancellation = () => { if (signal?.aborted) throw new DOMException('Generation cancelled.', 'AbortError') }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
        while (true) {
            checkCancellation()
            const { done, value } = await reader.read()
            checkCancellation()
            const lines = decoder.decode(value, { stream: !done }).split('\n')
            for (const [index, part] of lines.entries()) {
                if (part) fragments.push(part)
                if (index === lines.length - 1 && !done) break
                const line = fragments.join('').trim()
                fragments.length = 0
                if (!line) continue
                const frame = JSON.parse(line)
                if (frame.type === 'result' && frame.result?.schemaVersion) return frame.result
                if (frame.type === 'error' && typeof frame.message === 'string') {
                    throw Object.assign(new Error(frame.message), { response: { status: frame.status, data: { message: frame.message } } })
                }
                if (frame.type !== 'progress' || typeof frame.progress?.stage !== 'string')
                    throw new GenerationStreamError('Invalid generation progress frame.')
                onProgress(frame.progress)
                checkCancellation()
            }
            if (done) throw new GenerationStreamError('Generation stream ended before a result arrived.')
        }
    } catch (error) {
        checkCancellation()
        if (error instanceof Error && ('response' in error || error instanceof GenerationStreamError)) throw error
        throw new GenerationStreamError('Could not read the generation stream.')
    } finally {
        signal?.removeEventListener('abort', cancel)
        cancel()
        reader.releaseLock()
    }
}

/** The open editor keeps unadopted siblings until the station scope changes. */
export interface ProcessAgentReviewBatch extends ProcessScope {
    saveRequestID?: string
    description: string
    stationType: ProcessAgentStationType | 'auto'
    calculationParameterSetID: string
    contextVersion: string
    agentID: string
    generationAttempts?: number
    retryHistory?: ProcessAgentRetry[]
    legacyRetryCounts?: ProcessAgentRetryCounts
    drafts: ProcessAgentDraftResult[]
    diagnostics: string[]
    selectedIndex: number
}

/** The v1 host counts each shared batch call once globally and once in every original draft. */
export function inferLegacyRetryCounts(batch: ProcessAgentBatchResult): ProcessAgentRetryCounts | undefined {
    const total = batch.generationAttempts
    if (!total || total <= 1 || !Number.isSafeInteger(total) || batch.drafts.length < 2) return
    const counts = batch.drafts.map(draft => draft.generationAttempts ?? 0)
    if (counts.some(value => !Number.isSafeInteger(value) || value < 1 || value > total)) return
    const shared = (counts.reduce((sum, count) => sum + count, 0) - total) / (counts.length - 1)
    if (!Number.isInteger(shared) || shared < 1 || counts.some(count => count < shared)) return
    return {
        batchRetries: shared - 1,
        draftRepairs: batch.drafts.flatMap((draft, index) => counts[index]! > shared
            ? [{ itemIndex: index + 1, processName: draft.processName || draft.intent?.name || draft.template?.name, count: counts[index]! - shared }]
            : []),
    }
}

export interface ProcessAgentProposal {
    intent: ProcessAgentIntent
    calculationParameterSetID: string
    contextVersion: string
}

export function hasBatchOutput(source?: { intent?: ProcessAgentIntent | null; rawOutput?: string | null } | null) {
    if (source?.intent || typeof source?.rawOutput !== 'string') return false
    const raw = source.rawOutput.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '').trim()
    const batch = /^\{\s*"processes"\s*:\s*\[/.test(raw) ? /\]\s*\}$/.test(raw) : /^\[\s*\{/.test(raw) && raw.endsWith(']')
    return batch && /"activities"\s*:\s*\[/.test(raw)
}

export function savedBatchSource(template: ProcessTemplate, siblings: ProcessTemplate[]) {
    const source = template.generatedDraft
    if (!hasBatchOutput(source) || !source?.rawOutput) return null
    // The save endpoint compares the key as well as the payload on every retry, including after reload.
    const hex = SHA256(JSON.stringify(['process-agent-recovery', template.instanceID, template.stationSchemeID, template.id])).toString()
    const saveRequestID = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
    const savedItems = new Map<number, string>()
    if (source.requestId) {
        for (const sibling of siblings) {
            const item = sibling.generatedDraft
            if (sibling.id !== template.id && sibling.instanceID === template.instanceID && sibling.stationSchemeID === template.stationSchemeID &&
                item?.requestId === source.requestId && item.index != null && item.rawOutput) savedItems.set(item.index, item.rawOutput)
        }
    }
    return { rawOutput: source.rawOutput, saveRequestID, savedItems }
}
export type SavedBatchSource = NonNullable<ReturnType<typeof savedBatchSource>>

type ProcessAgentScope = ProcessScope & { calculationParameterSetID?: string; contextVersion?: string }

export const processAgentApi = {
    async context(scope: ProcessScope, calculationParameterSetID?: string, signal?: AbortSignal) {
        const response = await axios.get<ProcessAgentContext>('/OperationProcess/AgentContext', {
            params: { ...scope, calculationParameterSetID, schemaVersion: processAgentSchemaVersion }, signal,
        })
        return response.data
    },
    async generate(input: ProcessAgentScope & { agentID?: string; stationType?: ProcessAgentStationType; description: string; answers?: string[] },
        signal?: AbortSignal, onProgress?: OnProgress): Promise<GenerationResult> {
        const url = '/OperationProcess/GenerateDraft'
        const payload = { ...input, schemaVersion: processAgentSchemaVersion, allowMultiple: true }
        const config = { signal, timeout: 0 }
        if (!onProgress || typeof ReadableStream === 'undefined' || typeof fetch === 'undefined')
            return (await axios.post<GenerationResult>(url, payload, config)).data

        // Use the existing Axios instance so the API base URL, authorization and token refresh still apply.
        const accept = input.agentID === 'deepseek' ? 'application/x-ndjson; previews=1; reasoning=1' : 'application/x-ndjson; previews=1'
        const response = await axios.post<ReadableStream<Uint8Array> | GenerationResult>(url, payload, {
            ...config, adapter: 'fetch', responseType: 'stream', headers: { Accept: accept },
        }).catch(async (error: unknown) => {
            if (axios.isAxiosError<ReadableStream<Uint8Array>>(error) && error.response?.data?.getReader) {
                try { error.response.data = await new Response(error.response.data).json() } catch { /* Preserve HTTP status. */ }
            }
            throw error
        })
        const body = response.data
        if (!('getReader' in body)) return body
        if (String(response.headers['content-type']).split(';')[0]?.trim() === 'application/x-ndjson')
            return readGenerationStream(body, onProgress, signal)
        // A server running the original endpoint can return the ordinary draft JSON to this same POST.
        return await new Response(body).json()
    },
    async preview(input: ProcessAgentScope & { intent: ProcessAgentIntent }, signal?: AbortSignal) {
        const response = await axios.post<ProcessAgentDraftResult>('/OperationProcess/PreviewAgentDraft',
            { ...input, schemaVersion: processAgentSchemaVersion }, { signal, timeout: 30000 })
        return response.data
    },
    async previewBatchOutput(scope: ProcessScope, rawOutput: string, signal?: AbortSignal) {
        const response = await axios.post<ProcessAgentBatchResult>('/OperationProcess/PreviewAgentBatchOutput',
            { ...scope, schemaVersion: processAgentSchemaVersion, rawOutput }, { signal, timeout: 30000 })
        return response.data
    },
    async compile(input: ProcessAgentScope & { intent: ProcessAgentIntent }, signal?: AbortSignal) {
        const response = await axios.post<ProcessAgentDraftResult>('/OperationProcess/CompileAgentDraft',
            { ...input, schemaVersion: processAgentSchemaVersion }, { signal, timeout: 30000 })
        return response.data
    },
    async saveGeneratedDrafts(scope: ProcessScope, requestId: string, drafts: ProcessAgentDraftResult[], signal?: AbortSignal) {
        const response = await axios.post<{ templates: ProcessTemplate[] }>('/OperationProcess/SaveGeneratedDrafts', {
            ...scope, requestId, drafts: drafts.map(({ batchCheck: _batchCheck, ...draft }) => ({
                processName: draft.processName ?? draft.intent?.name ?? draft.template?.name,
                sourceTexts: draft.sourceTexts, intent: draft.intent,
                rawOutput: draft.rawOutput ?? (draft.intent ? undefined : JSON.stringify(draft)),
            })),
        }, { signal, timeout: 30000 })
        return response.data.templates
    },
}
