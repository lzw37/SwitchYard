type Section = 0 | 1 | 2 // Left side, named tracks, right side.
export const occupationTableSections = ['left', 'tracks', 'right'] as const
type Point = { x: number; y: number }
type Position = { x: number | null; y: number | null }
type LayoutNode = Position & { id: string }
type LayoutLink = {
    id: string; name: string; fromNodeID: string; toNodeID: string
    x1: number | null; y1: number | null; x2: number | null; y2: number | null
}
type LayoutCell = { id: string; linkIDs?: string[] }
type Rank = Point & { section: Section }

function point(x: number | null, y: number | null): Point | undefined {
    if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) return { x, y }
}

/** All three plan views use the schematic's coordinates (Y increases down the screen). */
export function buildStationChartOrder(nodes: LayoutNode[], links: LayoutLink[], cells: LayoutCell[]) {
    const positions = new Map<string, Point>()
    const ranks = new Map<string, Rank>()
    let minX = Infinity, maxX = -Infinity
    function include(p: Point) {
        minX = Math.min(minX, p.x)
        maxX = Math.max(maxX, p.x)
    }
    for (const node of nodes) {
        const p = point(node.x, node.y)
        if (p) {
            positions.set(node.id, p)
            include(p)
        }
    }

    const segments = new Map<string, { middle: Point; length: number }>()
    const namedLinks = new Set<string>()
    for (const link of links) {
        if (link.name.trim()) namedLinks.add(link.id)
        const start = positions.get(link.fromNodeID) ?? point(link.x1, link.y1)
        const end = positions.get(link.toNodeID) ?? point(link.x2, link.y2)
        if (!start || !end) continue
        include(start)
        include(end)
        const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
        segments.set(link.id, { middle, length: Math.hypot(end.x - start.x, end.y - start.y) })
    }
    const centerX = (minX + maxX) / 2
    const side = (x: number): Section => x < centerX ? 0 : 2
    // Keep unlocated resources after positioned rows. Unclassified Cells stay in the last table.
    const unlocated = { x: Infinity, y: Infinity }
    const fallback: Rank = { section: 2, ...unlocated }
    for (const [id, p] of positions) ranks.set('node:' + id, { section: side(p.x), ...p })
    for (const id of namedLinks) ranks.set('track:' + id, { section: 1, ...(segments.get(id)?.middle ?? unlocated) })

    for (const cell of cells) {
        const ids = [...new Set(cell.linkIDs)]
        const tracks = ids.filter(id => namedLinks.has(id))
        // A track circuit can include throat links as well. Its named track determines its row.
        const members = tracks.length ? tracks : ids
        let x = 0, y = 0, weight = 0
        for (const id of members) {
            const segment = segments.get(id)
            if (!segment) continue
            const length = segment.length || 1
            x += segment.middle.x * length
            y += segment.middle.y * length
            weight += length
        }
        const p = weight ? { x: x / weight, y: y / weight } : unlocated
        ranks.set('cell:' + cell.id, { section: tracks.length ? 1 : side(p.x), ...p })
    }

    return {
        compare(a: string, b: string) {
            const left = ranks.get(a) ?? fallback, right = ranks.get(b) ?? fallback
            return left.section - right.section || left.y - right.y || left.x - right.x || (a < b ? -1 : a > b ? 1 : 0)
        },
        groupCells(orderedCells: { id: string }[]) {
            const sections = occupationTableSections.map((): string[] => [])
            for (const cell of orderedCells) {
                const section = ranks.get('cell:' + cell.id)?.section ?? 2
                sections[section]!.push(cell.id)
            }
            return sections
        },
    }
}
