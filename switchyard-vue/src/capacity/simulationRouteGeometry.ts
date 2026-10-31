import type { Point, PolylinePath, RouteGeometry, StationRouteOption } from './simulationTypes'

interface LayoutNode { id: string; x: number; y: number }
interface LayoutTrack {
    id: string
    fromNodeID: string
    toNodeID: string
    x1: number
    y1: number
    x2: number
    y2: number
}
type Route = Pick<StationRouteOption, 'nodeList' | 'linkList' | 'startNodeID' | 'endNodeID'>
interface Edge { id: string; from: Point; to: Point }
const epsilon = 0.001

function parseIds(value: string): string[] {
    const text = String(value || '').trim()
    if (!text) return []
    let values: unknown[] = text.split(/(?:\s*->\s*)|(?:\s*[,，、\n\r]\s*)|\s+/)
    try {
        const parsed: unknown = JSON.parse(text)
        if (Array.isArray(parsed)) values = parsed
    } catch { /* Route references also support plain text. */ }
    return [...new Set(values.map(value => String(value ?? '').trim()).filter(Boolean))]
}

const distance = (first: Point, second: Point) => Math.hypot(second.x - first.x, second.y - first.y)
const samePoint = (first: Point, second: Point) => first.nodeId && second.nodeId
    ? first.nodeId === second.nodeId : distance(first, second) < epsilon

function polyline(points: readonly Point[]): PolylinePath {
    const normalized: Point[] = []
    for (const point of points) {
        const previous = normalized[normalized.length - 1]
        if (!previous || distance(previous, point) >= epsilon) normalized.push({ ...point })
    }
    const segments: PolylinePath['segments'] = []
    let totalLength = 0
    for (let index = 1; index < normalized.length; index++) {
        const from = normalized[index - 1]!
        const to = normalized[index]!
        const length = distance(from, to)
        segments.push({ from, to, length, startDistance: totalLength,
            angle: ((Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI) % 360 + 360) % 360 })
        totalLength += length
    }
    return { points: normalized, segments, totalLength }
}

/** Reorder selected links by connectivity, never bridge disconnected links with a straight line. */
function walkLinks(edges: readonly Edge[], start: Point, end: Point | undefined, nodeIds: readonly string[]) {
    const unused = new Set(edges)
    const points: Point[] = [start]
    const linkIds: string[] = []
    let current = start
    while (unused.size) {
        const connected = [...unused].flatMap(edge => samePoint(edge.from, current)
            ? [{ edge, next: edge.to }] : samePoint(edge.to, current) ? [{ edge, next: edge.from }] : [])
        const nodeIndex = current.nodeId ? nodeIds.indexOf(current.nodeId) : -1
        const nextNodeID = nodeIndex >= 0 ? nodeIds[nodeIndex + 1] : undefined
        const next = connected.length === 1 ? connected[0]
            : connected.find(candidate => candidate.next.nodeId === nextNodeID)
        if (!next) return null
        unused.delete(next.edge)
        current = next.next
        points.push(current)
        linkIds.push(next.edge.id)
    }
    return !end || samePoint(current, end) ? { points, linkIds } : null
}

/** The declared route endpoints own the direction, independently of stored list order. */
export function buildSimulationRouteGeometry(
    route: Route,
    nodes: ReadonlyMap<string, LayoutNode>,
    tracks: ReadonlyMap<string, LayoutTrack>,
): RouteGeometry {
    const sourceLinkIds = parseIds(route.linkList)
    const sourceNodeIds = parseIds(route.nodeList)
    const pointForNode = (id: string): Point | undefined => {
        const node = nodes.get(id)
        return node && Number.isFinite(node.x) && Number.isFinite(node.y) ? { x: node.x, y: node.y, nodeId: id } : undefined
    }
    const endpoints = (track: LayoutTrack): Edge | undefined => {
        const from = pointForNode(track.fromNodeID) || { x: track.x1, y: track.y1, nodeId: track.fromNodeID || undefined }
        const to = pointForNode(track.toNodeID) || { x: track.x2, y: track.y2, nodeId: track.toNodeID || undefined }
        return [from.x, from.y, to.x, to.y].every(Number.isFinite) ? { id: track.id, from, to } : undefined
    }
    const edges = sourceLinkIds.flatMap(id => {
        const track = tracks.get(id)
        const edge = track ? endpoints(track) : undefined
        return edge ? [edge] : []
    })
    const resolveEndpoint = (id: string) => pointForNode(id)
        || edges.flatMap(edge => [edge.from, edge.to]).find(point => Boolean(id) && point.nodeId === id)
    const start = resolveEndpoint(String(route.startNodeID || '').trim())
    const end = resolveEndpoint(String(route.endNodeID || '').trim())
    let points = sourceNodeIds.map(pointForNode).filter((point): point is Point => Boolean(point))
    let reversed = false
    if (points.length >= 2) {
        const first = points[0]!
        const last = points[points.length - 1]!
        const forward = (start ? distance(first, start) : 0) + (end ? distance(last, end) : 0)
        const backward = (start ? distance(last, start) : 0) + (end ? distance(first, end) : 0)
        if (backward < forward) {
            points.reverse()
            reversed = true
        }
        // An endpoint can also be inside a longer stored node list.
        const startIndex = start ? points.findIndex(point => samePoint(point, start)) : -1
        const endIndex = end ? points.findIndex(point => samePoint(point, end)) : -1
        if (startIndex >= 0 && endIndex >= 0) {
            points = startIndex <= endIndex ? points.slice(startIndex, endIndex + 1)
                : points.slice(endIndex, startIndex + 1).reverse()
        } else {
            if (startIndex >= 0) points = points.slice(startIndex)
            if (endIndex >= 0) points = points.slice(0, points.findIndex(point => samePoint(point, end!)) + 1)
        }
    }
    const orderedNodeIds = points.flatMap(point => point.nodeId ? [point.nodeId] : [])

    // A connected chain supplies intermediate bends even for endpoint-only node lists.
    if (edges.length > 0 && edges.length === sourceLinkIds.length) {
        const terminals = edges.flatMap(edge => [edge.from, edge.to])
            .filter(point => edges.filter(edge => samePoint(edge.from, point) || samePoint(edge.to, point)).length === 1)
        const walkStart = start || points[0] || terminals.find(point => !end || !samePoint(point, end)) || edges[0]!.from
        const walked = walkLinks(edges, walkStart, end, orderedNodeIds)
        if (walked) {
            return { path: polyline(walked.points),
                nodeIds: walked.points.flatMap(point => point.nodeId ? [point.nodeId] : []), linkIds: walked.linkIds }
        }
    }

    if (start && (!points[0] || !samePoint(points[0], start))) points.unshift(start)
    if (end && (!points[points.length - 1] || !samePoint(points[points.length - 1]!, end))) points.push(end)
    const nodeIds = points.flatMap(point => point.nodeId ? [point.nodeId] : [])
    const available = sourceLinkIds.length ? edges : [...tracks.values()].flatMap(track => {
        const edge = endpoints(track)
        return edge ? [edge] : []
    })
    const orderedLinks: string[] = []
    for (let index = 1; index < points.length; index++) {
        const from = points[index - 1]!
        const to = points[index]!
        const matching = available.filter(edge => (samePoint(edge.from, from) && samePoint(edge.to, to))
            || (samePoint(edge.to, from) && samePoint(edge.from, to)))
        if (matching.length === 1) orderedLinks.push(matching[0]!.id)
    }
    const linkIds = orderedLinks.length === points.length - 1 && points.length > 1
        ? orderedLinks : reversed ? [...sourceLinkIds].reverse() : sourceLinkIds
    return { path: polyline(points), nodeIds, linkIds }
}
