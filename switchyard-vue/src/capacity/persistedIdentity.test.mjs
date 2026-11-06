import test from 'node:test'
import assert from 'node:assert/strict'
import { savedSelectionID, sameSolveInputIdentities, validSavedTrainIdentities } from './persistedIdentity.ts'

test('save acknowledgements move selections from temporary IDs to returned IDs without guessing a missing item', () => {
    assert.equal(savedSelectionID(['draft-a', 'draft-b'], ['8001', '8002'], 'draft-b'), '8002')
    assert.equal(savedSelectionID(['8001', 'draft-b'], ['8001', '8002'], '8001'), '8001')
    assert.equal(savedSelectionID(['draft-a', 'draft-b'], ['8001'], 'draft-b'), '')
    assert.equal(savedSelectionID(['draft-a'], ['8001'], 'removed'), '')
})

test('chart-created trains accept returned IDs and require complete, unique movements in the same scope', () => {
    const scope = { instanceID: '7000', stationSchemeID: '7001', operationPlanID: '7002' }
    const train = { ...scope, id: '8000' }
    const movements = ['8001', '8002'].map(movementID => ({ ...scope, trainID: train.id, movementID }))
    assert.equal(validSavedTrainIdentities(scope, train, movements, 2), true)
    assert.equal(validSavedTrainIdentities(scope, { ...train, id: '' }, movements, 2), false)
    assert.equal(validSavedTrainIdentities(scope, train, movements.slice(0, 1), 2), false)
    assert.equal(validSavedTrainIdentities(scope, train, [movements[0], movements[0]], 2), false)
    for (const patch of [{ trainID: 'draft-train' }, { instanceID: 'foreign' }, { stationSchemeID: 'foreign' },
        { operationPlanID: 'foreign' }, { movementID: '' }]) {
        assert.equal(validSavedTrainIdentities(scope, train, [movements[0], { ...movements[1], ...patch }], 2), false)
    }
    assert.equal(validSavedTrainIdentities(scope, train, [movements[0], null], 2), false)
})

const input = () => ({ instanceId: '8000', stationSchemeId: '8001', operationPlanId: '8002', horizonSeconds: 86400,
    routes: [{ id: '8003', cellIds: ['8004'], tags: ['passenger'] }],
    operationProcesses: [{ id: '8005', activities: [{ id: '8006', startEvent: '8007', endEvent: '8008',
        routeList: ['8003'], selectedRoute: null, minDuration: 5, maxDuration: 10 }],
        events: [{ id: '8007', nodeList: ['8009'], anchorList: ['8010'] }] }],
    stationLayout: { calculationParameterSets: { sets: [{ id: '8011', name: 'Default' }],
        routeOccupations: { '8011': [{ routeId: '8003', cellId: '8004', startOccupationShift: 0, endOccupationShift: 60 }] } } },
    trains: [{ id: '8012', movements: [{ id: '8013', originalStartSeconds: 10,
        startLocationsByRoute: { '8003': [{ nodeId: '8009', anchorId: null, dwellingRouteId: null }] } }] }],
})

test('raw solver JSON preserves identities while allowing timing, names, tags and formatting changes', () => {
    const before = input(), after = structuredClone(before)
    after.horizonSeconds = 172800
    after.operationProcesses[0].activities[0].minDuration = 8
    after.stationLayout.calculationParameterSets.sets[0].name = 'Changed name'
    after.stationLayout.calculationParameterSets.routeOccupations['8011'][0].endOccupationShift = 120
    after.trains[0].movements[0].originalStartSeconds = 20
    after.routes[0].tags.push('freight')
    assert.equal(sameSolveInputIdentities(before, after), true)
    assert.equal(sameSolveInputIdentities(before, Object.fromEntries(Object.entries(before).reverse())), true)
})

test('raw solver JSON rejects creating, replacing or dropping entity IDs and references including dictionary keys', () => {
    const edits = [
        value => { value.instanceId = 'arbitrary' },
        value => { value.routes[0].id = '9000' },
        value => { delete value.trains[0].id },
        value => { value.routes.push({ id: 'manual', cellIds: [], tags: [] }) },
        value => { value.operationProcesses[0].activities[0].startEvent = 'different' },
        value => { value.operationProcesses[0].activities[0].routeList = ['different'] },
        value => { value.operationProcesses[0].activities[0].selectedRoute = '8003' },
        value => { value.operationProcesses[0].events[0].anchorList = [] },
        value => { const rows = value.stationLayout.calculationParameterSets.routeOccupations; rows.manual = rows['8011']; delete rows['8011'] },
        value => { value.trains[0].movements[0].startLocationsByRoute['8003'][0].nodeId = 'manual' },
        value => { value.trains[0].movements[0].startLocationsByRoute = { manual: [] } },
    ]
    for (const edit of edits) {
        const before = input(), after = structuredClone(before)
        edit(after)
        assert.equal(sameSolveInputIdentities(before, after), false, edit.toString())
    }
    assert.equal(sameSolveInputIdentities(null, input()), false)
})

test('process snapshot maps protect activity, movement and event identities while allowing event time changes', () => {
    const before = { activityMovementMap: { activity: 'movement' }, eventTimes: { event: 30 }, selectedRouteIDs: { activity: 'route' } }
    assert.equal(sameSolveInputIdentities(before, { ...before, eventTimes: { event: 45 } }), true)
    for (const changes of [
        { activityMovementMap: { changed: 'movement' } },
        { activityMovementMap: { activity: 'changed' } },
        { eventTimes: { changed: 30 } },
        { eventTimes: {} },
        { selectedRouteIDs: { changed: 'route' } },
        { selectedRouteIDs: { activity: 'changed' } },
    ]) assert.equal(sameSolveInputIdentities(before, { ...before, ...changes }), false)
})
