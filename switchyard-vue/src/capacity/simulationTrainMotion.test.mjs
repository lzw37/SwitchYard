import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPlanarTrainScene, interpolatePlanarTrainCar, samplePlanarTrainScene } from './simulationTrainMotion.ts'
import { projectTrainCarToViewport } from './simulationViewport.ts'
import { buildTrainMotionProfiles, getTrainMotionClearanceEndSeconds, sampleTrainMotion } from './three/trainMotion.ts'
import { getEmuConsistSizing } from './three/trainSizing.ts'
import { getRollingStockBogieOffsets, getRollingStockDimensions, getRollingStockProfile } from './three/rollingStock.ts'

const viewport = { minX: 0, minY: 0, scaleX: 1, scaleY: 1 }
function path(points) {
    let totalLength = 0
    const segments = points.slice(1).map((to, index) => {
        const from = points[index]
        const length = Math.hypot(to.x - from.x, to.y - from.y)
        const segment = { from, to, length, startDistance: totalLength,
            angle: Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI }
        totalLength += length
        return segment
    })
    return { points, segments, totalLength }
}
const line = (from, to, y = 0) => path([{ x: from, y }, { x: to, y }])
const run = (key, type, routePath, startSeconds, endSeconds, trainID = 'G101') => ({
    key, train: { id: trainID }, route: { type }, path: routePath, startSeconds, endSeconds,
    lockSeconds: type === 'Dw' ? 0 : 2,
})
function journey() {
    return [run('arrival', 'Arr', line(0, 400), 0, 120),
        run('stop', 'Dw', line(400, 600), 120, 240),
        run('departure', 'Dep', line(600, 1000), 235, 360)]
}
function near(actual, expected, tolerance = 0.00001) {
    assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`)
}
function samePoses(first, second, tolerance = 0.00001) {
    assert.equal(first.length, second.length)
    first.forEach((car, index) => {
        assert.equal(car.key, second[index].key)
        near(car.x, second[index].x, tolerance)
        near(car.y, second[index].y, tolerance)
        near(Math.cos(car.angle * Math.PI / 180), Math.cos(second[index].angle * Math.PI / 180), tolerance)
        near(Math.sin(car.angle * Math.PI / 180), Math.sin(second[index].angle * Math.PI / 180), tolerance)
    })
}

test('one rigid formation and stable carriage identities survive arrival, short stops and departure', () => {
    const runs = journey()
    runs.push(run('shorter-stop', 'Dw', line(1000, 1100), 360, 400))
    const scene = buildPlanarTrainScene(runs, viewport)
    const baseline = samplePlanarTrainScene(scene, 0, true)
    for (const seconds of [60, 119.999, 120, 200, 239.999, 240, 300, 360, 399, 400]) {
        const cars = samplePlanarTrainScene(scene, seconds, true)
        assert.equal(cars.length, 8)
        cars.forEach((car, index) => {
            assert.equal(car.key, baseline[index].key)
            assert.equal(car.length, baseline[index].length)
            assert.equal(car.width, baseline[index].width)
            near(car.length / car.width, 34 / 14)
        })
    }
    const cars = samplePlanarTrainScene(scene, 380, true)
    near(cars[0].x - cars[7].x + cars[0].length, 75)
})

test('arrival, dwelling and departure meet at the same position without jumping', () => {
    const scene = buildPlanarTrainScene(journey(), viewport)
    for (const boundary of [120, 240]) {
        // Uniform previews retain finite speed up to the stop boundary.
        samePoses(samplePlanarTrainScene(scene, boundary - 0.0000001, true),
            samplePlanarTrainScene(scene, boundary + 0.0000001, true))
    }
    const parked = samplePlanarTrainScene(scene, 180, true)
    near((parked[0].x + parked[7].x) / 2, 500)
    assert.ok(parked[0].x + parked[0].length / 2 < 600)
    assert.ok(parked[7].x - parked[7].length / 2 > 400)
})

test('entry and exit extend the terminal track instead of stacking cars at an endpoint', () => {
    const scene = buildPlanarTrainScene([run('through', 'Pass', line(0, 1000), 0, 100)], viewport)
    for (const seconds of [0, 1, 25, 50, 99, 100]) {
        const cars = samplePlanarTrainScene(scene, seconds, true)
        for (let index = 1; index < cars.length; index++) near(cars[index - 1].x - cars[index].x, 38)
        near(cars[0].x - cars[7].x + cars[0].length, 300)
    }
})

test('anisotropic viewport scaling cannot change body dimensions or spacing as the train turns', () => {
    const view = { minX: -15, minY: 20, scaleX: 0.4, scaleY: 2.5 }
    const nominal = { x: 40, y: 60, length: 34, width: 14 }
    const first = projectTrainCarToViewport({ ...nominal, angle: 0 }, view)
    for (const angle of [0, 30, 45, 90, 135, 180, 270, 359, 361]) {
        const projected = projectTrainCarToViewport({ ...nominal, angle }, view)
        near(projected.length, first.length)
        near(projected.width, first.width)
        near(projected.x, 22)
        near(projected.y, 100)
        const radians = angle * Math.PI / 180
        const scene = buildPlanarTrainScene([run('track', 'Pass',
            path([{ x: 0, y: 0 }, { x: 2000 * Math.cos(radians), y: 2000 * Math.sin(radians) }]), 0, 100)], view)
        const cars = samplePlanarTrainScene(scene, 50, true)
        for (let index = 1; index < cars.length; index++) {
            near(Math.hypot(cars[index].x - cars[index - 1].x, cars[index].y - cars[index - 1].y), 38 * 0.4)
        }
        near(cars[0].length, first.length)
    }
})

test('bends keep dimensions fixed and motion continuous under unequal X/Y scaling', () => {
    const scene = buildPlanarTrainScene([run('bend', 'Pass', path([
        { x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1600, y: 300 }, { x: 1600, y: 1300 },
    ]), 0, 120)], { ...viewport, scaleX: 0.5, scaleY: 2 })
    let previous = samplePlanarTrainScene(scene, 0, true)
    for (let seconds = 0.1; seconds <= 120; seconds += 0.1) {
        const cars = samplePlanarTrainScene(scene, seconds, true)
        cars.forEach((car, index) => {
            assert.equal(car.length, previous[index].length)
            assert.equal(car.width, previous[index].width)
            assert.ok(Math.hypot(car.x - previous[index].x, car.y - previous[index].y) < 6)
        })
        previous = cars
    }
})

test('reversed route descriptions preserve physical carriage order at both stop boundaries', () => {
    const runs = journey()
    runs[1].path = line(600, 400)
    const scene = buildPlanarTrainScene(runs, viewport)
    for (const boundary of [120, 240]) {
        samePoses(samplePlanarTrainScene(scene, boundary - 0.0000001, true),
            samplePlanarTrainScene(scene, boundary + 0.0000001, true))
    }
})

test('all-train playback retains a train through gaps and never duplicates overlapping operations', () => {
    const runs = journey()
    runs[1].startSeconds = 130
    runs[2].startSeconds = 235
    runs.push(...journey().map(item => ({ ...item, key: `other-${item.key}`, train: { id: 'G102' },
        path: path(item.path.points.map(point => ({ ...point, y: point.y + 100 }))) })))
    const scene = buildPlanarTrainScene(runs, viewport)
    for (const seconds of [0, 119, 120, 125, 130, 236, 239, 240, 359]) {
        const cars = samplePlanarTrainScene(scene, seconds, false)
        assert.equal(cars.length, 16)
        assert.equal(new Set(cars.map(car => car.key)).size, 16)
        for (const trainID of ['G101', 'G102']) assert.equal(cars.filter(car => car.trainID === trainID).length, 8)
    }
    assert.equal(samplePlanarTrainScene(scene, -1, false).length, 0)
    assert.equal(samplePlanarTrainScene(scene, 360, false).length, 0)
})

test('seeking and replaying sample the same pose without accumulated animation state', () => {
    const scene = buildPlanarTrainScene(journey(), viewport)
    const expected = samplePlanarTrainScene(scene, 60, true)
    for (const seconds of [300, 0, 240, 180, 119, 60]) samplePlanarTrainScene(scene, seconds, true)
    assert.deepEqual(samplePlanarTrainScene(scene, 60, true), expected)
    assert.deepEqual(samplePlanarTrainScene(buildPlanarTrainScene([], viewport), 0, true), [])
})

test('overlay transitions move through intermediate positions and resume from the displayed pose', () => {
    const source = { x: 0, y: 20, angle: 350, length: 34, width: 14 }
    const target = { ...source, x: 100, y: 60, angle: 10 }
    const middle = interpolatePlanarTrainCar(source, target, 0.5)
    near(middle.x, 50)
    near(middle.y, 40)
    near(middle.angle, 360)
    assert.equal(middle.length, 34)
    assert.equal(middle.width, 14)
    const retargeted = { ...target, x: 200, y: 100 }
    assert.deepEqual(interpolatePlanarTrainCar(middle, retargeted, 0), middle)
    const next = interpolatePlanarTrainCar(middle, retargeted, 0.5)
    near(next.x, 125)
    near(next.y, 70)
    near(next.angle, 365)
    near(interpolatePlanarTrainCar(middle, retargeted, 1).x, 200)
})

test('planned train head crosses its own route boundaries exactly at planned start and end', () => {
    const planned = { ...run('planned', 'Pass', line(100, 1100), 30, 90), usesPlanTime: true, lockSeconds: 25 }
    const scene = buildPlanarTrainScene([planned], viewport)
    assert.equal(samplePlanarTrainScene(scene, 29.999, true).length, 0)
    assert.equal(samplePlanarTrainScene(scene, 90, true).length, 8)
    assert.equal(samplePlanarTrainScene(scene, 100, false).length, 8)
    const cars = samplePlanarTrainScene(scene, 30, true)
    near(cars[0].x + cars[0].length / 2, 100)
    const moving = samplePlanarTrainScene(scene, 31, true)
    assert.ok(moving[0].x > cars[0].x, 'route locking cannot delay planned head movement')
    const lastCars = samplePlanarTrainScene(scene, 89.999, true)
    near(lastCars[0].x + lastCars[0].length / 2, 1100 - 1000 / 60 * 0.001)
    const motion = scene.profiles.get(planned.key)
    const formation = scene.formations.get(planned.train.id)
    const leadingCarOffset = 3.5 * formation.pitch
    const endPose = sampleTrainMotion(motion, 90, leadingCarOffset, [-10, 10], leadingCarOffset + formation.length / 2)
    near(endPose.x + formation.length / 2, 1100)
    assert.equal(motion.moveStartSeconds, 30)
    assert.equal(motion.moveEndSeconds, 90)
    near(scene.endSeconds, 108)
    const exiting = samplePlanarTrainScene(scene, 95, true)
    near(exiting[0].x + exiting[0].length / 2, 1100 + 1000 / 60 * 5)
    assert.ok(exiting[7].x - exiting[7].length / 2 < 1100)
    const lastVisible = samplePlanarTrainScene(scene, 107.999, true)
    near(lastVisible[7].x - lastVisible[7].length / 2, 1100 - 1000 / 60 * 0.001)
    assert.equal(samplePlanarTrainScene(scene, 108, true).length, 0)
    assert.equal(samplePlanarTrainScene(scene, 109, false).length, 0)
})

test('planned arrival and departure use their own endpoints and times beside an overlapping dwell', () => {
    const runs = journey().map(item => ({ ...item, usesPlanTime: true }))
    const profiles = buildTrainMotionProfiles(runs)
    const arrival = profiles.get('arrival')
    const departure = profiles.get('departure')
    assert.equal(arrival.moveStartSeconds, 0)
    assert.equal(arrival.moveEndSeconds, 120)
    assert.equal(departure.moveStartSeconds, 235)
    assert.equal(departure.moveEndSeconds, 360)
    const headOffset = 150
    near(sampleTrainMotion(arrival, 120, headOffset, [0, 0], headOffset).x, 400)
    near(sampleTrainMotion(departure, 235, headOffset, [0, 0], headOffset).x, 600)
    near(sampleTrainMotion(departure, 360, headOffset, [0, 0], headOffset).x, 1000)
    const scene = buildPlanarTrainScene(runs, viewport)
    const departing = samplePlanarTrainScene(scene, 235, true)
    near(departing[0].x + departing[0].length / 2, 600)
    assert.ok(samplePlanarTrainScene(scene, 236, true)[0].x > departing[0].x)
})

test('reversing changes the active head to the physical last car without reordering identities', () => {
    for (const usesPlanTime of [false, true]) {
        const runs = [
            { ...run('out', 'Pass', line(0, 1000), 0, 100), usesPlanTime },
            { ...run('back', 'Pass', line(1000, 0), 100, 200), usesPlanTime },
        ]
        const scene = buildPlanarTrainScene(runs, viewport)
        const cars = samplePlanarTrainScene(scene, 100, true)
        assert.equal(cars.length, 8)
        assert.ok(cars[7].x < cars[0].x)
        near(cars[0].angle, 0)
        assert.equal(cars.find(car => car.isLeading).carIndex, 7)
        near(cars[7].headingAngle, 180)
        assert.equal(new Set(cars.map(car => car.key)).size, 8)
        if (usesPlanTime) {
            near(cars[7].x - cars[7].length / 2, 1000)
            const ending = samplePlanarTrainScene(scene, 200, true)
            near(ending[7].x - ending[7].length / 2, 0)
            const clearing = samplePlanarTrainScene(scene, 229.999, true)
            near(clearing[0].x + clearing[0].length / 2, 0.01)
            assert.equal(samplePlanarTrainScene(scene, 230, true).length, 0)
        }
    }
})

test('planned trains disappear in gaps only after their trailing end clears the route', () => {
    const runs = [
        { ...run('first', 'Pass', line(0, 1000), 10, 100), usesPlanTime: true },
        { ...run('second', 'Pass', line(1200, 2200), 150, 250), usesPlanTime: true },
    ]
    const scene = buildPlanarTrainScene(runs, viewport)
    for (const singleTrain of [false, true]) {
        for (const seconds of [127, 140, 149.999]) {
            assert.deepEqual(samplePlanarTrainScene(scene, seconds, singleTrain), [])
        }
        assert.equal(samplePlanarTrainScene(scene, 99.999, singleTrain).length, 8)
        assert.equal(samplePlanarTrainScene(scene, 120, singleTrain).length, 8)
        assert.equal(samplePlanarTrainScene(scene, 150, singleTrain).length, 8)
    }
    const dwelling = { ...run('dwelling', 'Dw', line(1000, 1200), 100, 150), usesPlanTime: true }
    assert.equal(samplePlanarTrainScene(buildPlanarTrainScene([...runs, dwelling], viewport), 120, true).length, 8)
    const preview = buildPlanarTrainScene(runs.map(item => ({ ...item, usesPlanTime: false })), viewport)
    assert.equal(samplePlanarTrainScene(preview, 120, false).length, 8)
})

test('3D consist sizing and asymmetric bogies place the leading nose on forward and reverse boundaries', () => {
    const profiles = buildTrainMotionProfiles([
        { ...run('forward', 'Pass', line(0, 1000), 0, 100), usesPlanTime: true },
        { ...run('reverse', 'Pass', line(1000, 0), 100, 200), usesPlanTime: true },
    ])
    for (const modelID of ['CR400AF', 'HXD1D']) {
        const carCount = getRollingStockProfile(modelID).carCount
        const sizing = getEmuConsistSizing(1.435, 400, carCount, getRollingStockDimensions(modelID))
        for (const [key, startX, endX] of [['forward', 0, 1000], ['reverse', 1000, 0]]) {
            const motion = profiles.get(key)
            const leadingSide = motion.directionSign === motion.headOffsetSign ? 1 : -1
            const index = leadingSide > 0 ? 0 : carCount - 1
            const role = index === 0 ? 'head' : index === carCount - 1 ? 'tail' : 'middle'
            const offset = ((carCount - 1) / 2 - index) * sizing.carPitch
            const bogies = getRollingStockBogieOffsets(role, modelID).map(value => value * sizing.longitudinalUnitsPerMeter)
            for (const [seconds, expectedX] of [[motion.run.startSeconds, startX], [motion.run.endSeconds, endX]]) {
                const pose = sampleTrainMotion(motion, seconds, offset, bogies, sizing.totalLength / 2)
                near(pose.x + Math.cos(pose.angle * Math.PI / 180) * leadingSide * sizing.carLength / 2, expectedX)
                near(pose.y + Math.sin(pose.angle * Math.PI / 180) * leadingSide * sizing.carLength / 2, 0)
            }
            const clearanceEnd = getTrainMotionClearanceEndSeconds(motion, sizing.totalLength)
            const tailOffset = -leadingSide * (carCount - 1) / 2 * sizing.carPitch
            const tailRole = carCount === 1 || leadingSide < 0 ? 'head' : 'tail'
            const tailBogies = getRollingStockBogieOffsets(tailRole, modelID).map(value => value * sizing.longitudinalUnitsPerMeter)
            const tail = sampleTrainMotion(motion, clearanceEnd, tailOffset, tailBogies, sizing.totalLength / 2)
            near(tail.x - Math.cos(tail.angle * Math.PI / 180) * leadingSide * sizing.carLength / 2, endX)
            assert.ok(clearanceEnd > motion.run.endSeconds)
        }
    }
})

test('planned arrival, dwelling and departure preserve the same parked formation at matching endpoints', () => {
    for (const dwellingPath of [line(400, 600), line(600, 400)]) {
        const runs = [
            run('arrival', 'Arr', line(0, 600), 0, 120),
            run('stop', 'Dw', dwellingPath, 120, 240),
            run('departure', 'Dep', line(600, 1000), 240, 360),
        ].map(item => ({ ...item, usesPlanTime: true }))
        const scene = buildPlanarTrainScene(runs, viewport)
        for (const boundary of [120, 240]) {
            samePoses(samplePlanarTrainScene(scene, boundary - 0.0001, true),
                samplePlanarTrainScene(scene, boundary + 0.0001, true), 0.002)
        }
        const parked = samplePlanarTrainScene(scene, 180, true)
        near(parked[0].x + parked[0].length / 2, 600)
    }
})

test('planned dwelling without an arrival parks at the following departure entry', () => {
    for (const dwellingPath of [line(400, 600), line(600, 400)]) {
        const scene = buildPlanarTrainScene([
            { ...run('stop', 'Dw', dwellingPath, 0, 120), usesPlanTime: true },
            { ...run('departure', 'Dep', line(600, 1000), 120, 240), usesPlanTime: true },
        ], viewport)
        samePoses(samplePlanarTrainScene(scene, 119.9999, true), samplePlanarTrainScene(scene, 120.0001, true), 0.002)
        const parked = samplePlanarTrainScene(scene, 60, true)
        near(parked[0].x + parked[0].length / 2, 600)
    }
})

test('planned dwelling prefers the arrival parking point when departure starts elsewhere', () => {
    const runs = journey().map(item => ({ ...item, usesPlanTime: true }))
    const scene = buildPlanarTrainScene(runs, viewport)
    samePoses(samplePlanarTrainScene(scene, 119.9999, true), samplePlanarTrainScene(scene, 120.0001, true), 0.002)
    const parked = samplePlanarTrainScene(scene, 180, true)
    near(parked[0].x + parked[0].length / 2, 400)
    const departure = samplePlanarTrainScene(scene, 235, true)
    near(departure[0].x + departure[0].length / 2, 600)
})

test('clearance duration uses the full consist and yields to the next movement or dwell', () => {
    const first = { ...run('first', 'Pass', line(0, 1000), 0, 100), usesPlanTime: true }
    const next = { ...run('next', 'Pass', line(1000, 2000), 110, 111), usesPlanTime: true }
    const scene = buildPlanarTrainScene([first, next], viewport)
    const firstProfile = scene.profiles.get('first')
    near(getTrainMotionClearanceEndSeconds(firstProfile, 100), 110)
    near(getTrainMotionClearanceEndSeconds(firstProfile, 300), 130)
    near(scene.clearanceEnds.get('first'), 110)
    near(scene.endSeconds, 111.3)
    const handedOver = samplePlanarTrainScene(scene, 110, true)
    assert.equal(handedOver.length, 8)
    near(handedOver[0].x + handedOver[0].length / 2, 1000)
    const stop = { ...run('stop', 'Dw', line(800, 1000), 100, 105), usesPlanTime: true }
    const parkedScene = buildPlanarTrainScene([first, stop], viewport)
    near(parkedScene.clearanceEnds.get('first'), 100)
    near(parkedScene.endSeconds, 105)
    const parked = samplePlanarTrainScene(parkedScene, 101, true)
    near(parked[0].x + parked[0].length / 2, 1000)
    assert.equal(parked.length, 8)
})

test('two station reversals exchange active ends while preserving every physical carriage and parked pose', () => {
    for (const reverseDwelling of [false, true]) {
        const runs = [
            run('arrival', 'Arr', line(0, 1000), 0, 100),
            run('first-stop', 'Dw', reverseDwelling ? line(1000, 800) : line(800, 1000), 100, 200),
            run('back', 'Dep', line(800, 0), 200, 300),
            run('second-stop', 'Dw', reverseDwelling ? line(200, 0) : line(0, 200), 300, 400),
            run('forward-again', 'Dep', line(200, 1200), 400, 500),
        ].map(item => ({ ...item, usesPlanTime: true }))
        const profiles = buildTrainMotionProfiles(runs, new Map([['G101', 200]]))
        const formation = (key, seconds) => [60, -60].map((offset, index) => ({
            ...sampleTrainMotion(profiles.get(key), seconds, offset, [-20, 20], 100),
            key: `G101-${index}`,
        }))
        samePoses(formation('arrival', 100), formation('first-stop', 199.999))
        samePoses(formation('first-stop', 199.999), formation('back', 200))
        samePoses(formation('back', 300), formation('second-stop', 399.999))
        samePoses(formation('second-stop', 399.999), formation('forward-again', 400))
        assert.deepEqual(formation('back', 200).map(car => car.x), [960, 840])
        assert.deepEqual(formation('forward-again', 400).map(car => car.x), [160, 40])
        assert.equal(profiles.get('back').directionSign, -1)
        assert.equal(profiles.get('forward-again').directionSign, 1)
        assert.ok(formation('back', 201)[1].x < 840)
        assert.ok(formation('forward-again', 401)[0].x > 160)
        near(getTrainMotionClearanceEndSeconds(profiles.get('forward-again'), 200, runs), 520)
        near(formation('forward-again', 520)[1].x - 40, 1200)
    }
})

test('connected reversal keeps the former tail in place even if the departure starts at the old cab signal', () => {
    const runs = [
        run('arrival', 'Arr', line(1000, 0), 0, 100),
        run('stop', 'Dw', line(0, 400), 100, 200),
        run('departure', 'Dep', line(0, 1000), 200, 300),
    ].map(item => ({ ...item, usesPlanTime: true }))
    const scene = buildPlanarTrainScene(runs, viewport)
    const parked = samplePlanarTrainScene(scene, 199.999, true)
    const leaving = samplePlanarTrainScene(scene, 200, true)
    samePoses(parked, leaving)
    assert.equal(parked.find(car => car.isLeading).carIndex, 0)
    assert.equal(leaving.find(car => car.isLeading).carIndex, 7)
    near(leaving[7].headingAngle, 0)
    near(leaving[7].x + leaving[7].length / 2, 300)
    const atExit = samplePlanarTrainScene(scene, 300, true)
    near(atExit[7].x + atExit[7].length / 2, 1000)
    const expected = samplePlanarTrainScene(scene, 250, true)
    for (const seconds of [300, 100, 200, 50, 250]) samplePlanarTrainScene(scene, seconds, true)
    assert.deepEqual(samplePlanarTrainScene(scene, 250, true), expected)
    assert.deepEqual(samplePlanarTrainScene(scene, 199.999, true), parked)
    const unrelated = buildPlanarTrainScene([
        ...runs.slice(0, 2), { ...runs[2], path: line(2000, 3000) },
    ], viewport)
    const independent = samplePlanarTrainScene(unrelated, 200, true)
    near(independent.find(car => car.isLeading).x + independent[0].length / 2, 2000)
})
