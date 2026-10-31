import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { computed, ref, shallowRef } from 'vue'
import { createTrackOccupancyTimeline } from './trackOccupancy.ts'
import { getRouteRunPhase } from './simulationRouteActivity.ts'
import { isDwellingRoute } from './simulationDwelling.ts'
import { buildPlanarTrainScene, samplePlanarTrainScene } from './simulationTrainMotion.ts'
import { createSimulationTractionMotion } from './simulationTractionMotion.ts'

// Exercise the component's data wiring as well as its time conversion functions.
const source = parse(readFileSync(new URL('./OperationSimulation.vue', import.meta.url), 'utf8')).descriptor.scriptSetup.content
const ast = ts.createSourceFile('OperationSimulation.ts', source, ts.ScriptTarget.Latest, true)
const names = new Set(['buildRouteRuns', 'getRouteOccupationWindowSeconds', 'getValidCellOccupations',
    'getFallbackRouteDurationSeconds', 'parseOperationPlanSeconds', 'formatClockSeconds',
    'routeRuns', 'simulationDurationSeconds', 'timelineOriginSeconds', 'trackOccupancyTimeline', 'highlightedRoutes',
    'planarTrainScene', 'handleTrainClearance3D'])
const extracted = ast.statements.filter(node => names.has(node.name?.text)
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => names.has(declaration.name.getText(ast))))
    .map(node => node.getText(ast)).join('\n')
const code = ts.transpile(extracted, { target: ts.ScriptTarget.ESNext })

function setup(movements, all = false, traction = new Map()) {
    const bindings = {
        computed, ref, createTrackOccupancyTimeline, isDwellingRoute, buildPlanarTrainScene,
        getPlaybackRunSources: () => movements.map((movement, sourceIndex) => ({
            movement, sourceIndex, train: { id: movement.trainID || 'T', name: 'Train' },
        })),
        getMovementRouteID: movement => movement.route || 'R',
        stationRouteMap: { value: new Map([['R', { id: 'R', type: 'Arrival' }]]) },
        buildRouteGeometry: () => {
            const from = { x: 0, y: 0 }, to = { x: 1200, y: 0 }
            return { path: { points: [from, to], totalLength: 1200,
                segments: [{ from, to, startDistance: 0, length: 1200, angle: 0 }] },
                nodeIds: ['N1', 'N2', 'N3'], linkIds: ['L1', 'L2'] }
        },
        isAllTrainPlayback: ref(all), syntheticRouteGapSeconds: 1.2, routeLockMinSeconds: 1.2, routeLockMaxSeconds: 8,
        getStationRouteHighlightColor: () => '#2563eb', formatTrainLabel: train => train.id,
        layoutCells: ref([{ id: 'A', linkIDList: 'L1' }, { id: 'B', linkIDList: 'L2,branch' }]),
        playheadSeconds: ref(0),
        layoutViewportState: ref({ minX: 0, minY: 0, scaleX: 1, scaleY: 1 }),
        show3D: ref(false), trainClearance3D: shallowRef(null),
        tractionProfiles: shallowRef(traction),
    }
    const result = new Function(...Object.keys(bindings), `${code}\nreturn { ${[...names].join(', ')} }`)(...Object.values(bindings))
    return { ...result, playhead: bindings.playheadSeconds, show3D: bindings.show3D, trainClearance3D: bindings.trainClearance3D,
        tractionProfiles: bindings.tractionProfiles }
}
const movement = overrides => ({ movementID: 'M', earliestStartTime: '00:01:40', latestEndTime: '00:03:20', minDuration: 300,
    cellOccupations: [{ cellID: 'A', startSeconds: 80, endSeconds: 130 }, { cellID: 'B', startSeconds: 120, endSeconds: 220 }], ...overrides })

test('the simulation component passes saved traction to both renderers without changing plan or circuit times', () => {
    const traction = createSimulationTractionMotion([
        { positionM: 0, timeS: 18, speedKmh: 0 },
        { positionM: 25, timeS: 23, speedKmh: 36 },
        { positionM: 100, timeS: 28, speedKmh: 72 },
    ], 0, 100)
    const state = setup([movement()], false, new Map([['R', traction]]))
    const run = state.routeRuns.value[0]
    assert.equal(run.tractionMotion, traction, 'the shared RouteRun supplies the same curve to 3D')
    assert.deepEqual([run.startSeconds, run.endSeconds], [20, 120])
    const nose = () => {
        const car = samplePlanarTrainScene(state.planarTrainScene.value, 70, true).find(car => car.isLeading)
        return car.x + car.length / 2
    }
    assert.equal(nose(), 300)
    assert.deepEqual([...state.trackOccupancyTimeline.value.sample(70).keys()].sort(), ['L2'])
    state.tractionProfiles.value = new Map()
    assert.equal(nose(), 600, 'a missing curve restores uniform motion on the same plan')
    assert.deepEqual([state.routeRuns.value[0].startSeconds, state.routeRuns.value[0].endSeconds], [20, 120])
})

test('planned head movement stays at 100–200 while cell occupancy spans 80–220', () => {
    for (const all of [false, true]) {
        const state = setup([movement()], all)
        const run = state.routeRuns.value[0]
        assert.equal(run.absoluteStartSeconds, 100)
        assert.equal(run.absoluteEndSeconds, 200)
        assert.equal(run.startSeconds, 20)
        assert.equal(run.endSeconds, 120)
        assert.equal(run.lockSeconds, 0)
        assert.equal(getRouteRunPhase(run, 20), 'moving')
        assert.equal(state.timelineOriginSeconds.value, 80)
        assert.equal(state.simulationDurationSeconds.value, 145)
    }
})

test('2D and 3D sample the same cell times, including independent release after head departure', () => {
    const state = setup([movement()])
    const expected = [[0, ['L1']], [40, ['L1', 'L2']], [50, ['L2']], [120, ['L2']], [140, []], [0, ['L1']]]
    for (const [seconds, links] of expected) {
        state.playhead.value = seconds
        assert.deepEqual([...state.trackOccupancyTimeline.value.sample(seconds).keys()].sort(), links)
        assert.deepEqual(state.highlightedRoutes.value.flatMap(group => group.linkIds).sort(), links)
        assert.ok(state.highlightedRoutes.value.every(group => group.nodeIds.length === 0 && !group.arrowVisible))
    }
})

test('zero and reversed cell intervals do not light up or extend the simulation', () => {
    const state = setup([movement({ cellOccupations: [
        { cellID: 'A', startSeconds: -100, endSeconds: -200 },
        { cellID: 'B', startSeconds: 500, endSeconds: 500 },
    ] })])
    assert.equal(state.timelineOriginSeconds.value, 100)
    assert.equal(state.simulationDurationSeconds.value, 125)
    for (const seconds of [0, 50, 100]) assert.equal(state.trackOccupancyTimeline.value.sample(seconds).size, 0)
})

test('zero start, short and instantaneous plan times are not inflated to minimum duration', () => {
    for (const end of ['00:00:00', '00:00:01.5']) {
        const state = setup([movement({ earliestStartTime: '00:00:00', latestEndTime: end, cellOccupations: [] })])
        const run = state.routeRuns.value[0]
        assert.equal(run.absoluteStartSeconds, 0)
        assert.equal(run.absoluteEndSeconds, end.endsWith('1.5') ? 1.5 : 0)
        assert.equal(run.usesPlanTime, true)
    }
})

test('midnight preoccupation and signed day clocks remain aligned to absolute seconds', () => {
    const state = setup([movement({ earliestStartTime: '00:00:00', latestEndTime: '00:00:20',
        cellOccupations: [{ cellID: 'A', startSeconds: -30, endSeconds: 25 }] })])
    assert.equal(state.timelineOriginSeconds.value, -30)
    assert.equal(state.routeRuns.value[0].startSeconds, 30)
    assert.equal(state.simulationDurationSeconds.value, 55)
    assert.equal(state.formatClockSeconds(-30), 'D-1 23:59:30')
    assert.equal(state.formatClockSeconds(0), '00:00:00')
    assert.equal(state.parseOperationPlanSeconds('D-1 23:59:30'), -30)
    const overnight = setup([movement({ earliestStartTime: '23:59:50', latestEndTime: 'D+1 00:00:10', cellOccupations: [] })])
    assert.equal(overnight.routeRuns.value[0].endSeconds, 20)
    assert.equal(overnight.formatClockSeconds(86410), 'D+1 00:00:10')
})

test('unplanned single-train previews keep their synthetic duration', () => {
    const state = setup([movement({ earliestStartTime: '', latestEndTime: '', cellOccupations: [] })])
    assert.equal(state.routeRuns.value[0].usesPlanTime, false)
    assert.equal(state.routeRuns.value[0].endSeconds, 300)
})

test('incomplete movements never force correctly timed movements onto a synthetic clock', () => {
    for (const all of [false, true]) {
        const state = setup([movement(), movement({ movementID: 'missing-time', earliestStartTime: '', latestEndTime: '' })], all)
        assert.equal(state.routeRuns.value.length, 1)
        assert.equal(state.routeRuns.value[0].usesPlanTime, true)
        assert.equal(state.routeRuns.value[0].absoluteStartSeconds, 100)
        assert.equal(state.routeRuns.value[0].absoluteEndSeconds, 200)
    }
})

test('playback continues to tail clearance without extending planned movement or circuit occupation', () => {
    const state = setup([movement()])
    assert.equal(state.routeRuns.value[0].endSeconds, 120)
    assert.equal(state.simulationDurationSeconds.value, 145)
    for (const second of [120, 130, 144.99]) {
        assert.equal(samplePlanarTrainScene(state.planarTrainScene.value, second, true).length, 8)
    }
    assert.equal(state.trackOccupancyTimeline.value.sample(140).size, 0)
    assert.equal(samplePlanarTrainScene(state.planarTrainScene.value, 145, true).length, 0)
    state.show3D.value = true
    state.handleTrainClearance3D(160)
    assert.equal(state.simulationDurationSeconds.value, 160)
    state.show3D.value = false
    assert.equal(state.simulationDurationSeconds.value, 145)
    state.show3D.value = true
    state.trainClearance3D.value = { runs: [], endSeconds: 900 }
    assert.equal(state.simulationDurationSeconds.value, 145, 'A previous plan must not extend the current playback')
})
