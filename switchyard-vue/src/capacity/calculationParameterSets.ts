import { onScopeDispose, ref, watch } from 'vue'
import axios from 'axios'

export interface CalculationParameterSet { id: string; name: string; isDefault: boolean }

export function normalizeCalculationParameterSet(value: any): CalculationParameterSet {
    return { id: String(value.id ?? value.ID ?? ''), name: String(value.name ?? value.Name ?? ''),
        isDefault: Boolean(value.isDefault ?? value.IsDefault) }
}

export function useCalculationParameterSets(instanceID: () => string, stationSchemeID: () => string, active?: () => boolean | undefined) {
    const sets = ref<CalculationParameterSet[]>([])
    const loading = ref(false)
    const error = ref('')
    let version = 0
    let disposed = false
    onScopeDispose(() => { disposed = true; version++ })
    async function reload() {
        if (disposed) return
        const scope = { instanceID: instanceID(), stationSchemeID: stationSchemeID() }
        const current = ++version
        if (!scope.instanceID || !scope.stationSchemeID) { sets.value = []; loading.value = false; return }
        loading.value = true
        error.value = ''
        try {
            const response = await axios.get('/StationLayout/GetCalculationParameterSets', { params: scope })
            if (current !== version || scope.instanceID !== instanceID() || scope.stationSchemeID !== stationSchemeID()) return
            sets.value = response.data.map(normalizeCalculationParameterSet)
        } catch (reason: any) {
            // A failed refresh must not erase the choices used by an in-progress draft.
            if (current === version) error.value = String(reason.response?.data ?? reason.message)
        } finally { if (current === version) loading.value = false }
    }
    watch([instanceID, stationSchemeID], () => { sets.value = []; void reload() }, { immediate: true })
    if (active) watch(active, (value, previous) => {
        if (value && previous === false) void reload()
    })
    return { sets, loading, error, reload }
}
