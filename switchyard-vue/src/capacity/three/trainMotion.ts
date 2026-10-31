import { isDwellingRoute } from '../simulationDwelling.ts'
import { sampleTrainPath, sampleTrainPose } from './trainPath.ts'
import type { TrainPath, TrainPathPoint } from './trainPath.ts'
import { sampleSimulationTractionProgress, simulationTractionClearanceProgress } from '../simulationTractionMotion.ts'
import type { SimulationTractionMotion } from '../simulationTractionMotion.ts'

export interface TrainMotionRun {
    key: string
    train: { id: string }
    route: { type: string }
    path: TrainPath
    startSeconds: number
    endSeconds: number
    lockSeconds: number
    usesPlanTime?: boolean
    tractionMotion?: SimulationTractionMotion
}

/** Planned movement distances refer to the train head; other poses use the formation centre. */
export interface TrainMotionProfile {
    run: TrainMotionRun
    path: TrainPath
    startDistance: number
    endDistance: number
    moveStartSeconds: number
    moveEndSeconds: number
    /** Physical car-zero axis relative to the current path; it does not change on reversal. */
    directionSign: 1 | -1
    dwelling: boolean
    headAnchored: boolean
    /** Active leading end relative to the path, also retained while dwelling. */
    headOffsetSign: 1 | -1
}

const EPSILON = 0.000001

function normalizeAngle(angle: number) {
    return ((angle % 360) + 360) % 360
}

function makePath(points: readonly TrainPathPoint[]): TrainPath {
    const clean: TrainPathPoint[] = []
    for (const point of points) {
        const last = clean[clean.length - 1]
        if (!last || Math.hypot(point.x - last.x, point.y - last.y) > EPSILON) clean.push(point)
    }
    const segments: TrainPath['segments'][number][] = []
    let totalLength = 0
    for (let index = 1; index < clean.length; index++) {
        const from = clean[index - 1]!
        const to = clean[index]!
        const length = Math.hypot(to.x - from.x, to.y - from.y)
        segments.push({ from, to, length, startDistance: totalLength,
            angle: normalizeAngle(Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI) })
        totalLength += length
    }
    return { points: clean, segments, totalLength }
}

function projectPoint(path: TrainPath, point: TrainPathPoint) {
    let result = { distance: 0, error: Infinity }
    for (const segment of path.segments) {
        if (segment.length <= EPSILON) continue
        const dx = segment.to.x - segment.from.x
        const dy = segment.to.y - segment.from.y
        const rate = Math.max(0, Math.min(1,
            ((point.x - segment.from.x) * dx + (point.y - segment.from.y) * dy) / (segment.length * segment.length)))
        const error = Math.hypot(point.x - segment.from.x - dx * rate, point.y - segment.from.y - dy * rate)
        if (error < result.error) result = { distance: segment.startDistance + segment.length * rate, error }
    }
    return result
}

function matchingTolerance(first: TrainPath, second: TrainPath) {
    return Math.max(0.0001, Math.max(first.totalLength, second.totalLength) * 0.0000001)
}

/**
 * Some stored arrival/departure routes stop at the platform's boundary. Attach
 * the known neighbouring track at that boundary, retaining its actual bends.
 * Never join unrelated endpoints with an invented straight line.
 */
function extendConnectedPath(path: TrainPath, adjacent: TrainPath, side: 'start' | 'end'): TrainPath {
    if (!path.segments.length || !adjacent.segments.length) return path
    const tolerance = matchingTolerance(path, adjacent)
    if (adjacent.points.every(point => projectPoint(path, point).error <= tolerance)) return path
    const boundaryDistance = side === 'start' ? 0 : path.totalLength
    const boundary = sampleTrainPath(path, boundaryDistance)
    const projection = projectPoint(adjacent, boundary)
    if (projection.error > tolerance) return path
    const adjacentAngle = sampleTrainPath(adjacent, projection.distance).angle
    let aligned = Math.cos((adjacentAngle - boundary.angle) * Math.PI / 180) >= 0
    // At an endpoint, continue into the available track even for a sharp bend.
    // When tracks overlap, a nearby shared point gives a more reliable direction
    // than the tangent exactly at a segment junction.
    if (projection.distance <= EPSILON) aligned = side === 'end'
    else if (projection.distance >= adjacent.totalLength - EPSILON) aligned = side === 'start'
    else {
        const probeLength = Math.min(path.totalLength, Math.max(EPSILON * 10, path.totalLength * 0.00001))
        const probe = projectPoint(adjacent, sampleTrainPath(path,
            side === 'start' ? probeLength : path.totalLength - probeLength))
        const distanceChange = side === 'start'
            ? probe.distance - projection.distance : projection.distance - probe.distance
        if (probe.error <= tolerance && Math.abs(distanceChange) > EPSILON) aligned = distanceChange > 0
    }
    const oriented = aligned ? adjacent : makePath([...adjacent.points].reverse())
    const connection = projectPoint(oriented, boundary).distance
    if (side === 'start') {
        const prefix = oriented.segments
            .filter(segment => segment.startDistance < connection - EPSILON)
            .map(segment => segment.from)
        return prefix.length ? makePath([...prefix, ...path.points]) : path
    }
    const suffix = oriented.segments
        .filter(segment => segment.startDistance + segment.length > connection + EPSILON)
        .map(segment => segment.to)
    return suffix.length ? makePath([...path.points, ...suffix]) : path
}

function groupedRuns<T extends TrainMotionRun>(runs: readonly T[]) {
    const grouped = new Map<string, T[]>()
    for (const run of runs) {
        const trainRuns = grouped.get(run.train.id) || []
        trainRuns.push(run)
        grouped.set(run.train.id, trainRuns)
    }
    return grouped
}

function midpoint(path: TrainPath) {
    return sampleTrainPath(path, path.totalLength / 2)
}

/**
 * Build once when the plan or layout changes. Every pose is subsequently a pure
 * function of the clock, so seeking, pausing and replaying cannot accumulate lag.
 */
export function buildTrainMotionProfiles(
    runs: readonly TrainMotionRun[], formationLengthsByTrain?: ReadonlyMap<string, number>,
): Map<string, TrainMotionProfile> {
    const profiles = new Map<string, TrainMotionProfile>()
    for (const trainRuns of groupedRuns(runs).values()) {
        // An outgoing route can lock before dwelling ends. Its completion still
        // follows that stop, which makes end order the physical operation order.
        const ordered = [...trainRuns].sort((left, right) => left.endSeconds - right.endSeconds
            || left.startSeconds - right.startSeconds)
        let previous: TrainMotionProfile | undefined
        for (let index = 0; index < ordered.length; index++) {
            const run = ordered[index]!
            const next = ordered[index + 1]
            const dwelling = isDwellingRoute(run.route.type)
            let path = run.path
            if (!dwelling && previous) path = extendConnectedPath(path, previous.path, 'start')
            if (!dwelling && next) {
                path = extendConnectedPath(path, next.path, 'end')
            }
            let startDistance = dwelling ? path.totalLength / 2 : 0
            // Adjacent track supports carriages spanning the boundary; the
            // formation centre still stops at this operation's own endpoint.
            let endDistance = dwelling ? startDistance
                : projectPoint(path, sampleTrainPath(run.path, run.path.totalLength)).distance
            let connectedToPrevious = false
            if (previous) {
                const previousPoint = sampleTrainPath(previous.path, previous.endDistance)
                const projected = projectPoint(path, previousPoint)
                connectedToPrevious = projected.error <= matchingTolerance(path, previous.path)
                if (!dwelling && connectedToPrevious) startDistance = projected.distance
            }
            if (!dwelling && next && isDwellingRoute(next.route.type)) {
                const projected = projectPoint(path, midpoint(next.path))
                if (projected.error <= matchingTolerance(path, next.path)) endDistance = projected.distance
            }
            // Preserve each physical carriage's axis. Reversing changes which
            // end leads, not the identity or ordering of the physical carriages.
            let directionSign: 1 | -1 = 1
            let headOffsetSign: 1 | -1 = 1
            if (previous && connectedToPrevious) {
                const previousAngle = sampleTrainPath(previous.path, previous.endDistance).angle
                    + (previous.directionSign < 0 ? 180 : 0)
                const nextAngle = sampleTrainPath(path, startDistance).angle
                directionSign = Math.cos((nextAngle - previousAngle) * Math.PI / 180) >= 0 ? 1 : -1
                if (dwelling) {
                    const previousHeadAngle = sampleTrainPath(previous.path, previous.endDistance).angle
                        + (previous.headOffsetSign < 0 ? 180 : 0)
                    headOffsetSign = Math.cos((nextAngle - previousHeadAngle) * Math.PI / 180) >= 0 ? 1 : -1
                }
            }
            let moveStartSeconds = run.startSeconds + Math.max(0, run.lockSeconds)
            let moveEndSeconds = run.endSeconds
            if (!dwelling && previous && connectedToPrevious) {
                moveStartSeconds = Math.max(moveStartSeconds, previous.run.endSeconds)
            }
            if (!dwelling && next && isDwellingRoute(next.route.type)) {
                moveEndSeconds = Math.min(moveEndSeconds, next.startSeconds)
            }
            if (dwelling) {
                moveStartSeconds = run.startSeconds
                moveEndSeconds = run.endSeconds
            } else {
                moveStartSeconds = Math.min(moveStartSeconds, moveEndSeconds)
            }
            let headAnchored = run.usesPlanTime === true && !dwelling
            if (headAnchored) {
                // The work plan specifies when the head crosses this route's
                // own boundaries. Locking and neighbouring dwell operations
                // must neither delay that motion nor move those boundaries.
                startDistance = projectPoint(path, sampleTrainPath(run.path, 0)).distance
                endDistance = projectPoint(path, sampleTrainPath(run.path, run.path.totalLength)).distance
                moveStartSeconds = run.startSeconds
                moveEndSeconds = run.endSeconds
            }
            const formationLength = formationLengthsByTrain?.get(run.train.id) ?? 0
            const followsStationStop = previous && (previous.dwelling
                || ['arr', 'arrival', '接车', '接车进路'].includes(previous.run.route.type.trim().toLowerCase()))
            if (headAnchored && previous && followsStationStop && Number.isFinite(formationLength) && formationLength > 0) {
                const previousCenterDistance = previous.endDistance
                    - (previous.headAnchored ? previous.headOffsetSign * formationLength / 2 : 0)
                const previousCenter = sampleTrainPath(previous.path, previousCenterDistance)
                const projectedCenter = projectPoint(path, previousCenter)
                const pathAngle = sampleTrainPath(path, projectedCenter.distance).angle
                const previousHeadAngle = previousCenter.angle + (previous.headOffsetSign < 0 ? 180 : 0)
                const reversing = Math.cos((pathAngle - previousHeadAngle) * Math.PI / 180) < 0
                const newHeadDistance = projectedCenter.distance + formationLength / 2
                if (reversing && projectedCenter.error <= matchingTolerance(path, previous.path)
                    && newHeadDistance <= endDistance + EPSILON) {
                    // The parked train is already on the departure track. On a
                    // reversal its opposite end becomes the head in place, even
                    // if the stored route begins at the old cab's signal.
                    startDistance = newHeadDistance
                    const previousCarAngle = previousCenter.angle + (previous.directionSign < 0 ? 180 : 0)
                    directionSign = Math.cos((pathAngle - previousCarAngle) * Math.PI / 180) >= 0 ? 1 : -1
                }
            }
            if (run.usesPlanTime === true && dwelling) {
                const priorHead = previous?.headAnchored
                    ? sampleTrainPath(previous.path, previous.endDistance) : undefined
                const nextHead = next?.usesPlanTime === true && !isDwellingRoute(next.route.type)
                    ? sampleTrainPath(next.path, 0) : undefined
                // Preserve the arrival's parking point. Only use a departure's
                // entry point when no connected arrival supplies one. Conflicting
                // plan endpoints never stretch or relocate either movement.
                const anchor = priorHead && projectPoint(run.path, priorHead).error <= matchingTolerance(run.path, previous!.path)
                    ? { point: priorHead,
                        headAngle: priorHead.angle + (previous!.headOffsetSign < 0 ? 180 : 0),
                        carAngle: priorHead.angle + (previous!.directionSign < 0 ? 180 : 0) }
                    : nextHead && projectPoint(run.path, nextHead).error <= matchingTolerance(run.path, next!.path)
                        ? { point: nextHead, headAngle: nextHead.angle, carAngle: nextHead.angle }
                        : undefined
                if (anchor) {
                    // Carriages behind the head can still span the preceding
                    // route. Reuse its real geometry, including any bends.
                    if (previous) {
                        const previousPath = previous.path
                        if (path.points.every(point => projectPoint(previousPath, point).error
                            <= matchingTolerance(path, previousPath))) {
                            // If the stop lies within the arrival path, reuse it
                            // in the stop's orientation. Appending it at both
                            // ends would create a folded path after a reversal.
                            const start = sampleTrainPath(path, 0)
                            const previousAngle = sampleTrainPath(previous.path,
                                projectPoint(previous.path, start).distance).angle
                            path = Math.cos((start.angle - previousAngle) * Math.PI / 180) >= 0
                                ? previous.path : makePath([...previous.path.points].reverse())
                        }
                        path = extendConnectedPath(path, previous.path, 'start')
                        path = extendConnectedPath(path, previous.path, 'end')
                    }
                    if (next) {
                        path = extendConnectedPath(path, next.path, 'start')
                        path = extendConnectedPath(path, next.path, 'end')
                    }
                    startDistance = projectPoint(path, anchor.point).distance
                    endDistance = startDistance
                    const pathAngle = sampleTrainPath(path, startDistance).angle
                    directionSign = Math.cos((pathAngle - anchor.carAngle) * Math.PI / 180) >= 0 ? 1 : -1
                    headOffsetSign = Math.cos((pathAngle - anchor.headAngle) * Math.PI / 180) >= 0 ? 1 : -1
                    headAnchored = true
                }
            }
            const profile: TrainMotionProfile = { run, path, startDistance, endDistance,
                moveStartSeconds, moveEndSeconds, directionSign, dwelling, headAnchored, headOffsetSign }
            profiles.set(run.key, profile)
            previous = profile
        }
    }
    return profiles
}

/** The plan's end is head exit; the formation remains visible until its tail clears. */
export function getTrainMotionClearanceEndSeconds(
    profile: TrainMotionProfile,
    formationLength: number,
    runs: readonly TrainMotionRun[] = [],
): number {
    const { run } = profile
    const duration = profile.moveEndSeconds - profile.moveStartSeconds
    const distance = profile.endDistance - profile.startDistance
    if (run.usesPlanTime !== true || profile.dwelling || duration <= EPSILON || distance <= EPSILON
        || !Number.isFinite(formationLength) || formationLength <= 0) return run.endSeconds
    const clearanceProgress = run.tractionMotion
        ? simulationTractionClearanceProgress(run.tractionMotion, formationLength / distance)
        : 1 + formationLength / distance
    const clearanceEnd = profile.moveStartSeconds + duration * clearanceProgress
    // A following operation takes over the one visible formation. Do not extend
    // playback for an exit animation that will have already been replaced.
    const nextStart = Math.min(Infinity, ...runs.filter(next => next.key !== run.key
        && next.train.id === run.train.id && next.endSeconds > run.endSeconds)
        .map(next => next.startSeconds))
    return Math.min(clearanceEnd, Math.max(run.endSeconds, nextStart))
}

/** Select one formation per active train, including its still-clearing trailing cars. */
export function selectTrainMotionRuns<T extends TrainMotionRun>(
    runs: readonly T[], currentSeconds: number, clearanceEnds?: ReadonlyMap<string, number>,
): T[] {
    const visible: T[] = []
    for (const trainRuns of groupedRuns(runs).values()) {
        const firstStart = Math.min(...trainRuns.map(run => run.startSeconds))
        const lastEnd = Math.max(...trainRuns.map(run => clearanceEnds?.get(run.key) ?? run.endSeconds))
        if (currentSeconds < firstStart || currentSeconds >= lastEnd) continue
        const active = trainRuns.filter(run => currentSeconds >= run.startSeconds && currentSeconds < run.endSeconds)
        const dwelling = active.filter(run => isDwellingRoute(run.route.type))
        // A scheduled movement has already started even if an adjacent dwell
        // window overlaps. Do not leave its train parked until that dwell ends.
        const plannedMoving = active.filter(run => run.usesPlanTime === true && !isDwellingRoute(run.route.type))
        const candidates = plannedMoving.length ? plannedMoving : dwelling.length ? dwelling : active
        const selected = [...candidates].sort((left, right) =>
            (plannedMoving.length ? right.startSeconds - left.startSeconds : 0)
            || left.endSeconds - right.endSeconds
            || left.startSeconds - right.startSeconds)[0]
            || [...trainRuns].filter(run => run.endSeconds <= currentSeconds
                && (currentSeconds < (clearanceEnds?.get(run.key) ?? run.endSeconds)
                    || trainRuns.every(candidate => candidate.usesPlanTime !== true)))
                .sort((left, right) => right.endSeconds - left.endSeconds)[0]
        if (selected) visible.push(selected)
    }
    return visible
}

export function sampleTrainMotion(
    profile: TrainMotionProfile,
    currentSeconds: number,
    carOffset: number,
    bogieOffsets: readonly [number, number],
    formationHeadOffset = 0,
) {
    const duration = profile.moveEndSeconds - profile.moveStartSeconds
    const linear = duration > EPSILON
        ? Math.max(0, (currentSeconds - profile.moveStartSeconds) / duration)
        : currentSeconds <= profile.moveStartSeconds ? 0 : 1
    // Both views share the saved time-distance curve. The plan still fixes head
    // entry/exit; uncalculated routes move uniformly, including untimed previews.
    const elapsed = profile.run.usesPlanTime === true && !profile.dwelling ? linear : Math.min(1, linear)
    const progress = !profile.dwelling && profile.run.tractionMotion
        ? sampleSimulationTractionProgress(profile.run.tractionMotion, elapsed) : elapsed
    const referenceDistance = profile.dwelling ? profile.startDistance
        : profile.startDistance + (profile.endDistance - profile.startDistance) * progress
    // A dwelling path may list nodes backwards; preserve its parked head side.
    const centreDistance = referenceDistance - (profile.headAnchored ? profile.headOffsetSign * formationHeadOffset : 0)
    const sign = profile.directionSign
    const pose = sampleTrainPose(profile.path, centreDistance + sign * carOffset,
        [sign * bogieOffsets[0], sign * bogieOffsets[1]])
    if (sign > 0) return pose
    return { ...pose, angle: normalizeAngle(pose.angle + 180),
        frontBogie: { ...pose.rearBogie, angle: normalizeAngle(pose.rearBogie.angle + 180) },
        rearBogie: { ...pose.frontBogie, angle: normalizeAngle(pose.frontBogie.angle + 180) } }
}
