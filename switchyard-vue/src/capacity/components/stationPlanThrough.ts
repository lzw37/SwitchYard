import type { StationPlanRoute, StationPlanTrack } from './stationPlanView.ts'

/** Drawing waypoints only: ratios do not introduce timetable events or occupancy times. */
export interface StationPlanThroughTrack {
    trackID: string
    startNodeID: string
    endNodeID: string
    startRatio: number
    endRatio: number
}

export function stationPlanThroughTracks(route: StationPlanRoute, tracks: StationPlanTrack[]): StationPlanThroughTrack[] {
    const nodes = route.nodeIDs?.map(id => id.trim()) || []
    const links = route.linkIDs?.map(id => id.trim())
    if (nodes.length < 2 || nodes.some(id => !id) || (links?.length && links.length !== nodes.length - 1)) return []
    if (nodes[0] === route.endNodeID && nodes[nodes.length - 1] === route.startNodeID) { nodes.reverse(); links?.reverse() }
    if (nodes[0] !== route.startNodeID || nodes[nodes.length - 1] !== route.endNodeID) return []
    const named = tracks.filter(track => track.id && track.name.trim() && track.fromNodeID !== track.toNodeID)
    return nodes.slice(0, -1).flatMap((from, index) => {
        const to = nodes[index + 1]!
        const matches = named.filter(track => (!links?.length || track.id === links[index]) &&
            ((track.fromNodeID === from && track.toNodeID === to) || (track.toNodeID === from && track.fromNodeID === to)))
        // A shared endpoint or an alternative parallel track alone is not evidence of traversal.
        if (matches.length !== 1) return []
        return [{ trackID: matches[0]!.id, startNodeID: from, endNodeID: to,
            startRatio: index / (nodes.length - 1), endRatio: (index + 1) / (nodes.length - 1) }]
    })
}
