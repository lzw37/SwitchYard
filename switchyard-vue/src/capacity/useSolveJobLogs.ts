import { onScopeDispose, ref, watch } from 'vue'

export interface SolveLogEntry { sequence: number; timestamp: string; text: string }
export interface SolveLogPage { entries: SolveLogEntry[]; nextSequence: number; hasMore: boolean }
interface Options {
    jobId: () => string
    instanceId: () => string
    enabled: () => boolean
    loadPage: (jobId: string, after: number, signal: AbortSignal) => Promise<SolveLogPage>
    errorMessage: () => string
}

export function useSolveJobLogs(options: Options) {
    const entries = ref<SolveLogEntry[]>([])
    const loading = ref(false)
    const error = ref('')
    const hasMore = ref(false)
    let cursor = 0, version = 0, disposed = false
    let controller: AbortController | undefined
    async function refresh() {
        if (disposed || loading.value || !options.enabled() || !options.jobId() || !options.instanceId()) return
        const current = version, jobId = options.jobId()
        controller = new AbortController()
        const signal = controller.signal
        const isCurrent = () => !disposed && current === version && !signal.aborted
        loading.value = true
        try {
            for (let page = 0; page < 8; page++) {
                const result = await options.loadPage(jobId, cursor, signal)
                if (!isCurrent()) return
                const fresh = result.entries.filter(entry => entry.sequence > cursor)
                const next = fresh[fresh.length - 1]?.sequence ?? cursor
                if (result.hasMore && next <= cursor) throw new Error('Log cursor did not advance')
                entries.value = entries.value.concat(fresh)
                cursor = next
                hasMore.value = result.hasMore
                error.value = ''
                if (!result.hasMore) break
            }
        } catch {
            if (isCurrent()) error.value = options.errorMessage()
        } finally { if (isCurrent()) loading.value = false }
    }
    watch([options.jobId, options.instanceId, options.enabled], () => {
        version++; controller?.abort()
        entries.value = []; cursor = 0; loading.value = false; error.value = ''; hasMore.value = false
        void refresh()
    }, { immediate: true, flush: 'sync' })
    onScopeDispose(() => { disposed = true; version++; controller?.abort() })
    return { entries, loading, error, hasMore, refresh }
}
