import type { ProcessActivity, ProcessCatalog, ProcessPrecedence, ProcessTemplate } from './operationProcess'

/** Defaults apply when connecting events, not when editing an existing interval choice. */
export function inferPrecedenceIsExact(template: ProcessTemplate, link: Pick<ProcessPrecedence, 'leadingEvent' | 'followingEvent'>): boolean {
    return template.activities.some(activity => activity.type === 'Dwelling' &&
        [activity.startEvent, activity.endEvent].some(id => id === link.leadingEvent || id === link.followingEvent))
}

/** Copy a one-sided anchor choice once; never merge two anchored events. */
export function propagatePrecedenceAnchors(template: ProcessTemplate, link: Pick<ProcessPrecedence, 'leadingEvent' | 'followingEvent'>): boolean {
    const leading = template.events.find(event => event.id === link.leadingEvent)
    const following = template.events.find(event => event.id === link.followingEvent)
    if (!leading || !following || leading === following) return false
    const hasAnchors = (event: typeof leading) => !!event.selectedAnchor || event.anchorList.length > 0
    if (hasAnchors(leading) === hasAnchors(following)) return false
    const [source, target] = hasAnchors(leading) ? [leading, following] : [following, leading]
    target.anchorList = [...new Set([...source.anchorList, ...(source.selectedAnchor ? [source.selectedAnchor] : [])])]
    target.selectedAnchor = source.selectedAnchor
    // The copied choice is editable, unlike dwelling-owned derived references.
    target.automaticAnchorIDs = []
    return true
}

/** Local route feasibility at the two events; it does not solve the whole process. */
export function isActivityRouteFeasible(template: ProcessTemplate, catalog: ProcessCatalog, activity: ProcessActivity, routeID: string): boolean {
    const routes = new Map(catalog.routes.map(route => [route.id, route]))
    const route = routes.get(routeID)
    if (!route || route.type.toLowerCase() !== activity.type.toLowerCase()) return false
    // Dwelling choices define the anchor's routes; the existing anchor must not constrain new choices.
    if (activity.type === 'Dwelling') {
        return [activity.startEvent, activity.endEvent].every(eventID => {
            const event = template.events.find(item => item.id === eventID)
            return !!event && (!event.nodeID || [route.startNodeID, route.endNodeID].includes(event.nodeID))
        })
    }
    const anchors = new Map(template.anchors.map(anchor => [anchor.id, anchor]))
    const binding = template.routeAnchors.find(item => item.routeID === routeID)
    type Choice = { anchorID: string | null; dwellingID: string | null }
    function choices(eventID: string, start: boolean): Choice[] {
        const event = template.events.find(item => item.id === eventID)
        if (!event) return []
        const allowed = event.selectedAnchor ? [event.selectedAnchor] : event.anchorList
        const endpoints = [[start ? route!.startNodeID : route!.endNodeID, start ? binding?.startAnchor : binding?.endAnchor]] as const
        return endpoints.flatMap(([node, bound]): Choice[] => {
            if (event.nodeID && event.nodeID !== node) return []
            // nodeList is derived from current RouteList; using it here would hide new candidates.
            if (!allowed.length && !bound) return [{ anchorID: null, dwellingID: null }]
            if (!node || (bound && allowed.length && !allowed.includes(bound))) return []
            return (bound ? [bound] : allowed).flatMap(anchorID => (anchors.get(anchorID)?.routeIDs || [])
                .filter(id => {
                    const dwelling = routes.get(id)
                    return dwelling?.type === 'Dwelling' && (dwelling.startNodeID === node || dwelling.endNodeID === node)
                }).map(dwellingID => ({ anchorID, dwellingID })))
        })
    }
    const starts = choices(activity.startEvent, true), ends = choices(activity.endEvent, false)
    return starts.some(start => ends.some(end => !start.anchorID || !end.anchorID || start.anchorID !== end.anchorID || start.dwellingID === end.dwellingID))
}
