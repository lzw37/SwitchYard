import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSimulationRouteGeometry } from './simulationRouteGeometry.ts'

const nodes = new Map([
    ['A', { id: 'A', x: 0, y: 0 }], ['B', { id: 'B', x: 100, y: 0 }],
    ['C', { id: 'C', x: 100, y: 100 }], ['D', { id: 'D', x: 200, y: 100 }],
])
const track = (id, fromNodeID, toNodeID) => {
    const from = nodes.get(fromNodeID), to = nodes.get(toNodeID)
    return { id, fromNodeID, toNodeID, x1: from.x, y1: from.y, x2: to.x, y2: to.y }
}
// Link geometry is itself allowed to run opposite to route travel.
const tracks = new Map([
    ['AB', track('AB', 'B', 'A')], ['BC', track('BC', 'B', 'C')], ['CD', track('CD', 'D', 'C')],
])
const route = (overrides = {}) => ({ startNodeID: 'A', endNodeID: 'D', nodeList: 'A,B,C,D', linkList: 'AB,BC,CD', ...overrides })
const geometry = overrides => buildSimulationRouteGeometry(route(overrides), nodes, tracks)
function assertForward(result) {
    assert.deepEqual(result.nodeIds, ['A', 'B', 'C', 'D'])
    assert.deepEqual(result.linkIds, ['AB', 'BC', 'CD'])
    assert.deepEqual(result.path.points.map(point => [point.x, point.y]), [[0, 0], [100, 0], [100, 100], [200, 100]])
    assert.deepEqual(result.path.segments.map(segment => segment.angle), [0, 90, 0])
    assert.equal(result.path.totalLength, 300)
}

test('declared endpoints override reversed node and link list order independently', () => {
    for (const nodeList of ['A,B,C,D', 'D,C,B,A', '["D","C","B","A"]']) {
        for (const linkList of ['AB,BC,CD', 'CD,BC,AB', 'BC,CD,AB']) assertForward(geometry({ nodeList, linkList }))
    }
})

test('link-only and endpoint-only node routes retain every bend in travel order', () => {
    for (const nodeList of ['', 'A,D', 'D,A']) assertForward(geometry({ nodeList, linkList: 'CD->BC->AB' }))
})

test('opposite declared direction reverses both the train path and route transition order', () => {
    const result = geometry({ startNodeID: 'D', endNodeID: 'A' })
    assert.deepEqual(result.nodeIds, ['D', 'C', 'B', 'A'])
    assert.deepEqual(result.linkIds, ['CD', 'BC', 'AB'])
    assert.deepEqual(result.path.segments.map(segment => segment.angle), [180, 270, 180])
    assert.equal(result.path.totalLength, 300)
})

test('node-only routes orient to endpoints and infer unambiguous track connections', () => {
    assertForward(geometry({ nodeList: 'D,C,B,A', linkList: '' }))
    const parallel = new Map([...tracks, ['BC2', track('BC2', 'B', 'C')]])
    const result = buildSimulationRouteGeometry(route({ nodeList: 'D,C,B,A', linkList: '' }), nodes, parallel)
    assert.deepEqual(result.nodeIds, ['A', 'B', 'C', 'D'])
    assert.deepEqual(result.linkIds, [], 'parallel links must not be selected by guesswork')
})

test('an endpoint-only route follows its declared direction without inventing intermediate nodes', () => {
    const result = geometry({ nodeList: '', linkList: '', startNodeID: 'D', endNodeID: 'A' })
    assert.deepEqual(result.nodeIds, ['D', 'A'])
    assert.deepEqual(result.path.points.map(point => [point.x, point.y]), [[200, 100], [0, 0]])
    assert.ok(result.path.segments[0].angle > 180 && result.path.segments[0].angle < 270)
})

test('link coordinates provide endpoints when the layout node table is incomplete', () => {
    const result = buildSimulationRouteGeometry(route({ nodeList: '', linkList: 'CD,BC,AB' }), new Map(), tracks)
    assertForward(result)
})

test('node lists extending beyond the route are trimmed to the declared endpoints', () => {
    const result = geometry({ startNodeID: 'B', endNodeID: 'C', nodeList: 'D,C,B,A', linkList: 'BC' })
    assert.deepEqual(result.nodeIds, ['B', 'C'])
    assert.deepEqual(result.linkIds, ['BC'])
    assert.equal(result.path.totalLength, 100)
    assert.equal(result.path.segments[0].angle, 90)
})

test('direction normalization does not mutate the stored layout or route', () => {
    const source = route({ nodeList: 'D,C,B,A', linkList: 'CD,BC,AB' })
    const before = JSON.stringify([source, [...nodes], [...tracks]])
    const result = buildSimulationRouteGeometry(source, nodes, tracks)
    result.path.points[0].x = 1234
    result.linkIds.reverse()
    assert.equal(JSON.stringify([source, [...nodes], [...tracks]]), before)
})
