import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { buildPlanarTrainScene, samplePlanarTrainScene } from './simulationTrainMotion.ts'

function loadFunctions(file, names, bindings) {
    const source = parse(readFileSync(new URL(file, import.meta.url), 'utf8')).descriptor.scriptSetup.content
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const body = ast.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text))
        .map(node => node.getText(ast)).join('\n')
    return new Function(...Object.keys(bindings), ts.transpile(body, { target: ts.ScriptTarget.ESNext })
        + `; return { ${names.join(',')} }`)(...Object.values(bindings))
}
function run(key, type, fromX, toX, startSeconds, endSeconds) {
    const from = { x: fromX, y: 0 }, to = { x: toX, y: 0 }
    const length = Math.abs(toX - fromX)
    return { key, train: { id: 'train' }, route: { type }, usesPlanTime: true, lockSeconds: 0, startSeconds, endSeconds,
        path: { points: [from, to], totalLength: length,
            segments: [{ from, to, length, startDistance: 0, angle: toX > fromX ? 0 : 180 }] } }
}
function setup() {
    const scene = buildPlanarTrainScene([
        run('arrival', 'Arr', 1000, 0, 0, 100),
        run('dwelling', 'Dw', 0, 400, 100, 200),
        run('departure', 'Dep', 0, 1000, 200, 300),
    ], { minX: 0, minY: 0, scaleX: 1, scaleY: 1 })
    const time = { value: 150 }
    const { buildSimulationTrainCars } = loadFunctions('./OperationSimulation.vue', ['buildSimulationTrainCars'], {
        samplePlanarTrainScene, planarTrainScene: { value: scene }, playheadSeconds: time,
        isAllTrainPlayback: { value: false }, trainMap: { value: new Map([['train', { trainNumber: 'G101' }]]) },
        getTrainColor: () => '#123456', getContinuousTrainCarAngle: (_key, angle) => angle,
        lightenTrainColor: () => '#abcdef', pruneTrainCarAngleMemory() {},
    })
    return { sample: seconds => { time.value = seconds; return buildSimulationTrainCars() } }
}

test('2D train number and cab marker transfer to the former tail without moving parked cars', () => {
    const scene = setup()
    const parked = scene.sample(150)
    const departing = scene.sample(200)
    assert.equal(parked.find(car => car.label).key, parked[0].key)
    assert.equal(departing.find(car => car.label).key, parked.at(-1).key)
    assert.equal(departing.filter(car => car.label).length, 1)
    assert.equal(departing.at(-1).label, 'G101')
    parked.forEach((car, index) => {
        assert.equal(departing[index].key, car.key)
        assert.ok(Math.abs(departing[index].x - car.x) < 1e-6)
        assert.ok(Math.abs(departing[index].y - car.y) < 1e-6)
        assert.equal(departing[index].angle, car.angle)
    })
    assert.equal(departing.at(-1).headingAngle, 0)
    assert.deepEqual(scene.sample(150), parked, 'Seeking backwards restores the original active cab')
})

test('2D front beam and cab stripe face the new direction while the physical carriage keeps its angle', () => {
    const car = setup().sample(200).find(car => car.label)
    const calls = []
    const ctx = new Proxy({}, { get: (_target, name) => (...args) => calls.push([name, ...args]) })
    const { drawHeadlight, drawCar } = loadFunctions('./components/SimulationTrainOverlay.vue', ['drawHeadlight', 'drawCar'], {
        headlightTexture: {}, headlightHalfSpreadRatio: 0.174,
        scrollLeft: 0, scrollTop: 0, roundedCarPath() {},
    })
    drawHeadlight(ctx, car, 2000, 2000)
    assert.deepEqual(calls.find(call => call[0] === 'rotate'), ['rotate', 0])
    calls.length = 0
    drawCar(ctx, car, 2000, 2000)
    assert.deepEqual(calls.find(call => call[0] === 'rotate'), ['rotate', Math.PI])
    assert.ok(calls.find(call => call[0] === 'moveTo')[1] < 0, 'The active cab is on the physical negative-X end')
})
