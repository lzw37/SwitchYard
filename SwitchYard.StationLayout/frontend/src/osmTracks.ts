type Point = { x: number; y: number };
type Track = { from: number; to: number; name: string };

export interface OsmTrackGraph {
    nodes: Point[];
    tracks: Track[];
}

type Tags = Record<string, unknown>;
type LineSource = { coordinates: unknown; kind: 'rail' | 'other' | 'unclassified'; name: string };

const railTypes = new Set([
    'rail', 'light_rail', 'narrow_gauge', 'subway', 'tram', 'monorail', 'funicular',
    'preserved', 'miniature', 'disused',
]);
const otherLineTags = ['highway', 'waterway', 'barrier', 'boundary', 'power', 'aerialway',
    'aeroway', 'building', 'landuse', 'natural', 'leisure', 'man_made', 'public_transport', 'route'];

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function lineKind(tags: Tags): LineSource['kind'] {
    if (tags.area === 'yes') return 'other';
    if (typeof tags.railway === 'string') return railTypes.has(tags.railway) ? 'rail' : 'other';
    return otherLineTags.some(key => key in tags) ? 'other' : 'unclassified';
}

function trackName(tags: Tags): string {
    for (const value of [tags['railway:track_ref'], tags.name, tags.ref]) {
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
    return '';
}

function collectLines(value: unknown, tags: Tags, lines: LineSource[]): void {
    if (!isObject(value)) throw new Error('invalidGeoJson');
    switch (value.type) {
        case 'FeatureCollection':
            if (!Array.isArray(value.features)) throw new Error('invalidGeoJson');
            for (const feature of value.features) collectLines(feature, tags, lines);
            break;
        case 'Feature': {
            if (value.geometry === null) break;
            const properties = isObject(value.properties) ? value.properties : {};
            const featureTags = isObject(properties.tags) ? { ...properties, ...properties.tags } : properties;
            collectLines(value.geometry, featureTags, lines);
            break;
        }
        case 'GeometryCollection':
            if (!Array.isArray(value.geometries)) throw new Error('invalidGeoJson');
            for (const geometry of value.geometries) collectLines(geometry, tags, lines);
            break;
        case 'LineString':
            lines.push({ coordinates: value.coordinates, kind: lineKind(tags), name: trackName(tags) });
            break;
        case 'MultiLineString': {
            if (!Array.isArray(value.coordinates)) throw new Error('invalidCoordinates');
            const kind = lineKind(tags);
            const name = trackName(tags);
            for (const coordinates of value.coordinates) lines.push({ coordinates, kind, name });
            break;
        }
        case 'Point': case 'MultiPoint': case 'Polygon': case 'MultiPolygon':
            break;
        default:
            throw new Error('invalidGeoJson');
    }
}

function readPosition(value: unknown): Point {
    if (!Array.isArray(value)) throw new Error('invalidCoordinates');
    const [longitude, latitude] = value;
    if (typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180
        || typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90) {
        throw new Error('invalidCoordinates');
    }
    return { x: longitude === 180 ? -180 : longitude, y: latitude };
}

function boundsCenter(points: Point[]): Point {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { x, y } of points) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
    }
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

const radians = Math.PI / 180;

function projectStation(nodes: Point[]): Point[] {
    // Express longitude relative to the station, including at the 180° meridian.
    const originLongitude = nodes[0]!.x;
    for (const node of nodes) {
        const delta = node.x - originLongitude;
        node.x = delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta;
    }
    const center = boundsCenter(nodes);
    const latitude = center.y * radians;
    // WGS84 ellipsoid radii of curvature at the station latitude, in metres.
    const eccentricitySquared = 6.6943799901413165e-3;
    const factor = 1 - eccentricitySquared * Math.sin(latitude) ** 2;
    const primeVertical = 6378137 / Math.sqrt(factor);
    const metresPerDegreeX = radians * primeVertical * Math.cos(latitude);
    const metresPerDegreeY = radians * primeVertical * (1 - eccentricitySquared) / factor;
    return nodes.map(point => ({
        x: (point.x - center.x) * metresPerDegreeX,
        y: (center.y - point.y) * metresPerDegreeY,
    }));
}

/** Build topology from consecutive source vertices. Geometric crossings alone add no connections. */
export function parseOsmTracks(value: unknown): OsmTrackGraph {
    const lines: LineSource[] = [];
    collectLines(value, {}, lines);
    // A geometry-only export can contain tracks without OSM tags. In a mixed export,
    // use explicit railway tags so unrelated or unidentified linework stays out.
    const acceptedKind = lines.some(line => line.kind !== 'unclassified') ? 'rail' : 'unclassified';
    const nodes: Point[] = [];
    const nodeByCoordinate = new Map<string, number>();
    const tracks: Track[] = [];
    const trackByEndpoints = new Map<string, Track>();
    const namedLines: { name: string; segments: Track[] }[] = [];

    function nodeIndex(point: Point): number {
        const key = `${point.x},${point.y}`;
        const existing = nodeByCoordinate.get(key);
        if (existing !== undefined) return existing;
        const index = nodes.length;
        nodes.push(point);
        nodeByCoordinate.set(key, index);
        return index;
    }

    for (const { coordinates, name, kind } of lines) {
        if (kind !== acceptedKind) continue;
        if (!Array.isArray(coordinates) || coordinates.length < 2) throw new Error('invalidCoordinates');
        const namedLine = name ? { name, segments: [] as Track[] } : null;
        let previous = readPosition(coordinates[0]);
        for (let index = 1; index < coordinates.length; index++) {
            const point = readPosition(coordinates[index]);
            if (previous.x === point.x && previous.y === point.y) continue;
            const from = nodeIndex(previous);
            const to = nodeIndex(point);
            const edge = from < to ? `${from},${to}` : `${to},${from}`;
            let track = trackByEndpoints.get(edge);
            if (!track) {
                track = { from, to, name: '' };
                trackByEndpoints.set(edge, track);
                tracks.push(track);
            }
            namedLine?.segments.push(track);
            previous = point;
        }
        if (namedLine) namedLines.push(namedLine);
    }
    if (!tracks.length) throw new Error('noTracks');
    const projected = projectStation(nodes);
    // The editor renders one label per segment. Place each source line's label
    // on its longest available segment instead of repeating it at every bend.
    for (const { name, segments } of namedLines) {
        if (segments.some(segment => segment.name === name)) continue;
        let longest: Track | undefined;
        let longestLength = 0;
        for (const segment of segments) {
            if (segment.name) continue;
            const from = projected[segment.from]!;
            const to = projected[segment.to]!;
            const length = Math.hypot(to.x - from.x, to.y - from.y);
            if (length > longestLength) {
                longestLength = length;
                longest = segment;
            }
        }
        if (longest) longest.name = name;
    }
    return { nodes: projected, tracks };
}

export const defaultOsmBendAngle = 150;

function angleAtNode(a: Point, center: Point, b: Point): number {
    const ax = a.x - center.x, ay = a.y - center.y;
    const bx = b.x - center.x, by = b.y - center.y;
    const aLength = Math.hypot(ax, ay), bLength = Math.hypot(bx, by);
    if (!aLength || !bLength) return 0;
    const ux = ax / aLength, uy = ay / aLength, vx = bx / bLength, vy = by / bLength;
    return Math.atan2(Math.abs(ux * vy - uy * vx), ux * vx + uy * vy) / radians;
}

/** Test angles in preview coordinates and retain the source coordinates of surviving nodes. */
export function simplifyOsmTracks(graph: OsmTrackGraph, angleDegrees = defaultOsmBendAngle,
    positions: readonly Point[] = graph.nodes): OsmTrackGraph {
    if (!Number.isFinite(angleDegrees) || angleDegrees < 0 || angleDegrees > 180) throw new Error('invalidAngle');
    if (angleDegrees === 180) return graph;
    const incident = graph.nodes.map(() => new Map<number, number>());
    const degrees = graph.nodes.map(() => 0);
    const tracks = graph.tracks.slice();
    const mergedInto = tracks.map(({ from, to }, index) => {
        incident[from]!.set(to, index);
        incident[to]!.set(from, index);
        degrees[from]!++;
        degrees[to]!++;
        return index;
    });
    const pending: number[] = [];
    for (let node = 0; node < degrees.length; node++) {
        if (degrees[node] === 2) pending.push(node);
    }
    const removed = new Set<number>();
    for (let cursor = 0; cursor < pending.length; cursor++) {
        const node = pending[cursor]!;
        const links = incident[node]!;
        if (links.size !== 2) continue;
        const keep = Math.min(...links.values()), drop = Math.max(...links.values());
        const first = tracks[keep]!, second = tracks[drop]!;
        const a = first.from === node ? first.to : first.from;
        const b = second.from === node ? second.to : second.from;
        // An existing chord closes a triangle. Retain the cycle and its distinct edges.
        if (incident[a]!.has(b)) continue;
        const angle = angleAtNode(positions[a]!, positions[node]!, positions[b]!);
        // Roundoff in the projected vectors can put an equal angle just above the threshold.
        if (!(angle > angleDegrees + 1e-12)) continue;

        tracks[keep] = first.from === node ? { ...first, from: b } : { ...first, to: b };
        mergedInto[drop] = keep;
        removed.add(node);
        links.clear();
        incident[a]!.delete(node);
        incident[b]!.delete(node);
        incident[a]!.set(b, keep);
        incident[b]!.set(a, keep);
        // Their degrees stay the same, but the new segment can change both angles.
        if (degrees[a] === 2) pending.push(a);
        if (degrees[b] === 2) pending.push(b);
    }
    if (!removed.size) return graph;

    const nodes: Point[] = [];
    const newIndex = graph.nodes.map((point, index) => removed.has(index) ? -1 : nodes.push(point) - 1);
    const names = new Map<number, Set<string>>();
    graph.tracks.forEach(({ name }, index) => {
        // Each merge retained the earlier edge, so its final index is already resolved.
        const root = mergedInto[mergedInto[index]!]!;
        mergedInto[index] = root;
        if (!name) return;
        if (!names.has(root)) names.set(root, new Set());
        names.get(root)!.add(name);
    });
    const result: Track[] = [];
    tracks.forEach(({ from, to }, index) => {
        if (mergedInto[index] === index) {
            result.push({ from: newIndex[from]!, to: newIndex[to]!, name: [...(names.get(index) ?? [])].join(' / ') });
        }
    });
    return { nodes, tracks: result };
}

/** Rotate clockwise about the drawing centre, then scale along the drawing axes. */
export function transformOsmTracks(graph: OsmTrackGraph, rotation: number, scaleX: number, scaleY: number,
    pivot?: Point): OsmTrackGraph {
    if (!Number.isFinite(rotation) || !Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) {
        throw new Error('invalidTransform');
    }
    if (!graph.nodes.length) return graph;
    const center = pivot ?? boundsCenter(graph.nodes);
    const cos = Math.cos((rotation % 360) * radians);
    const sin = Math.sin((rotation % 360) * radians);
    const nodes = graph.nodes.map(point => {
        const dx = point.x - center.x;
        const dy = point.y - center.y;
        const x = center.x + (dx * cos - dy * sin) * scaleX;
        const y = center.y + (dx * sin + dy * cos) * scaleY;
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('invalidTransform');
        return { x, y };
    });
    return { nodes, tracks: graph.tracks };
}
