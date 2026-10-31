/** Saved traction coordinates are metres, seconds and km/h, independent of drawing scale. */
export interface SimulationTractionSample {
    timeS: number
    positionM: number
    speedKmh: number
}

export interface SimulationTractionMotion {
    samples: readonly SimulationTractionSample[]
    startPositionM: number
    endPositionM: number
    startTimeS: number
    endTimeS: number
}

const EPSILON = 1e-6
const clamp = (value: number) => Math.max(0, Math.min(1, value))

/** First sample whose coordinate is at or beyond the requested value. */
function lowerBound(samples: readonly SimulationTractionSample[], value: number, field: 'timeS' | 'positionM') {
    let low = 0, high = samples.length
    while (low < high) {
        const middle = low + Math.floor((high - low) / 2)
        if (samples[middle]![field] < value) low = middle + 1
        else high = middle
    }
    return low
}

function timeAtPosition(samples: readonly SimulationTractionSample[], positionM: number, departing = false): number {
    let index = lowerBound(samples, positionM, 'positionM')
    if (index > 0 && Math.abs(samples[index - 1]!.positionM - positionM) <= EPSILON) index--
    const to = samples[index]
    if (!to) return NaN
    if (Math.abs(to.positionM - positionM) <= EPSILON) {
        // A repeated position represents a stop. Start at departure, finish at
        // first arrival, so a neighbouring station dwell is not counted twice.
        if (departing) {
            while (index + 1 < samples.length && Math.abs(samples[index + 1]!.positionM - positionM) <= EPSILON) index++
        } else {
            while (index > 0 && Math.abs(samples[index - 1]!.positionM - positionM) <= EPSILON) index--
        }
        return samples[index]!.timeS
    }
    const from = samples[index - 1]
    if (!from) return NaN
    const fraction = clamp((positionM - from.positionM) / (to.positionM - from.positionM))
    const speed = Math.sqrt((1 - fraction) * from.speedKmh ** 2 + fraction * to.speedKmh ** 2)
    const timeFraction = (from.speedKmh + to.speedKmh) * fraction / (from.speedKmh + speed)
    return from.timeS + (to.timeS - from.timeS) * timeFraction
}

/** Validate once when loading a result; malformed or incomplete curves use uniform playback. */
export function createSimulationTractionMotion(
    source: readonly SimulationTractionSample[], startPositionM: number, endPositionM: number,
): SimulationTractionMotion | undefined {
    if (!Array.isArray(source) || source.length < 2
        || !Number.isFinite(startPositionM) || startPositionM < 0
        || !Number.isFinite(endPositionM) || endPositionM - startPositionM <= EPSILON) return undefined
    const samples: SimulationTractionSample[] = []
    for (const sample of source) {
        if (!sample || ![sample.timeS, sample.positionM, sample.speedKmh].every(value => Number.isFinite(value) && value >= 0)) return undefined
        const previous = samples[samples.length - 1]
        if (previous) {
            if (sample.timeS < previous.timeS || sample.positionM < previous.positionM) return undefined
            if (sample.timeS === previous.timeS) {
                if (sample.positionM !== previous.positionM || sample.speedKmh !== previous.speedKmh) return undefined
                continue
            }
            if (sample.positionM > previous.positionM && sample.speedKmh + previous.speedKmh <= 0) return undefined
        }
        samples.push({ timeS: sample.timeS, positionM: sample.positionM, speedKmh: sample.speedKmh })
    }
    if (samples.length < 2 || startPositionM < samples[0]!.positionM - EPSILON
        || endPositionM > samples[samples.length - 1]!.positionM + EPSILON) return undefined
    const startTimeS = timeAtPosition(samples, startPositionM, true)
    const endTimeS = timeAtPosition(samples, endPositionM)
    if (!Number.isFinite(startTimeS) || !Number.isFinite(endTimeS) || endTimeS - startTimeS <= EPSILON) return undefined
    return { samples, startPositionM, endPositionM, startTimeS, endTimeS }
}

function terminalSpeed(motion: SimulationTractionMotion): number {
    const last = motion.samples[motion.samples.length - 1]!
    // A stopped terminal sample has no onward trajectory. Preserve the existing
    // tail-clear animation at the route's mean speed until another run takes over.
    return last.speedKmh > 0 ? last.speedKmh / 3.6
        : (motion.endPositionM - motion.startPositionM) / (motion.endTimeS - motion.startTimeS)
}

/** Apply the saved acceleration within each sample interval, including stationary intervals. */
function positionAtTime(motion: SimulationTractionMotion, timeS: number): number {
    const { samples } = motion
    const first = samples[0]!, last = samples[samples.length - 1]!
    if (timeS <= first.timeS) return first.positionM
    if (timeS >= last.timeS) return last.positionM + (timeS - last.timeS) * terminalSpeed(motion)
    const index = lowerBound(samples, timeS, 'timeS')
    const to = samples[index]!, from = samples[index - 1]!
    if (to.timeS === timeS || to.positionM === from.positionM) return to.positionM
    const fraction = clamp((timeS - from.timeS) / (to.timeS - from.timeS))
    const speedSum = from.speedKmh + to.speedKmh
    const distanceFraction = (2 * from.speedKmh * fraction
        + (to.speedKmh - from.speedKmh) * fraction * fraction) / speedSum
    return from.positionM + (to.positionM - from.positionM) * clamp(distanceFraction)
}

/** Align the route's traction interval with the plan while retaining its speed changes. */
export function sampleSimulationTractionProgress(motion: SimulationTractionMotion, progress: number): number {
    if (progress <= 0) return 0
    if (progress === 1) return 1
    const timeS = motion.startTimeS + progress * (motion.endTimeS - motion.startTimeS)
    return (positionAtTime(motion, timeS) - motion.startPositionM) / (motion.endPositionM - motion.startPositionM)
}

/** Inverse of the same trajectory used for drawing, including any saved departure extension. */
export function simulationTractionClearanceProgress(motion: SimulationTractionMotion, extraDistanceFraction: number): number {
    const positionM = motion.endPositionM + Math.max(0, extraDistanceFraction) * (motion.endPositionM - motion.startPositionM)
    const last = motion.samples[motion.samples.length - 1]!
    const timeS = positionM <= last.positionM ? timeAtPosition(motion.samples, positionM)
        : last.timeS + (positionM - last.positionM) / terminalSpeed(motion)
    return (timeS - motion.startTimeS) / (motion.endTimeS - motion.startTimeS)
}
