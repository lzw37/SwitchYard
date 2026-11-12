import type { SolveSettings } from './solveSettings'

export type SolveJobStatus = 'draft' | 'queued' | 'running' | 'cancelling' | 'cancelled' | 'completed' | 'failed'

export interface SolveJob {
    jobId: string
    name: string
    revision: number
    settings?: SolveSettings
    createdAt: string
    agentId: string
    agentName: string
    modelId: string
    requestedBy: string
    status: SolveJobStatus
    progress: number
    progressMessage: string
    requiresAcknowledgement?: boolean
    acceptedAt?: string
    agentConnected?: boolean | null
    agentLastSeenAt?: string
    submittedAt: string
    startedAt?: string
    completedAt?: string
    error?: string
    warnings?: string[]
    result?: Record<string, unknown>
    instanceId?: string
    stationSchemeId?: string
    sourceOperationPlanId?: string
    resultOperationPlanId?: string
    resultOperationPlanName?: string
    retryOfJobId?: string
}

export function isSolveJobActive(status: SolveJobStatus) {
    return status === 'queued' || status === 'running' || status === 'cancelling'
}

export function solveJobTagType(status: SolveJobStatus) {
    if (status === 'completed') return 'success'
    if (status === 'failed') return 'danger'
    if (isSolveJobActive(status)) return 'warning'
    return 'info'
}


export function isSolveJobWaitingForAgent(job: SolveJob) {
    return isSolveJobActive(job.status) && job.agentConnected === false
}

export function solveJobDisplayStatus(job: SolveJob): SolveJobStatus | 'waitingRecovery' | 'awaitingReceipt' {
    if (isSolveJobWaitingForAgent(job)) return 'waitingRecovery'
    if (job.status === 'queued' && job.requiresAcknowledgement && !job.acceptedAt) return 'awaitingReceipt'
    return job.status
}

export function isTrainByTrainJob(job: SolveJob) {
    return job.modelId === 'station-capacity-train-by-train-v1'
}

/** Sequential solves report completed train ratios; other models use elapsed time. */
export function solveJobTiming(job: SolveJob, now = Date.now()) {
    const limit = job.settings?.timeLimitSeconds
    const timeLimitSeconds = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : null
    const started = Date.parse(job.startedAt || '')
    const ended = isSolveJobActive(job.status) ? now : Date.parse(job.completedAt || '')
    const elapsed = job.status !== 'draft' && job.status !== 'queued' && Number.isFinite(started) && Number.isFinite(ended)
        ? Math.max(0, (ended - started) / 1000) : 0
    return {
        elapsedSeconds: Math.floor(elapsed),
        timeLimitSeconds,
        percentage: job.status === 'draft' || job.status === 'queued' ? 0
            : job.status === 'completed' ? 100
            : isTrainByTrainJob(job) ? Math.max(0, Math.min(100, Math.floor(Number.isFinite(job.progress) ? job.progress : 0)))
            : timeLimitSeconds === null ? 0 : Math.min(100, Math.floor(elapsed / timeLimitSeconds * 100)),
    }
}
