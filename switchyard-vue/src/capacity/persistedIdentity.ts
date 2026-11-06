/** Save endpoints preserve item order while replacing temporary identities. */
export function savedSelectionID(before: string[], after: string[], selectedID: string): string {
    if (after.includes(selectedID)) return selectedID
    const index = before.indexOf(selectedID)
    return before.length === after.length && index >= 0 ? after[index] || '' : ''
}

interface PlanScope { instanceID: string; stationSchemeID: string; operationPlanID: string }
interface SavedTrainIdentity extends PlanScope { id: string }
interface SavedMovementIdentity extends PlanScope { trainID: string; movementID: string }

/** A creation response owns its IDs; validate its scope and internal references. */
export function validSavedTrainIdentities(scope: PlanScope, train: SavedTrainIdentity,
    movements: (SavedMovementIdentity | null)[], expectedCount: number): boolean {
    const matchesScope = (row: PlanScope) => row.instanceID === scope.instanceID &&
        row.stationSchemeID === scope.stationSchemeID && row.operationPlanID === scope.operationPlanID
    return Boolean(train.id) && matchesScope(train) && movements.length === expectedCount &&
        movements.every(row => row !== null && Boolean(row.movementID) && row.trainID === train.id && matchesScope(row)) &&
        new Set(movements.map(row => row?.movementID)).size === expectedCount
}

const referenceFields = new Set([
    'nodelist', 'linklist', 'switchlist', 'celllist', 'interruptcelllist', 'signallist', 'routelist', 'anchorlist',
    'startevent', 'endevent', 'leadingevent', 'followingevent', 'selectedroute', 'selectedanchor', 'startanchor', 'endanchor',
    'startlocationsbyroute', 'endlocationsbyroute', 'startlocationidsbyroute', 'endlocationidsbyroute', 'anchorchoicesbylocation',
    'activitymovementmap',
])
const identityKeyedFields = new Set(['routeoccupations', 'eventtimes'])

function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)]))
    return value
}

function identities(value: unknown, field = ''): unknown {
    if (Array.isArray(value)) {
        const items = value.map(item => identities(item))
        return items.some(item => item !== null) ? items : null
    }
    if (!value || typeof value !== 'object') return null
    const entries = Object.entries(value).map(([key, child]) => {
        const normalized = key.toLowerCase()
        const protectedField = /(^id$|ids?$|idlist$)/.test(normalized) || referenceFields.has(normalized)
        return [key, protectedField ? canonical(child) : identities(child, normalized)] as const
    }).filter(([, child]) => child !== null)
    // Parameter-set and event identities are dictionary keys; timing values remain editable.
    if (identityKeyedFields.has(field)) entries.push(['$identityKeys', Object.keys(value).sort()])
    return entries.length ? Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b))) : null
}

/** Raw solver JSON may change parameters, but never identities or their references. */
export function sameSolveInputIdentities(original: unknown, edited: unknown): boolean {
    return JSON.stringify(identities(original)) === JSON.stringify(identities(edited))
}
