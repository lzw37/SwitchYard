import { conflictMovementKey, conflictOccupationKey, findOccupationConflicts } from '../operationPlanConflicts.ts'
import { getStationRouteHighlightColor } from '../routeColors.ts'

export interface PreviewMovement {
    trainID: string
    movementID: string
    routeID: string
    isDraft?: boolean
    cellOccupations?: { cellID: string; startSeconds: number; endSeconds: number }[]
}

export interface PreviewRoute {
    id: string
    name?: string
    type?: string
    linkIDs?: string[]
    nodeIDs?: string[]
    startNodeID?: string
    endNodeID?: string
}

export interface PreviewCell { id: string; name?: string; linkIDs?: string[] }
export interface PreviewHighlight {
    key: string
    linkIds: string[]
    nodeIds: string[]
    arrowNodeIds: string[]
    arrowVisible: boolean
    color: string
    occupancy?: boolean
}

// Distinct colors identify the traction calculation route and its continuation.
const trainColors = ['#2563eb', '#059669', '#9333ea', '#d97706', '#0891b2', '#4f46e5']
export const previewTrainColor = (index: number) => trainColors[index % trainColors.length]!

function routeHighlight(route: PreviewRoute, key: string, color: string): PreviewHighlight | null {
    if (!route.linkIDs?.length) return null
    const nodeIds = [...new Set([...(route.nodeIDs || []), route.startNodeID, route.endNodeID].filter((id): id is string => !!id))]
    const arrowNodeIds = route.nodeIDs?.length ? route.nodeIDs : [route.startNodeID, route.endNodeID].filter((id): id is string => !!id)
    return { key, linkIds: route.linkIDs, nodeIds, arrowNodeIds, arrowVisible: arrowNodeIds.length >= 2, color }
}

/** A traction run displays its current route and continuation, without plan conflict claims. */
export function buildSelectedRoutePreview(routeIDs: readonly string[], routes: readonly PreviewRoute[]) {
    const routeMap = new Map(routes.map(route => [route.id, route]))
    const highlights: PreviewHighlight[] = []
    let missingRouteCount = 0
    for (const [index, id] of [...new Set(routeIDs.filter(Boolean))].entries()) {
        const route = routeMap.get(id)
        const highlight = route && routeHighlight(route, `route:${id}`, previewTrainColor(index))
        if (highlight) highlights.push(highlight)
        else missingRouteCount++
    }
    return { highlights, missingRouteCount }
}

/** Use the plan's absolute resource intervals, never spatial overlap alone. */
export function buildStationRoutePreview(
    selectedTrainIDs: readonly string[], movements: readonly PreviewMovement[],
    routes: readonly PreviewRoute[], cells: readonly PreviewCell[],
) {
    const selected = new Set(selectedTrainIDs)
    const selectedMovements = movements.filter(movement => selected.has(movement.trainID) && !movement.isDraft)
    const routeMap = new Map(routes.map(route => [route.id, route]))
    const highlights: PreviewHighlight[] = []
    const missingRouteIDs = new Set<string>()
    for (const movement of selectedMovements) {
        const route = routeMap.get(movement.routeID)
        const highlight = route && routeHighlight(route, `route:${conflictMovementKey(movement.trainID, movement.movementID)}`,
            getStationRouteHighlightColor(route.type || ''))
        if (!highlight) {
            missingRouteIDs.add(conflictMovementKey(movement.trainID, movement.movementID))
            continue
        }
        highlights.push(highlight)
    }
    const detected = findOccupationConflicts(selectedMovements.flatMap(movement => (movement.cellOccupations || []).map(occupation => ({
        ...occupation, trainID: movement.trainID, movementID: movement.movementID,
        key: conflictOccupationKey(movement.trainID, movement.movementID, occupation.cellID),
    }))))
    const conflicts = new Map<string, { key: string; cellID: string; trainID: string; movementID: string;
        otherTrainID: string; otherMovementID: string; startSeconds: number; endSeconds: number }>()
    for (const movement of selectedMovements) {
        const ownKey = conflictMovementKey(movement.trainID, movement.movementID)
        for (const detail of detected.movements.get(ownKey)?.details || []) {
            const peers = [ownKey, conflictMovementKey(detail.trainID, detail.movementID)].sort()
            const key = JSON.stringify([peers, detail.cellID, detail.startSeconds, detail.endSeconds])
            if (!conflicts.has(key)) conflicts.set(key, { key, cellID: detail.cellID,
                trainID: movement.trainID, movementID: movement.movementID,
                otherTrainID: detail.trainID, otherMovementID: detail.movementID,
                startSeconds: detail.startSeconds, endSeconds: detail.endSeconds })
        }
    }
    const cellMap = new Map(cells.map(cell => [cell.id, cell]))
    const conflictCellIDs = [...new Set([...conflicts.values()].map(conflict => conflict.cellID))]
    // Draw conflict circuits last so the train routes cannot obscure them.
    for (const id of conflictCellIDs) {
        highlights.push({ key: `conflict:${id}`, linkIds: cellMap.get(id)?.linkIDs || [], nodeIds: [],
            arrowNodeIds: [], arrowVisible: false, color: '#dc2626', occupancy: true })
    }
    return { highlights, conflicts: [...conflicts.values()].sort((a, b) => a.startSeconds - b.startSeconds || a.key.localeCompare(b.key)),
        missingRouteCount: missingRouteIDs.size }
}
