import { onScopeDispose, ref, shallowRef, triggerRef, watch } from 'vue'

export interface SolveLogEntry { sequence: number; timestamp: string; text: string }
export interface SolveLogPage { entries: SolveLogEntry[]; nextSequence: number; hasMore: boolean; isComplete?: boolean }
interface Options {
    jobId: () => string
    instanceId: () => string
    enabled: () => boolean
    loadPage: (jobId: string, after: number, signal: AbortSignal) => Promise<SolveLogPage>
    errorMessage: () => string
}

export function useSolveJobLogs(options: Options) {
    const entries = shallowRef<SolveLogEntry[]>([])
    const loading = ref(false)
    const error = ref('')
    const hasMore = ref(false)
    const complete = ref<boolean>()
    let cursor = 0, version = 0, disposed = false
    let controller: AbortController | undefined
    let continuation: ReturnType<typeof setTimeout> | undefined
    let requested = false
    async function refresh() {
        if (disposed || !options.enabled() || !options.jobId() || !options.instanceId()) return
        if (loading.value) { requested = true; return }
        clearTimeout(continuation); continuation = undefined
        requested = false
        const current = version, jobId = options.jobId()
        controller = new AbortController()
        const signal = controller.signal
        const isCurrent = () => !disposed && current === version && !signal.aborted
        loading.value = true
        let succeeded = false
        try {
            const started = Date.now()
            for (let page = 0; page < 32; page++) {
                const result = await options.loadPage(jobId, cursor, signal)
                if (!isCurrent()) return
                const fresh = result.entries.filter(entry => entry.sequence > cursor)
                const next = fresh[fresh.length - 1]?.sequence ?? cursor
                if (result.hasMore && next <= cursor) throw new Error('Log cursor did not advance')
                if (fresh.length) { entries.value.push(...fresh); triggerRef(entries) }
                cursor = next
                hasMore.value = result.hasMore
                complete.value = result.isComplete
                error.value = ''
                if (!result.hasMore || Date.now() - started >= 200) break
            }
            succeeded = true
        } catch {
            if (isCurrent()) error.value = options.errorMessage()
        } finally {
            if (isCurrent()) {
                loading.value = false
                // 有积压时让出执行权后立即追赶，不等下一次轮询。
                if ((succeeded && hasMore.value) || requested) continuation = setTimeout(() => void refresh(), 0)
            }
        }
    }
    function invalidate() {
        version++; controller?.abort()
        clearTimeout(continuation); continuation = undefined; requested = false; loading.value = false
    }
    watch([options.jobId, options.instanceId], () => {
        invalidate()
        entries.value = []; cursor = 0; error.value = ''; hasMore.value = false; complete.value = undefined
        void refresh()
    }, { immediate: true, flush: 'sync' })
    watch(options.enabled, enabled => { invalidate(); if (enabled) void refresh() }, { flush: 'sync' })
    onScopeDispose(() => { disposed = true; invalidate() })
    return { entries, loading, error, hasMore, complete, refresh }
}
