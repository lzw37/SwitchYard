import { getCircularArcBounds } from './arcBounds.js'
import { rotatedPlatformCorners } from './layoutRotation'
import { remapStationLayoutIds, STATION_LAYOUT_JSON_FORMAT, STATION_LAYOUT_JSON_VERSION, validateStationLayoutJson } from './layoutJson'
import type { StationLayoutDocument } from './gateway'

export const clipboardCollectionNames = [
    'tracks', 'curves', 'nodes', 'signals', 'insulationJoints', 'bufferStops', 'platforms', 'switches', 'annotations',
] as const
type Collection = typeof clipboardCollectionNames[number]
type Entity = Record<string, any>
type Elements = Record<Collection, Entity[]>
type Point = { x: number; y: number }
type Selection = Partial<Record<Collection, Iterable<string | number>>>
export type LayoutClipboard = { anchor: Point; elements: Elements }

const equipmentCollections = ['signals', 'insulationJoints', 'bufferStops', 'switches'] as const
const boundNode = ['bindingNodeID', 'nodeID']
const vertex = ['nodeID', 'vertexNodeID', 'bindingNodeID']
const tangents = [['tangentLinkID1', 'linkID1', 'bindingLink1ID'], ['tangentLinkID2', 'linkID2', 'bindingLink2ID']] as const
const branchTrack = ['lineID', 'linkID', 'bindingLinkID']

function byCollection<T>(create: (name: Collection) => T): Record<Collection, T> {
    return Object.fromEntries(clipboardCollectionNames.map(name => [name, create(name)])) as Record<Collection, T>
}

function matches(key: string, fields: readonly string[]) {
    return fields.some(field => field.toLowerCase() === key.toLowerCase())
}

// Older imports use PascalCase fields and alternative names for some bindings.
function reference(item: Entity, fields: readonly string[]): string {
    for (const field of fields) {
        if (item[field] != null && String(item[field]) !== '') return String(item[field])
        const key = Object.keys(item).find(key =>
            key.toLowerCase() === field.toLowerCase() && item[key] != null && String(item[key]) !== '')
        if (key) return String(item[key])
    }
    return ''
}

function setReference(item: Entity, fields: readonly string[], id: string) {
    for (const key of Object.keys(item)) if (matches(key, fields)) item[key] = id
    item[fields[0]!] = id
}

const itemId = (item: Entity) => String(item.id ?? item.ID ?? '')
const number = (value: unknown, fallback = 0) => value != null && Number.isFinite(Number(value)) ? Number(value) : fallback
const positionKey = (x: number, y: number) => `${x},${y}`

function drawableAnchor(elements: Elements): Point {
    let x = Infinity, y = Infinity
    const include = (px: number, py: number) => { x = Math.min(x, px); y = Math.min(y, py) }
    for (const line of elements.tracks) {
        include(line.x1, line.y1)
        include(line.x2, line.y2)
    }
    for (const node of elements.nodes) include(node.x, node.y)
    for (const platform of elements.platforms) {
        for (const point of rotatedPlatformCorners(platform)) include(point.x, point.y)
    }
    for (const curve of elements.curves) {
        const bounds = getCircularArcBounds(curve)
        include(bounds.minX, bounds.minY)
    }
    for (const collection of [...equipmentCollections, 'annotations'] as const) {
        for (const item of elements[collection]) include(item.position.x, item.position.y)
    }
    return { x, y }
}

/** Build a detached fragment, including only the topology needed by the selection. */
export function copyLayoutSelection(layout: StationLayoutDocument, selection: Selection): LayoutClipboard | null {
    const all = byCollection(name => layout[name] ?? [])
    const chosen = byCollection(name => new Set(Array.from(selection[name] ?? [], String)))
    const explicitNodes = new Set(all.nodes.map(itemId).filter(id => chosen.nodes.has(id)))
    const sourceNodes = new Map(all.nodes.map(node => [itemId(node), node]))
    const nodeAtPosition = new Map<string, string | null>()
    for (const node of all.nodes) {
        const key = positionKey(number(node.x), number(node.y))
        nodeAtPosition.set(key, nodeAtPosition.has(key) ? null : itemId(node))
    }
    function endpointId(line: Entity, end: 1 | 2) {
        const field = end === 1 ? 'fromNodeID' : 'toNodeID'
        const id = reference(line, [field])
        if (id && sourceNodes.has(id)) return id
        // Explicitly detached ends may lie on top of other nodes in imported drawings.
        // Only coordinate-only legacy tracks need a spatial lookup.
        if (Object.keys(line).some(key => matches(key, [field]))) return ''
        const key = positionKey(number(line['x' + end]), number(line['y' + end]))
        return nodeAtPosition.get(key) ?? ''
    }
    for (const line of all.tracks) {
        if (explicitNodes.has(endpointId(line, 1)) && explicitNodes.has(endpointId(line, 2))) chosen.tracks.add(itemId(line))
    }
    for (const curve of all.curves) {
        if (chosen.curves.has(itemId(curve))) {
            for (const fields of tangents) chosen.tracks.add(reference(curve, fields))
        }
    }
    for (const curve of all.curves) {
        if (tangents.every(fields => {
            const id = reference(curve, fields)
            return id && chosen.tracks.has(id)
        })) chosen.curves.add(itemId(curve))
        if (chosen.curves.has(itemId(curve))) chosen.nodes.add(reference(curve, vertex))
    }
    for (const line of all.tracks) {
        if (!chosen.tracks.has(itemId(line))) continue
        chosen.nodes.add(endpointId(line, 1))
        chosen.nodes.add(endpointId(line, 2))
    }
    for (const name of equipmentCollections) {
        for (const item of all[name]) {
            const nodeId = reference(item, boundNode)
            if (explicitNodes.has(nodeId)) chosen[name].add(itemId(item))
            if (chosen[name].has(itemId(item))) chosen.nodes.add(nodeId)
        }
    }

    const elements: Elements = byCollection(name => all[name].filter(item => itemId(item) && chosen[name].has(itemId(item))).map(item => {
        const clone: Entity = JSON.parse(JSON.stringify(item))
        clone.id = itemId(item)
        for (const key of Object.keys(clone)) {
            if (matches(key, ['isNew', 'instanceID', 'stationSchemeID'])) delete clone[key]
        }
        return clone
    }))
    if (!clipboardCollectionNames.some(name => elements[name].length)) return null
    const nodes = new Map(elements.nodes.map(node => [itemId(node), node]))
    const tracks = new Set(elements.tracks.map(itemId))
    for (const node of elements.nodes) {
        node.x = number(node.x)
        node.y = number(node.y)
        node.adjacentLineIDList = []
    }
    // Give free endpoints a local node before pasting. The backend would otherwise
    // bind them to any destination node occupying the same position on save.
    const freeEndpoints = new Map<string, Entity>()
    let sequence = 0
    for (const line of elements.tracks) {
        for (const end of [1, 2] as const) {
            const field = end === 1 ? 'fromNodeID' : 'toNodeID'
            const nodeId = endpointId(line, end)
            const x = number(line['x' + end], number(nodes.get(nodeId)?.x))
            const y = number(line['y' + end], number(nodes.get(nodeId)?.y))
            line['x' + end] = x
            line['y' + end] = y
            let node = nodes.get(nodeId)
            if (!node) {
                const originalId = reference(line, [field])
                const key = originalId && JSON.stringify([originalId, x, y])
                // Coincidence alone does not connect two dangling ends.
                node = key ? freeEndpoints.get(key) : undefined
                if (!node) {
                    let id: string
                    do { id = '__clipboard_endpoint_' + (++sequence) } while (nodes.has(id) || sourceNodes.has(id))
                    node = { id, x, y, adjacentLineIDList: [] }
                    nodes.set(id, node)
                    elements.nodes.push(node)
                    if (key) freeEndpoints.set(key, node)
                }
            }
            setReference(line, [field], node.id)
            if (node.adjacentLineIDList.at(-1) !== line.id) node.adjacentLineIDList.push(line.id)
        }
    }
    for (const node of elements.nodes) {
        for (const key of Object.keys(node)) {
            if (key.toLowerCase() === 'adjacentlineidlist') node[key] = node.adjacentLineIDList
        }
    }
    function restrictReference(item: Entity, fields: readonly string[], included: { has(id: string): boolean }) {
        const id = reference(item, fields)
        if (id) setReference(item, fields, included.has(id) ? id : '')
    }
    for (const curve of elements.curves) {
        restrictReference(curve, vertex, nodes)
        for (const fields of tangents) restrictReference(curve, fields, tracks)
        curve.radius = number(curve.radius, 100)
        for (const field of ['start', 'end', 'center']) {
            curve[field] = { ...curve[field], x: number(curve[field]?.x ?? curve[field + 'X']), y: number(curve[field]?.y ?? curve[field + 'Y']) }
        }
    }
    for (const name of [...equipmentCollections, 'annotations'] as const) {
        for (const item of elements[name]) {
            if (name !== 'annotations') restrictReference(item, boundNode, nodes)
            const node = name === 'annotations' ? undefined : nodes.get(reference(item, boundNode))
            item.position = { ...item.position, x: number(item.position?.x, node?.x), y: number(item.position?.y, node?.y) }
            if (name === 'switches') {
                if ('BranchVectorList' in item) {
                    item.branchVectorList ??= item.BranchVectorList
                    delete item.BranchVectorList
                }
                for (const branch of item.branchVectorList ?? []) {
                    restrictReference(branch, branchTrack, tracks)
                    branch.x = number(branch.x)
                    branch.y = number(branch.y)
                }
            }
        }
    }
    for (const item of elements.platforms) {
        item.x = number(item.x ?? item.position?.x)
        item.y = number(item.y ?? item.position?.y)
        item.width = number(item.width)
        item.height = number(item.height)
    }
    return { elements, anchor: drawableAnchor(elements) }
}

export function isLayoutClipboard(value: unknown): value is LayoutClipboard {
    if (!value || typeof value !== 'object') return false
    const { elements, anchor } = value as LayoutClipboard
    if (!Number.isFinite(anchor?.x) || !Number.isFinite(anchor?.y) || !elements ||
        !clipboardCollectionNames.every(name => Array.isArray(elements[name])) ||
        !clipboardCollectionNames.some(name => elements[name].length)) return false
    try {
        validateStationLayoutJson({ ...elements, cells: [], format: STATION_LAYOUT_JSON_FORMAT, formatVersion: STATION_LAYOUT_JSON_VERSION })
        return Object.keys(elements).every(key => clipboardCollectionNames.includes(key as Collection))
    } catch {
        return false
    }
}

/** Allocate distinct destination IDs before rewriting references, and translate only drawing coordinates. */
export function instantiateLayoutClipboard(clipboard: LayoutClipboard, target: Point, allocateId: () => string): Elements {
    const { elements, anchor } = clipboard
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) throw new TypeError('Invalid paste position')
    const allocated = new Set(clipboardCollectionNames.flatMap(name => elements[name].map(itemId)))
    const mappings = byCollection(name => Object.fromEntries(elements[name].map(item => {
        let id = allocateId()
        let attempts = 0
        while (allocated.has(id) || !id) {
            if (++attempts > allocated.size + 1) throw new Error('Could not allocate a fresh element ID')
            id = allocateId()
        }
        allocated.add(id)
        return [item.id, id]
    })))
    const pasted = remapStationLayoutIds(elements, mappings)
    const dx = target.x - anchor.x, dy = target.y - anchor.y
    function translate(point: Entity, x = 'x', y = 'y') {
        point[x] += dx
        point[y] += dy
    }
    for (const line of pasted.tracks) {
        translate(line, 'x1', 'y1')
        translate(line, 'x2', 'y2')
    }
    for (const node of pasted.nodes) translate(node)
    for (const curve of pasted.curves) {
        for (const field of ['start', 'end', 'center']) {
            translate(curve[field])
            if (field + 'X' in curve) curve[field + 'X'] = number(curve[field + 'X']) + dx
            if (field + 'Y' in curve) curve[field + 'Y'] = number(curve[field + 'Y']) + dy
        }
    }
    for (const item of pasted.platforms) {
        translate(item)
        if (item.position?.x != null && item.position?.y != null) translate(item.position)
    }
    for (const name of [...equipmentCollections, 'annotations'] as const) {
        for (const item of pasted[name]) translate(item.position)
    }
    for (const name of clipboardCollectionNames) {
        for (const item of pasted[name]) if ('ID' in item) item.ID = item.id
    }
    return pasted
}
