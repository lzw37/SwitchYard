import assert from 'node:assert/strict'
import test from 'node:test'
import { analysisRouteTypeLabelKey, buildOperationAnalysisRouteDetails, createOperationAnalysisRouteFilters,
    filterOperationAnalysisOccupationRows, hasOperationAnalysisRouteFilters, matchesOperationAnalysisRoute } from './operationAnalysisRoutes.ts'

test('analysis route details resolve bound ends, node names and IDs without inventing missing metadata', () => {
    const route = { type: ' 接车进路 ', startNodeID: 'n1', endNodeID: 'n2' }
    assert.deepEqual(buildOperationAnalysisRouteDetails(route, { n1: 'Ignored', n2: 'Track 2' }, new Map([['n1', 'West (E1)']])), {
        routeType: 'arrival', startNodeID: 'n1', startNodeName: 'West (E1)', endNodeID: 'n2', endNodeName: 'Track 2 (n2)',
    })
    assert.equal(buildOperationAnalysisRouteDetails(route, {}, new Map()).endNodeName, 'n2')
    assert.deepEqual(buildOperationAnalysisRouteDetails(undefined, {}, new Map()), {
        routeType: '', startNodeID: '', startNodeName: '', endNodeID: '', endNodeName: '',
    })
    assert.equal(analysisRouteTypeLabelKey(' ARR '), 'routeDesign.stationRoute.types.arrival')
    assert.equal(analysisRouteTypeLabelKey('pass'), 'routeDesign.stationRoute.types.through')
    assert.equal(analysisRouteTypeLabelKey('Custom type'), undefined)
})

test('route filters combine dimensions, allow alternatives within selections and search only descriptions', () => {
    const row = { routeID: 'R01', routeName: 'West EXPRESS arrival', routeType: '接车', startNodeID: 'n1', endNodeID: 'n2', startNodeName: 'West', endNodeName: 'Track 2' }
    const filters = { types: ['Departure', 'Arrival'], startNodeIDs: ['n0', 'n1'], endNodeIDs: ['n2'], description: ' express ' }
    assert.equal(matchesOperationAnalysisRoute(row, filters), true)
    for (const change of [{ types: ['Through'] }, { startNodeIDs: ['n2'] }, { endNodeIDs: ['n1'] }, { description: 'R01' }]) {
        assert.equal(matchesOperationAnalysisRoute(row, { ...filters, ...change }), false)
    }
    assert.equal(matchesOperationAnalysisRoute(row, createOperationAnalysisRouteFilters()), true)
    assert.equal(hasOperationAnalysisRouteFilters({ ...createOperationAnalysisRouteFilters(), description: '  ' }), false)
    const other = createOperationAnalysisRouteFilters()
    other.types.push('arrival')
    assert.deepEqual(createOperationAnalysisRouteFilters().types, [])
})

test('occupation filtering keeps matching fixed and nonfixed details and full-plan summaries without mutation', () => {
    const route = (routeID, count) => ({ rowType: 'route', routeID, operationCount: count })
    const fixedTotal = { rowType: 'fixed-total', routeID: '', operationCount: 5 }
    const total = { rowType: 'total', routeID: '', cellDurations: { C1: 1200 } }
    const utilization = { rowType: 'utilization', routeID: '', cellDurations: { C1: 0.5 } }
    const rows = [
        { rowType: 'group', routeID: '', operationCount: 5, children: [route('A', 2), route('B', 3), fixedTotal] },
        { rowType: 'group', routeID: '', operationCount: 8, children: [route('A', 1), route('C', 7)] },
        total, utilization,
    ]
    const original = structuredClone(rows)
    const filtered = filterOperationAnalysisOccupationRows(rows, id => id === 'A')
    assert.deepEqual(filtered[0].children.map(row => row.routeID), ['A', ''])
    assert.deepEqual(filtered[1].children.map(row => row.routeID), ['A'])
    assert.equal(filtered[0].children[1], fixedTotal)
    assert.equal(filtered[2], total)
    assert.equal(filtered[3], utilization)
    assert.deepEqual(rows, original)
    assert.deepEqual(filterOperationAnalysisOccupationRows(rows, () => false), [])
    assert.deepEqual(filterOperationAnalysisOccupationRows(rows, id => id === 'C').map(row => row.rowType), ['group', 'total', 'utilization'])
})

test('legacy flat snapshot rows support filtering and retain their saved summaries', () => {
    const rows = [{ rowType: 'route', routeID: 'A' }, { rowType: 'route', routeID: 'B' }, { rowType: 'total', routeID: '' }]
    assert.deepEqual(filterOperationAnalysisOccupationRows(rows, id => id === 'B'), [rows[1], rows[2]])
    assert.deepEqual(filterOperationAnalysisOccupationRows(rows, () => false), [])
})
