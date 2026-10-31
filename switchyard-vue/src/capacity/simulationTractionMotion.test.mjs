import assert from 'node:assert/strict'
import test from 'node:test'
import { createSimulationTractionMotion } from './simulationTractionMotion.ts'
import { buildPlanarTrainScene, samplePlanarTrainScene } from './simulationTrainMotion.ts'
import { buildTrainMotionProfiles, getTrainMotionClearanceEndSeconds, sampleTrainMotion } from './three/trainMotion.ts'

const near = (actual, expected, message = '') => assert.ok(Math.abs(actual - expected) < 0.00001,
    `${message}: ${actual} != ${expected}`)
const sample = (timeS, positionM, speedMps) => ({ timeS, positionM, speedKmh: speedMps * 3.6 })
const accelerating = [sample(18, 0, 0), sample(28, 100, 20)]
function line(from = 0, to = 1000) {
    const points = [{ x: from, y: 0 }, { x: to, y: 0 }]
    const length = Math.abs(to - from)
    return { points, totalLength: length, segments: [{ from: points[0], to: points[1], length,
        startDistance: 0, angle: to > from ? 0 : 180 }] }
}
function run(tractionMotion, overrides = {}) {
    return { key: 'run', train: { id: 'train' }, route: { type: 'Pass' }, path: line(),
        startSeconds: 100, endSeconds: 200, lockSeconds: 0, usesPlanTime: true,
        tractionMotion, ...overrides }
}
const profile = movement => buildTrainMotionProfiles([movement]).get(movement.key)
const headX = (motion, time) => sampleTrainMotion(motion, time, 0, [0, 0]).x

test('saved traction acceleration controls head position while preserving exact planned entry and exit', () => {
    const movement = run(createSimulationTractionMotion(accelerating, 0, 100))
    const motion = profile(movement)
    for (const [time, expected] of [[99, 0], [100, 0], [125, 62.5], [150, 250], [175, 562.5], [200, 1000]]) {
        near(headX(motion, time), expected)
    }
    assert.equal(motion.moveStartSeconds, 100)
    assert.equal(motion.moveEndSeconds, 200)
    // Scene sampling must retain the curve when it projects route geometry.
    const scene = buildPlanarTrainScene([movement], { minX: 0, minY: 0, scaleX: 1, scaleY: 1 })
    const head = samplePlanarTrainScene(scene, 125, true).find(car => car.isLeading)
    near(head.x + head.length / 2, 62.5)
})

test('saved braking decelerates instead of applying the same uniform or eased path progress', () => {
    const motion = profile(run(createSimulationTractionMotion([sample(5, 0, 20), sample(15, 100, 0)], 0, 100)))
    for (const [time, expected] of [[100, 0], [125, 437.5], [150, 750], [175, 937.5], [200, 1000]]) {
        near(headX(motion, time), expected)
    }
})

test('only the route slice is timed, excluding approach and departure extensions with kinematic boundaries', () => {
    const traction = createSimulationTractionMotion(accelerating, 25, 81)
    assert.ok(traction)
    near(traction.startTimeS, 23)
    near(traction.endTimeS, 27)
    const motion = profile(run(traction))
    near(headX(motion, 100), 0)
    near(headX(motion, 150), 1000 * (49 - 25) / (81 - 25))
    near(headX(motion, 200), 1000)
})

test('route boundary waits are excluded while an interior stop keeps its saved dwell', () => {
    const boundaryWaits = createSimulationTractionMotion([
        sample(0, 0, 0), sample(5, 0, 0), sample(15, 50, 10), sample(25, 100, 0), sample(30, 100, 0),
    ], 0, 100)
    assert.ok(boundaryWaits)
    near(boundaryWaits.startTimeS, 5)
    near(boundaryWaits.endTimeS, 25)
    near(headX(profile(run(boundaryWaits)), 125), 125)

    const internalStop = createSimulationTractionMotion([
        sample(0, 0, 10), sample(10, 50, 0), sample(20, 50, 0), sample(30, 100, 10),
    ], 0, 100)
    const motion = profile(run(internalStop, { startSeconds: 0, endSeconds: 300 }))
    for (const time of [100, 125, 175, 200]) near(headX(motion, time), 500)
    assert.ok(headX(motion, 99) < 500)
    assert.ok(headX(motion, 201) > 500)
})

test('missing or unusable traction samples leave both planned playback and untimed previews uniform', () => {
    const invalidProfiles = [
        [], [sample(0, 0, 0)], [sample(0, 0, 0), sample(10, 100, NaN)],
        [sample(0, 0, 0), sample(-1, 100, 20)], [sample(0, 0, 0), sample(0, 100, 20)],
        [sample(0, 50, 10), sample(10, 0, 10)], [sample(0, 0, -1), sample(10, 100, 20)],
        [sample(0, 0, 0), sample(10, 0, 0)],
    ]
    for (const samples of invalidProfiles) {
        assert.equal(createSimulationTractionMotion(samples, 0, 100), undefined)
    }
    for (const [start, end] of [[-1, 100], [0, 101], [50, 50], [80, 20], [NaN, 100]]) {
        assert.equal(createSimulationTractionMotion(accelerating, start, end), undefined)
    }
    const noData = profile(run(undefined))
    near(headX(noData, 125), 250)
    near(headX(noData, 175), 750)
    const preview = profile(run(undefined, { usesPlanTime: false }))
    near(headX(preview, 125), 250)
    near(headX(preview, 175), 750)
})

test('tail clearance continues the saved post-route samples before extrapolating', () => {
    // x=t², so the train is still accelerating beyond this route's endpoint.
    const traction = createSimulationTractionMotion([
        sample(0, 0, 0), sample(10, 100, 20), sample(20, 400, 40),
    ], 0, 100)
    const movement = run(traction, { startSeconds: 0, endSeconds: 100 })
    const motion = profile(movement)
    near(headX(motion, 110), 1210)
    const clear = getTrainMotionClearanceEndSeconds(motion, 300, [movement])
    near(clear, Math.sqrt(130) * 10)
    near(headX(motion, clear) - 300, 1000)
    const scene = buildPlanarTrainScene([movement], { minX: 0, minY: 0, scaleX: 1, scaleY: 1 })
    near(scene.endSeconds, clear)
    assert.equal(samplePlanarTrainScene(scene, clear - 0.001, true).length, 8)
    assert.deepEqual(samplePlanarTrainScene(scene, clear, true), [])
})

test('tail clearance uses terminal traction speed when no further result samples exist', () => {
    const movement = run(createSimulationTractionMotion(accelerating, 0, 100))
    const motion = profile(movement)
    near(headX(motion, 210), 1200)
    near(getTrainMotionClearanceEndSeconds(motion, 300, [movement]), 215)
    near(headX(motion, 215) - 300, 1000)
})

test('terminal zero speed still lets the trailing cars clear and yields to a following operation', () => {
    const movement = run(createSimulationTractionMotion([sample(0, 0, 20), sample(10, 100, 0)], 0, 100))
    const motion = profile(movement)
    near(headX(motion, 210), 1100)
    near(getTrainMotionClearanceEndSeconds(motion, 300, [movement]), 230)
    const next = run(undefined, { key: 'stop', route: { type: 'Dw' }, startSeconds: 220, endSeconds: 300 })
    near(getTrainMotionClearanceEndSeconds(motion, 300, [movement, next]), 220)
})

test('post-route stopping and restarting are included when the full consist has not yet cleared', () => {
    const traction = createSimulationTractionMotion([
        sample(0, 0, 10), sample(10, 100, 10), sample(20, 150, 0), sample(30, 150, 0), sample(40, 200, 10),
    ], 0, 100)
    const movement = run(traction, { startSeconds: 0, endSeconds: 100 })
    const motion = profile(movement)
    near(headX(motion, 250), 1500)
    const clear = getTrainMotionClearanceEndSeconds(motion, 600, [movement])
    near(clear, (30 + Math.sqrt(20)) * 10)
    near(headX(motion, clear) - 600, 1000)
})

test('reverse route motion and seeking use the same saved curve without accumulated state', () => {
    const movement = run(createSimulationTractionMotion(accelerating, 0, 100), { path: line(1000, 0) })
    const motion = profile(movement)
    const first = headX(motion, 125)
    near(first, 937.5)
    near(headX(motion, 175), 437.5)
    near(headX(motion, 100), 1000)
    near(headX(motion, 200), 0)
    near(headX(motion, 125), first)
    near(headX(motion, 210), -200)
})

test('a station reversal preserves parked carriages and accelerates with the newly leading cab', () => {
    const arrival = run(createSimulationTractionMotion([sample(0, 0, 20), sample(10, 100, 0)], 0, 100),
        { key: 'arrive', route: { type: 'Arr' }, startSeconds: 0, endSeconds: 100 })
    const dwelling = run(undefined, { key: 'dwell', route: { type: 'Dw' }, path: line(800, 1000),
        startSeconds: 100, endSeconds: 200 })
    const departure = run(createSimulationTractionMotion(accelerating, 0, 100),
        { key: 'depart', route: { type: 'Dep' }, path: line(850, 0), startSeconds: 200, endSeconds: 300 })
    const scene = buildPlanarTrainScene([arrival, dwelling, departure],
        { minX: 0, minY: 0, scaleX: 1, scaleY: 1 })
    const parked = samplePlanarTrainScene(scene, 150, true)
    const reversing = samplePlanarTrainScene(scene, 200, true)
    assert.equal(parked.find(car => car.isLeading).carIndex, 0)
    assert.equal(reversing.find(car => car.isLeading).carIndex, 7)
    for (let index = 0; index < parked.length; index++) {
        assert.equal(reversing[index].key, parked[index].key)
        near(reversing[index].x, parked[index].x)
        near(reversing[index].angle, parked[index].angle)
    }
    const movingHead = samplePlanarTrainScene(scene, 225, true).find(car => car.isLeading)
    near(movingHead.x - movingHead.length / 2, 850 * (1 - 0.25 ** 2))
    assert.deepEqual(samplePlanarTrainScene(scene, 150, true), parked)
})
