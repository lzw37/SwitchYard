import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSelectedRoutePreview, buildStationRoutePreview } from './stationRoutePreview.ts'
import { routeHighlightColors } from '../routeColors.ts'

const routes = [
    { id: 'R1', type: 'Arrival', linkIDs: ['L1', 'L2'], nodeIDs: ['A', 'B', 'C'], startNodeID: 'A', endNodeID: 'C' },
    { id: 'R2', type: 'Departure', linkIDs: ['L2', 'L3'], nodeIDs: ['C', 'B', 'D'], startNodeID: 'C', endNodeID: 'D' },
]
const cells = [{ id: 'C1', name: '咽喉', linkIDs: ['L2'] }, { id: 'interrupt', linkIDs: ['L4'] }]
const movement = (trainID, movementID, routeID, startSeconds, endSeconds, cellID = 'C1') => ({
    trainID, movementID, routeID, cellOccupations: [{ cellID, startSeconds, endSeconds }],
})
const build = (selected, movements, routeList = routes) => buildStationRoutePreview(selected, movements, routeList, cells)

test('牵引计算同时显示当前进路及接续进路，保持各自方向并用不同颜色标识', () => {
    const result = buildSelectedRoutePreview(['R1', 'R2'], routes)
    assert.equal(result.missingRouteCount, 0)
    assert.deepEqual(result.highlights.map(route => route.key), ['route:R1', 'route:R2'])
    assert.deepEqual(result.highlights.map(route => route.linkIds), [['L1', 'L2'], ['L2', 'L3']])
    assert.deepEqual(result.highlights[1].arrowNodeIds, ['C', 'B', 'D'])
    assert.notEqual(result.highlights[0].color, result.highlights[1].color)
    assert.equal('conflicts' in result, false)
})

test('牵引计算切换、清空或移除接续进路时只保留当前所选路径，不重复绘制', () => {
    assert.deepEqual(buildSelectedRoutePreview(['R2'], routes).highlights.map(route => route.key), ['route:R2'])
    assert.deepEqual(buildSelectedRoutePreview([], routes).highlights, [])
    assert.deepEqual(buildSelectedRoutePreview(['R1', '', 'R1'], routes).highlights.map(route => route.key), ['route:R1'])
    const result = buildSelectedRoutePreview(['R1', 'missing'], routes)
    assert.equal(result.missingRouteCount, 1)
    assert.equal(result.highlights.length, 1)
})

test('仅绘制所选列车全部实际进路，保留进路方向并采用进路设计的类型配色', () => {
    const result = build(['T1'], [movement('T1', 'arrival', 'R1', 0, 10), movement('T1', 'departure', 'R2', 20, 30), movement('T2', 'other', 'R2', 0, 10)])
    assert.equal(result.highlights.length, 2)
    assert.deepEqual(result.highlights[1].arrowNodeIds, ['C', 'B', 'D'])
    assert.deepEqual(result.highlights.map(highlight => highlight.color), [routeHighlightColors.arrival, routeHighlightColors.departure])
    assert.deepEqual(result.conflicts, [])
    assert.deepEqual(build([], [movement('T1', 'a', 'R1', 0, 10)]).highlights, [])
})

test('所选进路占用相同区段且时间重叠时绘制红色区段，冲突双方只列一次', () => {
    const result = build(['T1', 'T2'], [movement('T1', 'same-id', 'R1', 0, 20), movement('T2', 'same-id', 'R2', 10, 30)])
    assert.equal(result.conflicts.length, 1)
    assert.deepEqual([result.conflicts[0].startSeconds, result.conflicts[0].endSeconds], [10, 20])
    assert.deepEqual(result.highlights.at(-1), { key: 'conflict:C1', linkIds: ['L2'], nodeIds: [], arrowNodeIds: [], arrowVisible: false, color: '#dc2626', occupancy: true })
    assert.notEqual(result.highlights[0].color, result.highlights[1].color)
})

test('空间共线但时间不重叠、首尾相接、未选列车和草稿均不产生冲突', () => {
    for (const start of [20, 25]) {
        const result = build(['T1', 'T2'], [movement('T1', 'a', 'R1', 0, 20), movement('T2', 'b', 'R2', start, 30),
            movement('T3', 'c', 'R2', 0, 30), { ...movement('T1', 'draft', 'R1', 0, 30), isDraft: true }])
        assert.equal(result.conflicts.length, 0)
        assert.equal(result.highlights.length, 2)
    }
})

test('同一列车不同作业、直接干扰区段也沿用真实占用的冲突规则', () => {
    const result = build(['T1'], [movement('T1', 'a', 'R1', 86400, 86500, 'interrupt'), movement('T1', 'b', 'R2', 86450, 86600, 'interrupt')])
    assert.equal(result.conflicts.length, 1)
    assert.equal(result.conflicts[0].startSeconds, 86450)
    assert.deepEqual(result.highlights.at(-1).linkIds, ['L4'])
})

test('缺失进路不虚构几何；仍报告已知占用冲突，失效的时间不参与检测', () => {
    const result = build(['T1', 'T2'], [movement('T1', 'a', 'missing', 0, 20), movement('T2', 'b', 'R2', 10, 30)])
    assert.equal(result.missingRouteCount, 1)
    assert.equal(result.conflicts.length, 1)
    assert.equal(result.highlights.length, 2)
    assert.equal(build(['T1', 'T2'], [movement('T1', 'a', 'R1', NaN, 20), movement('T2', 'b', 'R2', 10, 30)]).conflicts.length, 0)
})
