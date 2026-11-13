export const stationRouteTypes = ['Arrival', 'Departure', 'Through', 'Shunting', 'Locomotive', 'Dwelling'] as const

export function isThroughRouteType(type: string): boolean {
    return ['through', 'pass', '通过', '通过进路'].includes(String(type || '').replace(/\s+/g, '').toLowerCase())
}

export function normalizeRouteEndType(type: string): string {
    const key = String(type || '').replace(/[\s_-]/g, '').toLowerCase()
    if (key === 'stationentrance' || key === 'entrance') return 'entrance'
    if (key === 'stationexit' || key === 'exit') return 'exit'
    if (key === 'stationentranceandexit' || key === 'entranceandexit') return 'entranceAndExit'
    if (key === 'departuresignal') return 'departureSignal'
    if (key === 'locomotivedepot') return 'locomotiveDepot'
    if (key === 'locomotivewaitingline') return 'locomotiveWaitingLine'
    return key
}

/** Existing station boundary route ends represent home signals in either travel direction. */
export function isStationBoundaryRouteEnd(type: string): boolean {
    return ['entrance', 'exit', 'entranceAndExit'].includes(normalizeRouteEndType(type))
}

export function isHomeSignalType(type: string): boolean {
    const key = String(type || '').replace(/[\s_-]/g, '').toLowerCase()
    return key === 'home' || key === '进站信号机' || key.startsWith('homesignal')
}

export function inferStationRouteType(startType: string, endType: string): typeof stationRouteTypes[number] {
    const start = normalizeRouteEndType(startType), end = normalizeRouteEndType(endType)
    if ([start, end].some(type => type === 'locomotiveDepot' || type === 'locomotiveWaitingLine')) return 'Locomotive'
    if (isStationBoundaryRouteEnd(start) && isStationBoundaryRouteEnd(end)) return 'Through'
    if (isStationBoundaryRouteEnd(start) && end === 'departureSignal') return 'Arrival'
    if (start === 'departureSignal' && isStationBoundaryRouteEnd(end)) return 'Departure'
    return 'Shunting'
}
