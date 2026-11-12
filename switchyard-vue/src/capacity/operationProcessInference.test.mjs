import assert from 'node:assert/strict'
import test from 'node:test'
import { inferPrecedenceIsExact, propagatePrecedenceAnchors, isActivityRouteFeasible } from './operationProcessInference.ts'

function fixture() {
    const activity = { id: 'move', type: 'Arrival', startEvent: 's', endEvent: 'e', routeList: [] }
    const template = { activities: [activity], events: ['s', 'e', 'd1', 'd2'].map(id => ({ id, nodeID: null, anchorList: [], selectedAnchor: null })),
        anchors: [{ id: 'a', routeIDs: ['D1', 'D2'] }, { id: 'b', routeIDs: ['D2'] }], routeAnchors: [] }
    const catalog = { nodes: [], routes: [
        { id: 'D1', type: 'Dwelling', startNodeID: 'n1', endNodeID: 'n2' },
        { id: 'D2', type: 'Dwelling', startNodeID: 'n3', endNodeID: 'n4' },
        { id: 'R1', type: 'Arrival', startNodeID: 'n1', endNodeID: 'n2' },
        { id: 'R2', type: 'Arrival', startNodeID: 'n1', endNodeID: 'n3' },
        { id: 'R3', type: 'Departure', startNodeID: 'n1', endNodeID: 'n2' },
        { id: 'R4', type: 'Arrival', startNodeID: null, endNodeID: null },
    ] }
    return { activity, template, catalog, start: template.events[0], end: template.events[1] }
}

test('either dwelling endpoint defaults to equality; movement-only links default to a lower bound', () => {
    const { template } = fixture()
    template.activities.push({ id: 'dwell', type: 'Dwelling', startEvent: 'd1', endEvent: 'd2' })
    for (const [leadingEvent, followingEvent] of [['s', 'd1'], ['d2', 'e'], ['d1', 'd2']]) {
        assert.equal(inferPrecedenceIsExact(template, { leadingEvent, followingEvent }), true)
    }
    assert.equal(inferPrecedenceIsExact(template, { leadingEvent: 's', followingEvent: 'e' }), false)
})

test('one-sided anchors propagate in either direction with independent arrays and retain selected anchors', () => {
    for (const reverse of [false, true]) {
        const { template, start, end } = fixture()
        const source = reverse ? end : start, target = reverse ? start : end
        source.anchorList = ['a', 'b']; source.selectedAnchor = 'a'; source.automaticAnchorIDs = ['a']
        assert.equal(propagatePrecedenceAnchors(template, { leadingEvent: 's', followingEvent: 'e' }), true)
        assert.deepEqual(target.anchorList, ['a', 'b'])
        assert.equal(target.selectedAnchor, 'a')
        assert.deepEqual(target.automaticAnchorIDs, [])
        target.anchorList.pop()
        assert.deepEqual(source.anchorList, ['a', 'b'])
    }
})

test('two anchored or two empty events never merge, overwrite or generate anchors', () => {
    for (const filled of [false, true]) {
        const { template, start, end } = fixture()
        if (filled) { start.anchorList = ['a']; end.anchorList = ['b'] }
        const before = structuredClone(template)
        assert.equal(propagatePrecedenceAnchors(template, { leadingEvent: 's', followingEvent: 'e' }), false)
        assert.deepEqual(template, before)
    }
})

test('route feasibility combines both endpoints and consistent dwelling choices for a shared anchor', () => {
    const { template, catalog, activity, start, end } = fixture()
    const feasible = id => isActivityRouteFeasible(template, catalog, activity, id)
    assert.equal(feasible('R1'), true)
    assert.equal(feasible('R3'), false)
    start.anchorList = ['a']; end.anchorList = ['a']
    assert.equal(feasible('R1'), true)
    assert.equal(feasible('R2'), false, 'the same anchor cannot use two different dwelling routes')
    assert.equal(feasible('R4'), false)
    end.anchorList = ['a', 'b']
    assert.equal(feasible('R2'), true, 'candidate anchors are alternatives')
    end.selectedAnchor = 'a'
    assert.equal(feasible('R2'), false)
    start.nodeList = ['old-node']
    assert.equal(feasible('R1'), true, 'derived candidates must not prevent selecting a new route')
    template.routeAnchors = [{ routeID: 'R1', startAnchor: 'b', endAnchor: null }]
    assert.equal(feasible('R1'), false)
    assert.equal(feasible('missing'), false)
})

test('dwelling choices define their anchor routes and only fixed event nodes affect feasibility', () => {
    const { template, catalog, activity, start, end } = fixture()
    activity.type = 'Dwelling'; start.anchorList = ['a']; end.anchorList = ['a']
    start.nodeID = 'n2'; end.nodeID = 'n1'
    assert.equal(isActivityRouteFeasible(template, catalog, activity, 'D1'), true)
    assert.equal(isActivityRouteFeasible(template, catalog, activity, 'D2'), false)
    catalog.routes.push({ id: 'other-track', type: 'Dwelling', startNodeID: 'n1', endNodeID: 'n2' })
    assert.equal(isActivityRouteFeasible(template, catalog, activity, 'other-track'), true, 'a new route need not belong to the existing anchor')
    template.routeAnchors = [{ routeID: 'other-track', startAnchor: 'b', endAnchor: 'missing' }]
    assert.equal(isActivityRouteFeasible(template, catalog, activity, 'other-track'), true)
    start.nodeID = null; end.nodeID = null
    template.anchors[0].routeIDs = ['D1']
    assert.equal(isActivityRouteFeasible(template, catalog, activity, 'D2'), true, 'new dwelling locations must remain feasible before selecting them')
    assert.equal(isActivityRouteFeasible(template, catalog, activity, 'R1'), false)
    assert.equal(isActivityRouteFeasible(template, catalog, activity, 'missing'), false)
})
