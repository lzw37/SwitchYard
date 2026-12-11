import { rotatedPlatformCorners, sampleLayoutArc } from '@switchyard/station-layout'

export interface LayoutCoordinate {
    x: number
    y: number
}

export interface CoordinateCurve {
    start: LayoutCoordinate
    end: LayoutCoordinate
    center: LayoutCoordinate
    radius: number
    radiusY?: number
    axisRotation?: number
    largeArcFlag: number
    sweepFlag: number
    /** Samples after a display-coordinate transform; the result need not be circular. */
    displayPoints?: readonly LayoutCoordinate[]
}

export interface CoordinatePlatform extends LayoutCoordinate {
    width: number
    height: number
    layoutRotation?: number
    layoutHeightAngle?: number
    displayCorners?: readonly LayoutCoordinate[]
}

export function platformCorners(platform: CoordinatePlatform): readonly LayoutCoordinate[] {
    return platform.displayCorners ?? rotatedPlatformCorners(platform)
}

export interface CoordinateLayout {
    tracks: readonly { x1: number; y1: number; x2: number; y2: number }[]
    nodes: readonly LayoutCoordinate[]
    curves: readonly CoordinateCurve[]
    signals: readonly { position: LayoutCoordinate }[]
    switches: readonly {
        position: LayoutCoordinate
        branchVectorList: readonly LayoutCoordinate[]
    }[]
    platforms: readonly CoordinatePlatform[]
}

/** Shared centerline samples for rail geometry, layout bounds and train paths. */
export function sampleCurveCoordinates(curve: CoordinateCurve, preferredSegments = 24): LayoutCoordinate[] {
    if (curve.displayPoints && curve.displayPoints.length >= 2) {
        return curve.displayPoints.map(point => ({ ...point }))
    }

    return sampleLayoutArc(curve, preferredSegments)
}

/**
 * Derive display coordinates from the original layout, never from the previous
 * display result. This changes centerlines and footprints before model creation;
 * it does not stretch meshes or change their physical cross sections.
 */
export function transformLayoutCoordinates<T extends CoordinateLayout>(source: T, scaleX: number): T {
    if (!Number.isFinite(scaleX) || scaleX <= 0) {
        throw new RangeError('Layout X display scale must be finite and positive')
    }
    const transformPoint = <P extends LayoutCoordinate>(point: P): P => ({ ...point, x: point.x * scaleX })

    return {
        ...source,
        tracks: source.tracks.map(track => ({
            ...track,
            x1: track.x1 * scaleX,
            x2: track.x2 * scaleX,
        })),
        nodes: source.nodes.map(transformPoint),
        curves: source.curves.map(curve => ({
            ...curve,
            start: transformPoint(curve.start),
            end: transformPoint(curve.end),
            center: transformPoint(curve.center),
            // A circular source arc becomes an ellipse after unequal X/Y scaling.
            // Sampling first preserves its tangent connections to both Links.
            displayPoints: sampleCurveCoordinates(curve, 48).map(transformPoint),
        })),
        signals: source.signals.map(signal => ({ ...signal, position: transformPoint(signal.position) })),
        switches: source.switches.map(device => ({
            ...device,
            position: transformPoint(device.position),
            branchVectorList: device.branchVectorList.map(transformPoint),
        })),
        platforms: source.platforms.map(platform => ({
            ...platform,
            x: platform.x * scaleX,
            width: platform.width * scaleX,
            displayCorners: platformCorners(platform).map(transformPoint),
        })),
    }
}
