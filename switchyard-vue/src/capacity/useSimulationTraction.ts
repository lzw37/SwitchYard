import { onScopeDispose, ref, shallowRef } from 'vue'
import type { StationLayoutDocument } from '@switchyard/station-layout'
import { buildRouteProfile, parseRouteIds, type TractionStationRoute } from '../traction/routeProfile.ts'
import {
    loadTractionSets, loadTractionRoutes, loadTractionCalculation, loadTractionWorkspace,
    type StoredTractionCalculation, type TractionRouteCase, type TractionScope,
} from '../traction/tractionWorkspace.ts'
import { createSimulationTractionMotion, type SimulationTractionMotion } from './simulationTractionMotion.ts'

export interface SimulationTractionContext {
    instanceID: string
    stationSchemeID: string
    document: StationLayoutDocument | null
    routes: readonly TractionStationRoute[]
    routeIDs: readonly string[]
}

const sameDistance = (left: number, right: number) => Math.abs(left - right) <= 1e-6
function sharedChainagesMatch(
    saved: readonly { id: string; positionM: number }[], current: readonly { id: string; positionM: number }[],
) {
    const currentByID = new Map(current.map(point => [point.id, point.positionM]))
    return saved.every(point => !currentByID.has(point.id) || sameDistance(point.positionM, currentByID.get(point.id)!))
}

/** Read saved results only. A playback must never select, save or calculate a traction workspace. */
export function useSimulationTraction(getContext: () => SimulationTractionContext) {
    const profiles = shallowRef<ReadonlyMap<string, SimulationTractionMotion>>(new Map())
    const loading = ref(false)
    const error = shallowRef<unknown>(null)
    let version = 0

    function clear() {
        version++
        profiles.value = new Map()
        loading.value = false
        error.value = null
    }

    async function reload() {
        clear()
        const requestVersion = version
        const context = getContext()
        const current = () => requestVersion === version
        const routeMap = new Map(context.routes.map(route => [route.id, route]))
        const routeIDs = [...new Set(context.routeIDs)].filter(id => routeMap.has(id))
        if (!context.instanceID || !context.stationSchemeID || !routeIDs.length) return
        loading.value = true
        const loaded = new Map<string, SimulationTractionMotion>()
        let failure: unknown = null
        try {
            const catalog = await loadTractionSets(context)
            if (!current()) return
            // There is no train-ID association in saved traction cases. Use the
            // station's selected calculation set, never guess by a train label.
            const scope: TractionScope = { instanceID: context.instanceID,
                stationSchemeID: context.stationSchemeID, calculationSetID: catalog.selectedId }
            const cases = await loadTractionRoutes(scope)
            if (!current()) return
            const snapshots = new Map<string, Promise<Map<string, SimulationTractionMotion>>>()
            function readCase(row: TractionRouteCase) {
                let pending = snapshots.get(row.id)
                if (!pending) {
                    pending = (async () => {
                        const saved = await loadTractionCalculation({ ...scope, routeCaseID: row.id })
                        if (!current() || !saved) return new Map<string, SimulationTractionMotion>()
                        if (saved.selectedRouteId !== row.routeId || saved.continuationId !== row.continuationId) {
                            throw new Error('The saved traction calculation belongs to another route.')
                        }
                        return readRanges(saved, row)
                    })()
                    snapshots.set(row.id, pending)
                }
                return pending
            }
            async function readRanges(saved: StoredTractionCalculation, row: TractionRouteCase) {
                const result = new Map<string, SimulationTractionMotion>()
                const length = saved.request.profile.lengthM
                const departure = saved.result.departureSectionLengthM ?? 0
                const approach = saved.result.approachDistanceM
                    ?? Math.max(0, saved.result.lengthM - length - departure)
                if (![length, departure, approach].every(Number.isFinite) || length <= 0 || departure < 0 || approach < 0
                    || !sameDistance(saved.result.lengthM, length + approach + departure)) return result
                const ranges = [{ id: row.routeId, startM: 0, endM: length }]
                if (row.continuationId) {
                    const primary = routeMap.get(row.routeId), continuation = routeMap.get(row.continuationId)
                    if (!context.document || !primary || !continuation || primary.endNodeID !== continuation.startNodeID) return result
                    const workspace = await loadTractionWorkspace({ ...scope, routeCaseID: row.id })
                    if (!current() || !workspace || workspace.settings.selectedRouteId !== row.routeId
                        || workspace.settings.continuationId !== row.continuationId) return result
                    // Saved speed-limit anchors may split request segments again.
                    // Recover route boundaries from the original physical links.
                    const raw = buildRouteProfile(context.document, [primary, continuation],
                        workspace.settings.distanceMode === 'manual' ? { metersPerUnit: workspace.settings.metersPerUnit } : {})
                    if (raw.errors.length || !sameDistance(raw.lengthM, length)) return result
                    const savedProfile = saved.request.profile
                    // An unchanged total length does not guarantee an unchanged
                    // boundary between the primary route and its continuation.
                    // Speed anchors can add boundaries but never remove track ends.
                    const savedBoundaries = savedProfile.segments.map(segment => segment.endM)
                    let boundaryIndex = 0
                    for (const segment of raw.segments) {
                        while (boundaryIndex < savedBoundaries.length && savedBoundaries[boundaryIndex]! < segment.endM - 1e-6) boundaryIndex++
                        if (boundaryIndex === savedBoundaries.length || !sameDistance(segment.endM, savedBoundaries[boundaryIndex]!)) return result
                    }
                    const savedDevices = (savedProfile.devices ?? []).map(point => ({ ...point, id: `${point.type}:${point.id}` }))
                    const currentDevices = raw.devices.map(point => ({ ...point, id: `${point.type}:${point.id}` }))
                    const savedCells = new Map((savedProfile.cells ?? []).map(cell => [cell.id, cell]))
                    if (!sharedChainagesMatch(savedDevices, currentDevices)
                        || !sharedChainagesMatch(savedProfile.joints, raw.joints)
                        || raw.cells.some(cell => {
                            const stored = savedCells.get(cell.id)
                            return stored && (!sameDistance(stored.startM, cell.startM) || !sameDistance(stored.endM, cell.endM))
                        })) return result
                    let offset = 0
                    ranges.length = 0
                    for (const route of [primary, continuation]) {
                        const links = new Set(parseRouteIds(route.linkList))
                        const segments = raw.segments.slice(offset, offset + links.size)
                        if (!links.size || segments.length !== links.size
                            || new Set(segments.map(segment => segment.linkId)).size !== links.size
                            || segments.some(segment => !links.has(segment.linkId))) return result
                        ranges.push({ id: route.id, startM: segments[0]!.startM, endM: segments[segments.length - 1]!.endM })
                        offset += links.size
                    }
                    if (offset !== raw.segments.length) return result
                }
                for (const range of ranges) {
                    const motion = createSimulationTractionMotion(saved.result.samples, range.startM + approach, range.endM + approach)
                    if (motion) result.set(range.id, motion)
                }
                return result
            }
            // One failed route must not discard other trains' valid saved curves.
            // Bound simultaneous database reads and reuse combined snapshots.
            for (let index = 0; index < routeIDs.length && current(); index += 4) {
                await Promise.all(routeIDs.slice(index, index + 4).map(async routeID => {
                    const matching = cases.filter(row => row.routeId === routeID || row.continuationId === routeID)
                        .sort((a, b) => Number(!b.continuationId) - Number(!a.continuationId)
                            || Number(b.isCurrent) - Number(a.isCurrent)
                            || (b.savedAtUtc ?? '').localeCompare(a.savedAtUtc ?? '')
                            || Number(b.isSelected) - Number(a.isSelected) || a.id.localeCompare(b.id))
                    for (const row of matching) {
                        if (!current()) return
                        try {
                            const motion = (await readCase(row)).get(routeID)
                            if (motion) { loaded.set(routeID, motion); return }
                        } catch (cause) { failure ??= cause }
                    }
                }))
            }
            if (current()) profiles.value = loaded
        } catch (cause) { failure = cause }
        finally {
            if (current()) { loading.value = false; error.value = failure }
        }
    }

    onScopeDispose(clear)
    return { profiles, loading, error, reload, clear }
}
