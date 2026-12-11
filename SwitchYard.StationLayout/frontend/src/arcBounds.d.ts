interface Point { x: number; y: number }
interface Bounds { minX: number; maxX: number; minY: number; maxY: number }
interface EllipseAxes { radiusX: number; radiusY: number; angle: number }
interface LayoutArc {
    start?: Point
    end?: Point
    radius?: number
    radiusY?: number
    axisRotation?: number
    largeArcFlag?: number
    sweepFlag?: number
}

export function transformEllipseAxes(radiusX: number, radiusY: number, angleDegrees: number,
    scaleX: number, scaleY: number): EllipseAxes
export function curveAxes(curve: LayoutArc, fallbackRadius?: number): EllipseAxes
export function sampleLayoutArc(curve: LayoutArc, preferredSegments?: number): Point[]
export function getCircularArcBounds(curve: LayoutArc, fallbackRadius?: number): Bounds
export function circularArcIntersectsRect(curve: LayoutArc, rect: Bounds, fallbackRadius?: number): boolean
