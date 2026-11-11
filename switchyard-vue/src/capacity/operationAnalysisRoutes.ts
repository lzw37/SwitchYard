export interface OperationAnalysisRouteDetails {
    routeType: string
    startNodeID: string
    startNodeName: string
    endNodeID: string
    endNodeName: string
}

export interface OperationAnalysisRouteRow extends OperationAnalysisRouteDetails {
    routeID: string
    routeName: string
}

export interface OperationAnalysisRouteFilters {
    types: string[]
    startNodeIDs: string[]
    endNodeIDs: string[]
    description: string
}

const routeTypeAliases: Record<string, string> = {
    arrival: 'arrival', arr: 'arrival', '接车': 'arrival', '接车进路': 'arrival',
    departure: 'departure', dep: 'departure', '发车': 'departure', '发车进路': 'departure',
    through: 'through', pass: 'through', '通过': 'through', '通过进路': 'through',
    shunting: 'shunting', '调车': 'shunting', '调车进路': 'shunting',
    locomotive: 'locomotive', '机车出入段': 'locomotive', '机车出入段进路': 'locomotive', '机车走行': 'locomotive',
    dwelling: 'dwelling', '停留': 'dwelling', '停留进路': 'dwelling',
}

export function normalizeAnalysisRouteType(type: string): string {
    const trimmed = String(type || '').trim()
    return routeTypeAliases[trimmed.replace(/\s+/g, '').toLowerCase()] || trimmed
}

export function analysisRouteTypeLabelKey(type: string): string | undefined {
    const normalized = normalizeAnalysisRouteType(type)
    return ['arrival', 'departure', 'through', 'shunting', 'locomotive', 'dwelling'].includes(normalized)
        ? `routeDesign.stationRoute.types.${normalized}`
        : undefined
}

export function createOperationAnalysisRouteFilters(): OperationAnalysisRouteFilters {
    return { types: [], startNodeIDs: [], endNodeIDs: [], description: '' }
}

export function hasOperationAnalysisRouteFilters(filters: OperationAnalysisRouteFilters): boolean {
    return filters.types.length > 0 || filters.startNodeIDs.length > 0 || filters.endNodeIDs.length > 0 || Boolean(filters.description.trim())
}

export function buildOperationAnalysisRouteDetails(
    route: { type: string; startNodeID: string; endNodeID: string } | undefined,
    nodeNames: Readonly<Record<string, string>>,
    routeEndNames: ReadonlyMap<string, string>,
): OperationAnalysisRouteDetails {
    const startNodeID = route?.startNodeID.trim() || ''
    const endNodeID = route?.endNodeID.trim() || ''
    const name = (id: string) => {
        if (!id) return ''
        const routeEndName = routeEndNames.get(id)
        if (routeEndName) return routeEndName
        const nodeName = nodeNames[id]?.trim()
        return nodeName && nodeName !== id ? `${nodeName} (${id})` : id
    }
    return { routeType: normalizeAnalysisRouteType(route?.type || ''), startNodeID, startNodeName: name(startNodeID), endNodeID, endNodeName: name(endNodeID) }
}

export function matchesOperationAnalysisRoute(row: OperationAnalysisRouteRow, filters: OperationAnalysisRouteFilters): boolean {
    if (filters.types.length && !filters.types.some(type => normalizeAnalysisRouteType(type) === normalizeAnalysisRouteType(row.routeType))) return false
    if (filters.startNodeIDs.length && !filters.startNodeIDs.includes(row.startNodeID)) return false
    if (filters.endNodeIDs.length && !filters.endNodeIDs.includes(row.endNodeID)) return false
    const description = filters.description.trim().toLowerCase()
    return !description || row.routeName.toLowerCase().includes(description)
}

interface OccupationTreeRow {
    rowType: string
    routeID: string
    children?: OccupationTreeRow[]
}

// Keep full-plan summary values; omit groups with no matching route and all rows when nothing matches.
export function filterOperationAnalysisOccupationRows<T extends OccupationTreeRow>(rows: T[], matches: (routeID: string) => boolean): T[] {
    const filtered = rows.flatMap(row => {
        if (row.rowType === 'route') return matches(row.routeID) ? [row] : []
        if (row.rowType === 'group') {
            const children = filterOperationAnalysisOccupationRows(row.children || [], matches)
            return children.length ? [{ ...row, children } as T] : []
        }
        return [row]
    })
    return filtered.some(row => row.rowType === 'route' || row.rowType === 'group') ? filtered : []
}
