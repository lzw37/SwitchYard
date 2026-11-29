import type { ProcessAgentIntent } from './processAgent'
import { syncDwellingAnchors } from './operationProcess'
import type { ProcessActivity, ProcessAnchor, ProcessCatalog, ProcessEvent, ProcessPrecedence, ProcessScope, ProcessTemplate } from './operationProcess'

export interface ProcessIntentActivity extends Pick<ProcessActivity, 'id' | 'startEvent' | 'endEvent' | 'x' | 'y'> {
    name?: string | null
    type?: string | null
    minDuration?: number | null
    maxDuration?: number | null
    routeList?: string[] | null
}

interface IntentPrecedence extends Omit<ProcessPrecedence, 'interval' | 'isExact'> {
    interval?: number | null
    isExact?: boolean | null
}

/** A diagram of the supplied intent, kept separate from an editable or savable template. */
export interface ProcessIntentDiagram extends ProcessScope {
    kind: 'agent-preview'
    id: string
    activities: ProcessIntentActivity[]
    events: ProcessEvent[]
    precedences: IntentPrecedence[]
    anchors: ProcessAnchor[]
}

export type ProcessDiagramModel = ProcessTemplate | ProcessIntentDiagram

/** Follow the editor compiler's event columns and stack independent activities within each column. */
function arrangeDiagram(diagram: ProcessIntentDiagram, catalog?: ProcessCatalog) {
    const nodes = new Map(diagram.events.map(event => [event.id, {
        incoming: 0, column: 0, successors: [] as { id: string; width: number }[],
    }]))
    function connect(from: string, to: string, width: number) {
        nodes.get(from)!.successors.push({ id: to, width })
        nodes.get(to)!.incoming++
    }
    for (const item of diagram.activities) connect(item.startEvent, item.endEvent, 1)
    for (const link of diagram.precedences) connect(link.leadingEvent, link.followingEvent, 0)
    const ready = [...nodes.values()].filter(node => node.incoming === 0)
    for (const node of ready) {
        for (const edge of node.successors) {
            const target = nodes.get(edge.id)!
            target.column = Math.max(target.column, node.column + edge.width)
            if (--target.incoming === 0) ready.push(target)
        }
    }
    const names = new Map(catalog?.routes.map(route => [route.id, route.name]))
    const nextY = new Map<number, number>()
    for (const item of diagram.activities) {
        const column = nodes.get(item.startEvent)!.column
        item.x = 70 + column * 310
        item.y = nextY.get(column) ?? 70
        const characters = 7 + (item.routeList ?? []).reduce((sum, id) => sum + (names.get(id) || id || '').length + 1, 0)
        nextY.set(column, item.y + 170 + Math.ceil(characters / 13) * 18)
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textField(value: unknown) { return typeof value === 'string' || value === null ? value : undefined }
function numberField(value: unknown) { return (typeof value === 'number' && Number.isFinite(value)) || value === null ? value : undefined }

function projectEventAnchors(diagram: ProcessIntentDiagram, endpoints: Map<string, string | null>, bindings: unknown[]) {
    syncDwellingAnchors({ ...diagram, routeAnchors: [] })
    const events = new Map(diagram.events.map(event => [event.id, event]))
    const dwellingStarts = new Map<string, string>()
    const dwellingEnds = new Set<string>()
    for (const activity of diagram.activities) {
        if (activity.type !== 'Dwelling') continue
        const anchor = events.get(activity.startEvent)?.anchorList[0]
        if (anchor) dwellingStarts.set(activity.startEvent, anchor)
        dwellingEnds.add(activity.endEvent)
    }
    const explicit = new Map<string, Set<string>>()
    for (const binding of bindings) {
        if (!isRecord(binding) || typeof binding.event !== 'string' || typeof binding.dwellingKey !== 'string') continue
        const eventID = endpoints.get(binding.event)
        const dwellingStart = endpoints.get(binding.dwellingKey + '.start')
        const anchorID = dwellingStart && dwellingStarts.get(dwellingStart)
        if (!eventID || !anchorID || dwellingStarts.has(eventID) || dwellingEnds.has(eventID)) continue
        const anchors = explicit.get(eventID) ?? new Set<string>()
        anchors.add(anchorID)
        explicit.set(eventID, anchors)
    }
    for (const [eventID, anchors] of explicit) {
        const event = events.get(eventID)
        if (event && anchors.size === 1) {
            event.anchorList = [...anchors]
            event.automaticAnchorIDs = []
        }
    }
}

export function projectAgentDiagram(intent: { activities?: unknown; precedences?: unknown; eventAnchorBindings?: unknown } | null | undefined, scope: ProcessScope, catalog?: ProcessCatalog): ProcessIntentDiagram | null {
    if (!Array.isArray(intent?.activities)) return null
    const diagram: ProcessIntentDiagram = {
        kind: 'agent-preview', id: 'agent-preview', instanceID: scope.instanceID, stationSchemeID: scope.stationSchemeID,
        activities: [], events: [], precedences: [], anchors: [],
    }
    const endpoints = new Map<string, string | null>()
    intent.activities.forEach((item: unknown, index) => {
        if (!isRecord(item)) return
        const id = `activity-${index + 1}`
        const startEvent = id + '-start', endEvent = id + '-end'
        const key = textField(item.key), name = textField(item.name)
        const routeList = Array.isArray(item.routeIDs) ? item.routeIDs.filter((id): id is string => typeof id === 'string') :
            item.routeIDs === null ? null : undefined
        diagram.activities.push({
            id, name, type: textField(item.type), minDuration: numberField(item.minDuration), maxDuration: numberField(item.maxDuration),
            startEvent, endEvent, routeList, x: 0, y: 0,
        })
        for (const [suffix, eventID, time, label] of [
            ['start', startEvent, item.startTime, '开始'], ['end', endEvent, item.endTime, '结束'],
        ] as const) {
            diagram.events.push({ id: eventID, name: (name || key || '') + label, time: numberField(time) ?? null, nodeID: null, anchorList: [], selectedAnchor: null })
            if (key) {
                const reference = key + '.' + suffix
                // A duplicate key cannot identify a particular endpoint for a drawn edge.
                endpoints.set(reference, endpoints.has(reference) ? null : eventID)
            }
        }
    })
    if (!diagram.activities.length) return null
    if (Array.isArray(intent.precedences)) intent.precedences.forEach((item: unknown, index) => {
        if (!isRecord(item) || typeof item.leadingEvent !== 'string' || typeof item.followingEvent !== 'string') return
        const leadingEvent = endpoints.get(item.leadingEvent), followingEvent = endpoints.get(item.followingEvent)
        if (leadingEvent && followingEvent) diagram.precedences.push({
            id: `precedence-${index + 1}`, leadingEvent, followingEvent, interval: numberField(item.interval),
            isExact: typeof item.isExact === 'boolean' || item.isExact === null ? item.isExact : undefined,
        })
    })
    if (Array.isArray(intent.eventAnchorBindings) && intent.eventAnchorBindings.length)
        projectEventAnchors(diagram, endpoints, intent.eventAnchorBindings)
    arrangeDiagram(diagram, catalog)
    return diagram
}

export function projectGeneratedDiagram(draft: { intent?: ProcessAgentIntent | null; rawOutput?: string | null } | null | undefined,
    scope: ProcessScope, catalog?: ProcessCatalog): ProcessIntentDiagram | null {
    if (draft?.intent != null) return projectAgentDiagram(draft.intent, scope, catalog)
    if (typeof draft?.rawOutput !== 'string' || !draft.rawOutput.trim()) return null
    let value: unknown
    try { value = JSON.parse(draft.rawOutput) } catch { return null }
    if (isRecord(value) && 'processes' in value) {
        if (!Array.isArray(value.processes)) return null
        value = value.processes
    }
    if (Array.isArray(value)) {
        if (value.length !== 1) return null
        value = value[0]
    }
    if (isRecord(value) && 'intent' in value) value = value.intent
    return isRecord(value) ? projectAgentDiagram(value, scope, catalog) : null
}
