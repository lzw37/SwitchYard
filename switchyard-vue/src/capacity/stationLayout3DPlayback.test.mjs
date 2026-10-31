import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { computed, effectScope, nextTick, ref, watch } from 'vue'
import * as THREE from 'three'
import { buildTrainMotionProfiles, getTrainMotionClearanceEndSeconds, sampleTrainMotion, selectTrainMotionRuns } from './three/trainMotion.ts'
import { getEmuConsistSizing } from './three/trainSizing.ts'
import { getRollingStockBogieOffsets, getRollingStockDimensions } from './three/rollingStock.ts'
import { getRailwayDimensions } from './three/railway.ts'
import { createTrainCabLights } from './three/trainCabLights.ts'
import { createSimulationTractionMotion } from './simulationTractionMotion.ts'

const source = parse(readFileSync(new URL('./StationLayout3D.vue', import.meta.url), 'utf8')).descriptor.scriptSetup.content
const ast = ts.createSourceFile('StationLayout3D.ts', source, ts.ScriptTarget.Latest, true)
const functionNames = new Set(['buildSimulationTrainCars', 'buildSimulationTrainCarsForRun', 'findActiveRunIndex',
    'getContinuousTrainCarAngle', 'getNearestEquivalentPathAngle', 'normalizePathAngle', 'pruneTrainCarAngleMemory',
    'lightenTrainColor', 'toHex', 'updateTrainCarObject', 'steerBogie'])
const computedNames = new Set(['trainFormationLengths', 'trainMotionByRun', 'trainClearanceEndByRun', 'trainPlaybackEndSeconds'])
const selectedSource = ast.statements.filter(node =>
    ts.isFunctionDeclaration(node) && functionNames.has(node.name?.text)
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => computedNames.has(declaration.name.getText(ast)))
    || ts.isExpressionStatement(node) && node.getText(ast).startsWith('watch([() => props.runs, trainPlaybackEndSeconds],')
).map(node => node.getText(ast)).join('\n')

function line(from, to) {
    const points = [{ x: from, y: 0 }, { x: to, y: 0 }]
    const length = Math.abs(to - from)
    return { points, totalLength: length, segments: [{ from: points[0], to: points[1], length,
        startDistance: 0, angle: to > from ? 0 : 180 }] }
}
function run(key, from, to, startSeconds, endSeconds) {
    return { key, train: { id: 'train', trainNumber: 'G1', trainType: 'CR400AF' },
        route: { type: 'Pass' }, path: line(from, to), startSeconds, endSeconds,
        lockSeconds: 0, usesPlanTime: true, color: '#ff0000' }
}
const near = (actual, expected, message = '') => assert.ok(Math.abs(actual - expected) < 0.00001, `${message}: ${actual} != ${expected}`)

function fixture(t, runs) {
    const sizing = getEmuConsistSizing(2, 1000, 8, getRollingStockDimensions('CR400AF'))
    const routeRuns = ref(runs)
    const trainConsistByRun = ref(new Map(runs.map(run => [run.key, { modelId: 'CR400AF', carCount: 8, sizing }])))
    const events = []
    const bindings = {
        computed, watch, THREE, routeRuns, trainConsistByRun, props: { get runs() { return routeRuns.value } },
        getTrainMotionClearanceEndSeconds, buildTrainMotionProfiles, sampleTrainMotion, selectTrainMotionRuns,
        playheadSeconds: ref(0), isAllTrainPlayback: ref(false), trainCarAngleMemory: new Map(),
        getRollingStockBogieOffsets, getRailwayDimensions, getWorldTrackGauge: () => 1,
        emit: (...event) => events.push(event),
    }
    const scope = effectScope()
    t.after(() => scope.stop())
    const state = scope.run(() => new Function(...Object.keys(bindings),
        ts.transpile(selectedSource, { target: ts.ScriptTarget.ESNext })
        + '; return { buildSimulationTrainCars, updateTrainCarObject, trainClearanceEndByRun, trainPlaybackEndSeconds }')(...Object.values(bindings)))
    return { ...state, events, sizing, trainConsistByRun, routeRuns }
}

test('3D planned trains remain visible after head exit until their actual model tail clears', t => {
    const f = fixture(t, [run('right', 0, 1000, 0, 100)])
    near(f.sizing.totalLength, 750)
    near(f.trainClearanceEndByRun.value.get('right'), 175)
    assert.deepEqual(f.events[0], ['playbackEndSeconds', 175])
    const atHeadExit = f.buildSimulationTrainCars(100)
    assert.equal(atHeadExit.length, 8)
    near(atHeadExit[0].x + atHeadExit[0].length / 2, 1000, 'Head exits at the plan end')
    near(atHeadExit.at(-1).x - atHeadExit.at(-1).length / 2, 250, 'The trailing cars are still on the route')
    const later = f.buildSimulationTrainCars(125)
    near(later[0].x - atHeadExit[0].x, 250, 'The complete consist keeps moving')
    const almostClear = f.buildSimulationTrainCars(174.999)
    assert.equal(almostClear.length, 8)
    assert.ok(almostClear.at(-1).x - almostClear.at(-1).length / 2 < 1000)
    assert.deepEqual(f.buildSimulationTrainCars(175), [])
    assert.deepEqual(f.buildSimulationTrainCars(-0.001), [])
})

test('3D uses the same saved traction curve for movement and full model tail clearance', t => {
    const movement = run('accelerating', 0, 1000, 0, 100)
    movement.tractionMotion = createSimulationTractionMotion([
        { timeS: 0, positionM: 0, speedKmh: 0 },
        { timeS: 10, positionM: 100, speedKmh: 72 },
        { timeS: 20, positionM: 400, speedKmh: 144 },
    ], 0, 100)
    const f = fixture(t, [movement])
    const atQuarter = f.buildSimulationTrainCars(25)
    near(atQuarter[0].x + atQuarter[0].length / 2, 62.5)
    const atExit = f.buildSimulationTrainCars(100)
    near(atExit[0].x + atExit[0].length / 2, 1000)
    const afterExit = f.buildSimulationTrainCars(110)
    near(afterExit[0].x + afterExit[0].length / 2, 1210)
    const clearance = Math.sqrt(175) * 10 // 750 drawing units = 75 m of the saved profile.
    near(f.trainClearanceEndByRun.value.get('accelerating'), clearance)
    assert.deepEqual(f.events[0], ['playbackEndSeconds', f.trainPlaybackEndSeconds.value])
    assert.equal(f.buildSimulationTrainCars(clearance - 0.001).length, 8)
    assert.deepEqual(f.buildSimulationTrainCars(f.trainPlaybackEndSeconds.value), [])
})

test('3D playback duration follows model formation changes and emits the current clearance end', async t => {
    const f = fixture(t, [run('right', 0, 1000, 0, 100)])
    const smaller = getEmuConsistSizing(2, 500, 8, getRollingStockDimensions('CR400AF'))
    f.trainConsistByRun.value = new Map([['right', { modelId: 'CR400AF', carCount: 8, sizing: smaller }]])
    await nextTick()
    near(f.trainPlaybackEndSeconds.value, 137.5)
    assert.deepEqual(f.events.at(-1), ['playbackEndSeconds', 137.5])
    const previousCount = f.events.length
    f.routeRuns.value = f.routeRuns.value.map(run => ({ ...run }))
    await nextTick()
    assert.equal(f.events.length, previousCount + 1, 'New run data must emit even when its numeric clearance end is unchanged')
    assert.deepEqual(f.events.at(-1), ['playbackEndSeconds', 137.5])
})

test('the operating head moves to the other physical cab on a reversed planned route', t => {
    const f = fixture(t, [run('right', 0, 1000, 0, 100), run('left', 1000, 0, 200, 300)])
    for (const [time, direction] of [[40, 1], [100, 1], [240, -1], [300, -1], [340, -1]]) {
        const cars = f.buildSimulationTrainCars(time)
        assert.equal(cars.length, 8)
        assert.equal(cars[0].role, 'head')
        assert.equal(cars.at(-1).role, 'tail')
        const head = cars.find(car => car.isLeading)
        const rear = cars[direction > 0 ? cars.length - 1 : 0]
        assert.equal(head.carIndex, direction > 0 ? 0 : cars.length - 1)
        assert.ok((head.x - rear.x) * direction > 0, 'The operating head must be ahead in route direction')
        const entry = {
            group: new THREE.Group(), model: new THREE.Group(),
            label: new THREE.Object3D(), labelElement: { textContent: '', style: {} },
        }
        entry.cabLights = createTrainCabLights(entry.model)
        entry.group.add(entry.model)
        f.updateTrainCarObject(entry, head, {
            mapLength: value => value, mapPoint: point => new THREE.Vector3(point.x, 0, point.y),
        })
        entry.group.updateMatrixWorld(true)
        // The original tail cab points along local -X. Its body need not turn around.
        const nose = entry.model.localToWorld(new THREE.Vector3(head.role === 'tail' ? -0.5 : 0.5, 0, 0))
        assert.ok((nose.x - head.x) * direction > 0, 'The visible operating cab faces the travel direction')
        near(nose.z, head.y)
    }
})

test('station reversals retain every physical carriage pose while moving the train label to the former tail', t => {
    const arrival = run('arrival', 0, 1000, 0, 100)
    arrival.route.type = 'Arr'
    const dwelling = run('dwelling', 800, 1000, 100, 200)
    dwelling.route.type = 'Dw'
    const departure = run('departure', 800, 0, 200, 300)
    departure.route.type = 'Dep'
    const f = fixture(t, [arrival, dwelling, departure])
    const sizing = { totalLength: 200, carLength: 80, carPitch: 120, carWidth: 12, carHeight: 15, longitudinalUnitsPerMeter: 80 / 25 }
    f.trainConsistByRun.value = new Map([arrival, dwelling, departure].map(run => [run.key, { modelId: 'CR400AF', carCount: 2, sizing }]))
    const before = f.buildSimulationTrainCars(199.999)
    const after = f.buildSimulationTrainCars(200)
    for (let index = 0; index < 2; index++) {
        assert.equal(after[index].key, before[index].key)
        assert.equal(after[index].role, before[index].role)
        near(after[index].x, before[index].x)
        near(after[index].y, before[index].y)
        near(after[index].angle, before[index].angle)
    }
    assert.deepEqual(before.map(car => car.label), ['G1', ''])
    assert.deepEqual(after.map(car => car.label), ['', 'G1'])
    assert.deepEqual(after.map(car => car.isLeading), [false, true])
    const moving = f.buildSimulationTrainCars(201)
    assert.ok(moving.every((car, index) => car.x < after[index].x))
})

test('cab lamp switching isolates shared templates and disposes only owned materials', () => {
    const source = new THREE.MeshStandardMaterial({ color: 0xfff4d3, emissive: 0xffdb95 })
    const template = new THREE.Group()
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), source)
    lamp.name = 'emu-lamp'
    template.add(lamp)
    const first = template.clone(true), second = template.clone(true)
    const firstLights = createTrainCabLights(first), secondLights = createTrainCabLights(second)
    const firstMaterial = first.children[0].material, secondMaterial = second.children[0].material
    let disposed = 0, templateDisposals = 0
    firstMaterial.addEventListener('dispose', () => disposed++)
    secondMaterial.addEventListener('dispose', () => disposed++)
    source.addEventListener('dispose', () => templateDisposals++)
    firstLights.update(false, true)
    secondLights.update(true, false)
    assert.equal(firstMaterial.color.getHex(), 0xf74c48)
    assert.equal(secondMaterial.color.getHex(), 0xfff4d3)
    assert.equal(source.color.getHex(), 0xfff4d3)
    firstLights.update(true, false)
    assert.equal(firstMaterial.color.getHex(), 0xfff4d3)
    firstLights.dispose(); secondLights.dispose()
    assert.equal(disposed, 2)
    assert.equal(templateDisposals, 0)
    assert.equal(first.children[0].material, source)
    lamp.geometry.dispose(); source.dispose()
})

test('single-car locomotive swaps front and rear cab lamps without turning its physical model', () => {
    const model = new THREE.Group()
    for (const name of ['loco-lamp', 'loco-tailLamp']) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial())
        mesh.name = name
        model.add(mesh)
    }
    const lamps = createTrainCabLights(model)
    lamps.update(true, false)
    assert.deepEqual(model.children.map(mesh => mesh.material.color.getHex()), [0xfff4d3, 0xf74c48])
    lamps.update(true, true)
    assert.deepEqual(model.children.map(mesh => mesh.material.color.getHex()), [0xf74c48, 0xfff4d3])
    near(model.rotation.y, 0)
    lamps.dispose()
    for (const mesh of model.children) { mesh.geometry.dispose(); mesh.material.dispose() }
})
