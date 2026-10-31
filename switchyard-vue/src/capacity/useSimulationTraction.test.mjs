import assert from 'node:assert/strict'
import test from 'node:test'
import axios from 'axios'
import { effectScope } from 'vue'
import { useSimulationTraction } from './useSimulationTraction.ts'
import { defaultRunOptions, defaultSignalParameters, defaultTrainParameters } from '../traction/tractionCalculation.ts'
import { createDefaultTrainPresetCatalog } from '../traction/trainPresets.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const route = (id, startNodeID, endNodeID, linkList) => ({ id, startNodeID, endNodeID, linkList })
const context = () => ({ instanceID: 'I', stationSchemeID: 'S', routeIDs: ['R', 'D'],
    routes: [route('R', 'A', 'B', 'AB'), route('D', 'B', 'C', 'BC')],
    document: { nodes: [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 100, y: 0 }, { id: 'C', x: 300, y: 0 }],
        tracks: [{ id: 'AB', fromNodeID: 'A', toNodeID: 'B', x1: 0, y1: 0, x2: 100, y2: 0 },
            { id: 'BC', fromNodeID: 'B', toNodeID: 'C', x1: 100, y1: 0, x2: 300, y2: 0 }] } })
const row = (id, routeId = 'R', continuationId = '', extra = {}) => ({ id, routeId, continuationId,
    revision: 1, isCurrent: true, isSelected: false, savedAtUtc: '2026-10-31T00:00:00Z', ...extra })
const catalog = { selectedId: 'selected', sets: [{ id: 'selected', name: 'Selected', revision: 1 }, { id: 'other', name: 'Other', revision: 1 }] }
const snapshot = (routeId = 'R', continuationId = '', length = 100) => ({
    revision: 1, currentWorkspaceRevision: 1, isCurrent: true, savedAtUtc: '2026-10-31T00:00:00Z',
    selectedRouteId: routeId, continuationId,
    request: { profile: { lengthM: length, segments: [
        { startM: 0, endM: 50, speedLimitKmh: 80 }, { startM: 50, endM: 100, speedLimitKmh: 70 },
        ...(length > 100 ? [{ startM: 100, endM: 150, speedLimitKmh: 60 }, { startM: 150, endM: length, speedLimitKmh: 80 }] : []),
    ], joints: [], cells: [] }, train: defaultTrainParameters(), signal: defaultSignalParameters(), options: defaultRunOptions('through') },
    result: { engine: 'SwitchYard.SpeedProfile', mode: 'through', lengthM: length + 200, trainLengthM: 200,
        approachDistanceM: 100, departureSectionLengthM: 100, durationS: (length + 200) / 10,
        runningTimeS: (length + 200) / 10, dwellTimeS: 0, motionStartS: 18, totalTimeS: 18 + (length + 200) / 10, maxSpeedKmh: 36,
        samples: [...new Set([0, 100, 200, length + 100, length + 200])].sort((a, b) => a - b)
            .map(positionM => ({ positionM, timeS: 18 + positionM / 10, speedKmh: 36, limitKmh: 80 })),
        jointTimes: [], cellOccupancies: [], warnings: [] },
})
const workspace = () => ({ revision: 1, catalog: createDefaultTrainPresetCatalog(), settings: {
    selectedRouteId: 'R', continuationId: 'D', distanceMode: 'manual', metersPerUnit: 1, defaultLimit: 80,
    signal: defaultSignalParameters(), run: defaultRunOptions('through'),
}, speedLimitPoints: [], overrides: [] })

function setup(t, { rows = [row('single')], saved = { single: snapshot() }, source = context(), work = workspace() } = {}) {
    const calls = []
    t.mock.method(axios, 'get', async (url, { params }) => {
        calls.push({ url, params })
        if (url.endsWith('/sets')) return { data: catalog }
        if (url.endsWith('/routes')) return { data: rows }
        if (url.endsWith('/calculation')) {
            const data = saved[params.routeCaseID]
            if (data instanceof Error) throw data
            return data ? { data } : { status: 204 }
        }
        return work ? { data: work } : { status: 204 }
    })
    for (const method of ['post', 'put', 'delete']) t.mock.method(axios, method, () => assert.fail('Simulation only reads traction snapshots'))
    const scope = effectScope()
    const state = scope.run(() => useSimulationTraction(() => source))
    t.after(() => scope.stop())
    return { state, source, calls, scope }
}

test('simulation reads the selected set once and keeps missing routes at uniform-speed fallback', async t => {
    const { state, calls } = setup(t)
    await state.reload()
    assert.equal(state.profiles.value.size, 1)
    assert.deepEqual([state.profiles.value.get('R').startPositionM, state.profiles.value.get('R').endPositionM], [100, 200])
    assert.equal(state.profiles.value.has('D'), false)
    assert.equal(state.error.value, null)
    assert.deepEqual(calls.map(call => call.params), [
        { instanceID: 'I', stationSchemeID: 'S' },
        { instanceID: 'I', stationSchemeID: 'S', calculationSetID: 'selected' },
        { instanceID: 'I', stationSchemeID: 'S', calculationSetID: 'selected', routeCaseID: 'single' },
    ])
})

test('standalone snapshots take precedence, including saved results awaiting recalculation', async t => {
    const old = { ...snapshot(), isCurrent: false }
    const { state, calls } = setup(t, { source: { ...context(), routeIDs: ['R'] },
        rows: [row('combined', 'R', 'D'), row('single', 'R', '', { isCurrent: false })], saved: { single: old, combined: snapshot('R', 'D', 300) } })
    await state.reload()
    assert.equal(state.profiles.value.get('R').endPositionM, 200)
    assert.equal(calls.filter(call => call.url.endsWith('/calculation')).length, 1)
    assert.equal(calls.at(-1).params.routeCaseID, 'single')
})

test('combined results split by physical route links despite speed-limit segment splits, and share one read', async t => {
    const saved = snapshot('R', 'D', 300)
    delete saved.result.approachDistanceM // Older saved results infer the approach from the saved full length.
    const { state, calls } = setup(t, { rows: [row('single'), row('combined', 'R', 'D')], saved: { combined: saved } })
    await state.reload()
    const primary = state.profiles.value.get('R'), continuation = state.profiles.value.get('D')
    assert.deepEqual([primary.startPositionM, primary.endPositionM, primary.startTimeS, primary.endTimeS], [100, 200, 28, 38])
    assert.deepEqual([continuation.startPositionM, continuation.endPositionM, continuation.startTimeS, continuation.endTimeS], [200, 400, 38, 58])
    assert.equal(continuation.samples.at(-1).positionM, 500, 'the departure extension remains available for tail clearance')
    assert.equal(calls.filter(call => call.url.endsWith('/calculation') && call.params.routeCaseID === 'combined').length, 1)
})

test('incompatible combined geometry and invalid saved samples fall back without inventing curves', async t => {
    const source = context()
    source.document.tracks[1].x2 = 400
    source.document.nodes[2].x = 400
    const { state } = setup(t, { source, rows: [row('combined', 'R', 'D')], saved: { combined: snapshot('R', 'D', 300) } })
    await state.reload()
    assert.equal(state.profiles.value.size, 0)
    const invalid = snapshot()
    invalid.result.samples[1].timeS = NaN
    t.mock.method(axios, 'get', async url => ({ data: url.endsWith('/sets') ? catalog : url.endsWith('/routes') ? [row('single')] : invalid }))
    await state.reload()
    assert.equal(state.profiles.value.size, 0)
})

test('a failed route read preserves another route result and reports partial failure', async t => {
    const { state } = setup(t, { rows: [row('bad'), row('good', 'D')], saved: { bad: new Error('Read failed'), good: snapshot('D') } })
    await state.reload()
    assert.equal(state.profiles.value.has('R'), false)
    assert.equal(state.profiles.value.has('D'), true)
    assert.equal(state.error.value.message, 'Read failed')
    assert.equal(state.loading.value, false)
})

test('combined results reject changed route boundaries even when their total length is unchanged', async t => {
    const source = context()
    source.document.nodes[1].x = 200
    source.document.tracks[0].x2 = 200
    source.document.tracks[1].x1 = 200
    const { state } = setup(t, { source, rows: [row('combined', 'R', 'D')], saved: { combined: snapshot('R', 'D', 300) } })
    await state.reload()
    assert.equal(state.profiles.value.size, 0, 'a 100 + 200 metre result cannot be split at the new 200 + 100 metre boundary')
})

test('shared equipment chainage rejects a moved boundary that happens to match an old speed anchor', async t => {
    const source = context()
    source.document.nodes[1].x = 200
    source.document.tracks[0].x2 = 200
    source.document.tracks[1].x1 = 200
    source.document.signals = [{ id: 'boundary-signal', bindingNodeID: 'B' }]
    const saved = snapshot('R', 'D', 300)
    saved.request.profile.segments.splice(3, 1,
        { startM: 150, endM: 200, speedLimitKmh: 80 }, { startM: 200, endM: 300, speedLimitKmh: 60 })
    saved.request.profile.devices = [{ id: 'boundary-signal', type: 'signal', label: 'Boundary', positionM: 100 }]
    const { state } = setup(t, { source, rows: [row('combined', 'R', 'D')], saved: { combined: saved } })
    await state.reload()
    assert.equal(state.profiles.value.size, 0)
})

test('a mismatched route snapshot is never applied', async t => {
    const { state } = setup(t, { saved: { single: snapshot('wrong-route') } })
    await state.reload()
    assert.equal(state.profiles.value.size, 0)
    assert.match(state.error.value.message, /another route/)
})

test('scope changes and disposal invalidate late reads without issuing further requests', async t => {
    const { state, calls, source, scope } = setup(t)
    const normalGet = axios.get
    let finishOld
    t.mock.method(axios, 'get', (url, config) => config.params.stationSchemeID === 'S' && url.endsWith('/calculation')
        ? new Promise(resolve => { finishOld = resolve }) : normalGet(url, config))
    const pending = state.reload()
    await tick()
    source.stationSchemeID = 'new-station'
    await state.reload()
    finishOld({ data: snapshot('wrong-route') })
    await pending
    assert.equal(state.profiles.value.has('R'), true)
    assert.equal(state.error.value, null)
    assert.equal(calls.at(-1).params.stationSchemeID, 'new-station')
    source.stationSchemeID = 'S'
    const disposed = state.reload()
    await tick()
    scope.stop()
    finishOld({ data: snapshot() })
    await disposed
    assert.equal(state.profiles.value.size, 0)
    assert.equal(state.loading.value, false)
})
