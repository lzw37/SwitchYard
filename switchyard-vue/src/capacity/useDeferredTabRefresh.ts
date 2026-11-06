import { onScopeDispose, ref, watch } from 'vue'

/** Refresh retained tabs, postponing replacement of editor data until editing finishes. */
export function useDeferredTabRefresh(options: {
    active: () => boolean
    scope: () => string
    blocked?: () => boolean
    automatic?: boolean
    refresh: (isCurrent: () => boolean) => Promise<void>
    onError?: (error: unknown) => void
}) {
    const refreshing = ref(false)
    let pending = false
    let version = 0
    let disposed = false
    let running: Promise<void> | undefined
    const ready = () => !disposed && options.active() && !options.blocked?.()

    function drain(): Promise<void> {
        if (running || !pending || !ready()) return running || Promise.resolve()
        running = (async () => {
            // Watchers may request a refresh while the component is still setting up.
            await Promise.resolve()
            while (pending && ready()) {
                pending = false
                const current = version, scope = options.scope()
                const isCurrent = () => current === version && scope === options.scope() && ready()
                refreshing.value = true
                try { await options.refresh(isCurrent) }
                catch (error) { if (isCurrent()) options.onError?.(error) }
                finally { refreshing.value = false }
            }
        })().finally(() => { running = undefined; if (pending && ready()) void drain() })
        return running
    }

    function request(): Promise<void> {
        if (disposed) return Promise.resolve()
        version++
        pending = true
        return drain()
    }

    watch(options.active, active => {
        version++
        pending = false
        if (active && options.automatic !== false) void request()
    }, { flush: 'sync' })
    watch(options.scope, () => { version++; pending = false }, { flush: 'sync' })
    if (options.blocked) watch(options.blocked, blocked => {
        if (blocked && refreshing.value) { version++; pending = true }
        if (!blocked) void drain()
    }, { flush: 'sync' })
    onScopeDispose(() => { disposed = true; version++; pending = false })
    return { request, refreshing }
}
