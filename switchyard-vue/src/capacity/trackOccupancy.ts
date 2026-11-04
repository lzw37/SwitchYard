export interface TrackOccupancyInterval {
    cellID: string
    startSeconds: number
    endSeconds: number
    color: string
    /** Complete ordered route: restrict cells and retain permitted turnout transitions. */
    linkIds?: readonly string[]
}

export interface TrackOccupancyCell {
    id: string
    linkIDList: string
}

export interface TrackOccupancyTimeline {
    sample(seconds: number): ReadonlyMap<string, readonly string[]>
    sampleHighlights(seconds: number): TrackOccupancyHighlight[]
}

export function parseLinkIds(value: string): string[] {
    const text = String(value || '').trim()
    if (!text) return []
    let values: unknown[] = text.split(/(?:\s*->\s*)|(?:\s*[,，、;；\n\r]\s*)|\s+/)
    try {
        const parsed: unknown = JSON.parse(text)
        if (Array.isArray(parsed)) values = parsed
    } catch {
        // Cell Link lists also use the same plain-text format as route lists.
    }
    return [...new Set(values.map(value => String(value ?? '').trim()).filter(Boolean))]
}

/** Resolve cells once; playback only rebuilds occupied links when a time boundary is crossed. */
export function createTrackOccupancyTimeline(
    intervals: readonly TrackOccupancyInterval[],
    cells: readonly TrackOccupancyCell[],
): TrackOccupancyTimeline {
    const linksByCell = new Map<string, Set<string>>()
    for (const cell of cells) {
        const cellID = String(cell.id || '').trim()
        if (!cellID) continue
        const links = linksByCell.get(cellID) || new Set<string>()
        for (const linkID of parseLinkIds(cell.linkIDList)) links.add(linkID)
        linksByCell.set(cellID, links)
    }

    const resolved: { start: number; end: number; color: string; links: readonly string[]; routeLinkIds?: readonly string[] }[] = []
    const events = new Set<number>()
    for (const interval of intervals) {
        const { startSeconds: start, endSeconds: end } = interval
        const color = String(interval.color || '').trim()
        const cellLinks = linksByCell.get(String(interval.cellID || '').trim())
        const routeLinks = interval.linkIds ? new Set(interval.linkIds) : null
        const links = [...(cellLinks || [])].filter(linkID => !routeLinks || routeLinks.has(linkID))
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !color || !links.length) continue
        resolved.push({ start, end, color, links, routeLinkIds: interval.linkIds })
        events.add(start)
        events.add(end)
    }

    const boundaries = [...events].sort((left, right) => left - right)
    const empty: ReadonlyMap<string, readonly string[]> = new Map()
    let cachedBoundaryIndex = -1
    let cached: ReadonlyMap<string, readonly string[]> = empty
    let cachedHighlights: TrackOccupancyHighlight[] = []

    const sample = (seconds: number) => {
        if (!Number.isFinite(seconds)) return empty
        // Upper bound implements inclusive starts and exclusive ends, including
        // simultaneous release/occupation events and arbitrary backward seeks.
        let low = 0
        let high = boundaries.length
        while (low < high) {
            const middle = (low + high) >>> 1
            if (boundaries[middle]! <= seconds) low = middle + 1
            else high = middle
        }
        if (low === cachedBoundaryIndex) return cached
        cachedBoundaryIndex = low

        const colorsByLink = new Map<string, Set<string>>()
        const routeGroups = new Map<string, { colors: Map<string, string[]>; routeLinkIds?: readonly string[] }>()
        for (const interval of resolved) {
            if (seconds < interval.start || seconds >= interval.end) continue
            const routeKey = JSON.stringify([interval.color, interval.routeLinkIds || null])
            let group = routeGroups.get(routeKey)
            if (!group) {
                group = { colors: new Map(), routeLinkIds: interval.routeLinkIds }
                routeGroups.set(routeKey, group)
            }
            for (const linkID of interval.links) {
                const colors = colorsByLink.get(linkID) || new Set<string>()
                colors.add(interval.color)
                colorsByLink.set(linkID, colors)
                group.colors.set(linkID, [interval.color])
            }
        }
        const nextHighlights = [...routeGroups.values()].flatMap(group =>
            createTrackOccupancyHighlights(group.colors, cachedHighlights, group.routeLinkIds))
            .sort((left, right) => left.key.localeCompare(right.key))
        if (nextHighlights.length !== cachedHighlights.length || nextHighlights.some((value, index) => value !== cachedHighlights[index])) {
            cachedHighlights = nextHighlights
        }
        cached = colorsByLink.size > 0
            ? new Map([...colorsByLink.entries()]
                .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
                .map(([linkID, colors]) => [linkID, Object.freeze([...colors].sort())]))
            : empty
        return cached
    }
    return {
        sample,
        sampleHighlights(seconds) {
            if (!Number.isFinite(seconds)) return []
            sample(seconds)
            return cachedHighlights
        },
    }
}

export interface TrackOccupancyHighlight {
    key: string
    color: string
    linkIds: string[]
    routeLinkIds?: readonly string[]
    nodeIds: string[]
    arrowNodeIds: string[]
    arrowVisible: false
    occupancy: true
}

/** Stable props keep the station SVG unchanged between occupancy boundaries. */
export function createTrackOccupancyHighlights(
    colorsByLink: ReadonlyMap<string, readonly string[]>,
    previous: TrackOccupancyHighlight[] = [],
    routeLinkIds?: readonly string[],
): TrackOccupancyHighlight[] {
    const linksByColor = new Map<string, Set<string>>()
    for (const [linkId, colors] of colorsByLink) {
        for (const color of colors) {
            const links = linksByColor.get(color) || new Set<string>()
            links.add(linkId)
            linksByColor.set(color, links)
        }
    }
    const previousByKey = new Map(previous.map(highlight => [highlight.key, highlight]))
    const highlights = [...linksByColor].sort(([left], [right]) => left.localeCompare(right)).map(([color, links]) => {
        const linkIds = [...links].sort()
        const key = JSON.stringify([color, linkIds, routeLinkIds || null])
        return previousByKey.get(key) || {
            key, color, linkIds, routeLinkIds, nodeIds: [], arrowNodeIds: [], arrowVisible: false as const, occupancy: true as const,
        }
    })
    return previous.length === highlights.length && highlights.every((highlight, index) => highlight === previous[index])
        ? previous : highlights
}

export function hasTrackOccupancyTransition(routeLinkIds: readonly string[] | undefined, pair: readonly [string, string]) {
    // Generic circuit overlays without a route retain their existing behaviour.
    if (!routeLinkIds) return true
    return routeLinkIds.some((link, index) => index > 0 && (
        (routeLinkIds[index - 1] === pair[0] && link === pair[1]) ||
        (routeLinkIds[index - 1] === pair[1] && link === pair[0])
    ))
}
