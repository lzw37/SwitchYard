import type { StationLayoutDocument } from './gateway'
import { curveAxes, transformEllipseAxes } from './arcBounds.js'

type Entity = Record<string, any>
type Point = { x: number; y: number }
const toRadians = Math.PI / 180

function coordinate(value: unknown, fallback?: unknown): number {
    const number = Number(value)
    if (value != null && Number.isFinite(number)) return number
    const alternate = Number(fallback)
    return Number.isFinite(alternate) ? alternate : 0
}

/** Platform x/y is the origin of its local width and height axes. */
export function rotatedPlatformCorners(platform: Entity): Point[] {
    const x = coordinate(platform.x ?? platform.position?.x)
    const y = coordinate(platform.y ?? platform.position?.y)
    const radians = coordinate(platform.layoutRotation) * toRadians
    const cos = Math.cos(radians), sin = Math.sin(radians)
    const width = coordinate(platform.width), height = coordinate(platform.height)
    const right = { x: x + width * cos, y: y + width * sin }
    // Independent X/Y scaling can make a rotated platform's axes oblique.
    const heightAngle = coordinate(platform.layoutHeightAngle) * toRadians
    const dx = height * (platform.layoutHeightAngle == null ? -sin : Math.cos(heightAngle))
    const dy = height * (platform.layoutHeightAngle == null ? cos : Math.sin(heightAngle))
    return [{ x, y }, right, { x: right.x + dx, y: right.y + dy }, { x: x + dx, y: y + dy }]
}

const absent = Symbol('absent field')

function originalField(item: Entity, key: string) {
    return Object.prototype.hasOwnProperty.call(item, key) ? item[key] : absent
}

function restoreField(item: Entity, key: string, value: unknown) {
    if (value === absent) delete item[key]
    else item[key] = value
}

function scaledDirection(degrees: number, scaleX: number, scaleY: number) {
    if (scaleX === scaleY) return { angle: degrees, length: scaleX }
    const cos = Math.cos(degrees * toRadians), sin = Math.sin(degrees * toRadians)
    const x = cos * scaleX, y = sin * scaleY
    // Add the change of angle so that e.g. 350° stays near 350°, rather than -10°.
    const change = Math.atan2(cos * y - sin * x, cos * x + sin * y) / toRadians
    return { angle: degrees + change, length: Math.hypot(x, y) }
}

type Preview = (degrees: number, scaleX?: number, scaleY?: number) => void

/** Rotate around the captured pivot, then scale along the drawing's X and Y axes. */
export function captureLayoutRotation(layout: StationLayoutDocument, pivot: Point): Preview {
    if (!Number.isFinite(pivot.x) || !Number.isFinite(pivot.y)) throw new TypeError('Invalid rotation center')
    type PointTarget = { x: number; y: number; dx: number; dy: number; write: (x: number, y: number) => void }
    const points: PointTarget[] = []
    const shapes: ((degrees: number, scaleX: number, scaleY: number) => void)[] = []
    const restore: (() => void)[] = []

    function addPair(item: Entity, xKey: string, yKey: string, fallback?: Point, vector = false) {
        const originalX = originalField(item, xKey), originalY = originalField(item, yKey)
        const x = coordinate(item[xKey], fallback?.x), y = coordinate(item[yKey], fallback?.y)
        points.push({
            x, y, dx: vector ? x : x - pivot.x, dy: vector ? y : y - pivot.y,
            write(nextX, nextY) { item[xKey] = nextX; item[yKey] = nextY },
        })
        restore.push(() => {
            restoreField(item, xKey, originalX)
            restoreField(item, yKey, originalY)
        })
    }

    function addPosition(item: Entity, key: string, fallback?: Point) {
        const position = item[key]
        if (position && typeof position === 'object') {
            addPair(position, 'x', 'y', fallback)
            return
        }
        const original = originalField(item, key)
        const { x, y } = fallback ?? { x: 0, y: 0 }
        points.push({
            x, y, dx: x - pivot.x, dy: y - pivot.y,
            write(nextX, nextY) { item[key] = { x: nextX, y: nextY } },
        })
        restore.push(() => restoreField(item, key, original))
    }

    function captureField(item: Entity, key: string, fallback = 0) {
        const original = originalField(item, key)
        const initial = coordinate(item[key], fallback)
        const reset = () => restoreField(item, key, original)
        restore.push(reset)
        function set(value: number) {
            if (value === initial) reset()
            else item[key] = value
        }
        return { initial, reset, set }
    }

    function addAngle(item: Entity, key: string) {
        const field = captureField(item, key)
        shapes.push((degrees, sx, sy) => field.set(scaledDirection(field.initial + degrees, sx, sy).angle))
    }

    const nodePositions = new Map<string, Point>()
    for (const node of layout.nodes ?? []) {
        nodePositions.set(String(node.id ?? node.ID), { x: coordinate(node.x), y: coordinate(node.y) })
        addPair(node, 'x', 'y')
    }
    for (const track of layout.tracks ?? []) {
        addPair(track, 'x1', 'y1', nodePositions.get(String(track.fromNodeID ?? track.FromNodeID)))
        addPair(track, 'x2', 'y2', nodePositions.get(String(track.toNodeID ?? track.ToNodeID)))
    }
    for (const curve of layout.curves ?? []) {
        const vertex = nodePositions.get(String(curve.nodeID ?? curve.vertexNodeID ?? curve.NodeID))
        const tangentDirections = ['start', 'end'].map(key => {
            if (!vertex) return undefined
            const point = curve[key] as Point | undefined
            const dx = coordinate(point?.x, curve[key + 'X']) - vertex.x
            const dy = coordinate(point?.y, curve[key + 'Y']) - vertex.y
            return dx || dy ? Math.atan2(dy, dx) / toRadians : undefined
        })
        for (const key of ['start', 'end', 'center']) {
            const xKey = key + 'X', yKey = key + 'Y'
            const flat = { x: coordinate(curve[xKey]), y: coordinate(curve[yKey]) }
            addPosition(curve, key, flat)
            if (xKey in curve || yKey in curve) addPair(curve, xKey, yKey, curve[key] as Point)
        }
        const { radiusX: rx, radiusY: ry } = curveAxes(curve)
        const radius = captureField(curve, 'radius', rx)
        const secondRadius = captureField(curve, 'radiusY', ry)
        const rotation = captureField(curve, 'axisRotation')
        const hadSecondRadius = curve.radiusY != null
        const tangent = curve.tangentDistance != null ? captureField(curve, 'tangentDistance') : null
        const corner = curve.angle != null ? captureField(curve, 'angle') : null
        shapes.push((degrees, sx, sy) => {
            const axes = transformEllipseAxes(rx, ry, rotation.initial + degrees, sx, sy)
            if (sx === 1 && sy === 1) radius.reset()
            else radius.set(axes.radiusX)
            if (sx === sy && !hadSecondRadius) secondRadius.reset()
            else curve.radiusY = axes.radiusY
            if (axes.radiusX === axes.radiusY) rotation.reset()
            else rotation.set(axes.angle)

            const [a, b] = tangentDirections
            if (tangent) {
                if (sx === sy) tangent.set(tangent.initial * sx)
                else if (a !== undefined) tangent.set(tangent.initial * scaledDirection(a + degrees, sx, sy).length)
                else tangent.reset()
            }
            if (corner && sx !== sy && a !== undefined && b !== undefined) {
                const first = scaledDirection(a + degrees, sx, sy).angle
                const second = scaledDirection(b + degrees, sx, sy).angle
                corner.set(Math.abs(((first - second) % 360 + 540) % 360 - 180))
            } else corner?.reset()
        })
    }
    for (const platform of layout.platforms ?? []) {
        addPair(platform, 'x', 'y', platform.position as Point)
        if (platform.position) addPosition(platform, 'position')
        const width = captureField(platform, 'width'), height = captureField(platform, 'height')
        const orientation = captureField(platform, 'layoutRotation')
        const heightAxis = captureField(platform, 'layoutHeightAngle', orientation.initial + 90)
        const hadHeightAxis = platform.layoutHeightAngle != null
        shapes.push((degrees, sx, sy) => {
            const along = scaledDirection(orientation.initial + degrees, sx, sy)
            const across = scaledDirection(heightAxis.initial + degrees, sx, sy)
            width.set(width.initial * along.length)
            height.set(height.initial * across.length)
            orientation.set(along.angle)
            if (!hadHeightAxis && Math.abs(across.angle - along.angle - 90) < 1e-12) heightAxis.reset()
            else platform.layoutHeightAngle = across.angle
        })
    }
    for (const kind of ['signals', 'insulationJoints', 'bufferStops', 'switches'] as const) {
        for (const device of layout[kind] ?? []) {
            const boundId = device.bindingNodeID ?? device.BindingNodeID ?? device.bindingNodeId ?? device.BindingNodeId
            addPosition(device, 'position', nodePositions.get(String(boundId)))
            if (kind === 'switches') {
                for (const branches of [device.branchVectorList, device.BranchVectorList]) {
                    if (Array.isArray(branches)) {
                        for (const branch of branches) addPair(branch, 'x', 'y', undefined, true)
                    }
                }
            } else {
                addAngle(device, 'layoutRotation')
            }
        }
    }
    for (const annotation of layout.annotations ?? []) {
        addPosition(annotation, 'position')
        addAngle(annotation, 'angle')
    }

    return (degrees, scaleX = 1, scaleY = 1) => {
        if (!Number.isFinite(degrees) || !Number.isFinite(scaleX) || !Number.isFinite(scaleY) ||
            scaleX <= 0 || scaleY <= 0) throw new TypeError('Invalid drawing transform')
        if (degrees === 0 && scaleX === 1 && scaleY === 1) {
            for (const reset of restore) reset()
            return
        }
        const radians = degrees * toRadians
        const sin = Math.sin(radians)
        // cos(a) - 1 loses precision for very small fine-adjustment angles.
        const cosMinusOne = -2 * Math.sin(radians / 2) ** 2
        const xx = cosMinusOne * scaleX + (scaleX - 1), xy = -sin * scaleX
        const yx = sin * scaleY, yy = cosMinusOne * scaleY + (scaleY - 1)
        for (const p of points) {
            p.write(p.x + p.dx * xx + p.dy * xy, p.y + p.dx * yx + p.dy * yy)
        }
        for (const apply of shapes) apply(degrees, scaleX, scaleY)
    }
}
