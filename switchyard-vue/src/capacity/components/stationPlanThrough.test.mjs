import assert from 'node:assert/strict'
import test from 'node:test'
import { buildStationPlanAxisGroups, buildStationPlanTrains, includeStationPlanThroughRows, previewStationPlanSegmentEdit, stationPlanTrainPath } from './stationPlanView.ts'
import { stationPlanThroughTracks } from './stationPlanThrough.ts'

const tracks = [
    { id: 'T1', name: '1道', fromNodeID: 'B', toNodeID: 'C' },
    { id: 'T2', name: '2道', fromNodeID: 'D', toNodeID: 'E' },
]
const nodes = ['A', 'B', 'C', 'D', 'E', 'Z'].map(id => ({ key: `node:${id}`, sourceID: id, label: id, kind: 'node' }))
const rows = buildStationPlanAxisGroups(nodes, tracks)
const route = { id: 'R', name: '经1道通过', type: 'Through', startNodeID: 'A', endNodeID: 'Z',
    nodeIDs: ['A', 'B', 'C', 'Z'], linkIDs: ['in', 'T1', 'out'], cellIDs: [] }
const movement = { trainID: 'train', movementID: 'pass', name: '通过', routeID: 'R', startMinutes: 0, endMinutes: 9, sortOrder: 0 }
const build = (r = route, m = movement, snapshots = []) => buildStationPlanTrains([{ id: 'train', label: 'K1', color: 'red' }], [m], [r], snapshots, tracks)[0]
const geometry = (train, visible = rows, mode = 'straight') => stationPlanTrainPath(train, visible, 0, 10, 20, { x: 0, y: 0 }, mode)

test('通过进路在实际途经股道上绘制中段，直线和折线均保留同一作业与两端编辑抓手', () => {
    const train = build()
    assert.equal(train.visits.length, 2)
    assert.deepEqual(train.throughTracks.pass, [{ trackID: 'T1', startNodeID: 'B', endNodeID: 'C', startRatio: 1 / 3, endRatio: 2 / 3 }])
    for (const mode of ['straight', 'orthogonal']) {
        const g = geometry(train, rows, mode)
        assert.equal(g.movementPaths.length, 1)
        assert.equal(g.movementPaths[0].movementID, 'pass')
        assert.ok(g.movementPaths[0].path.includes('L 30 30 L 60 30 '), g.movementPaths[0].path)
        assert.ok(g.horizontalSegments.some(s => s.x1 === 30 && s.x2 === 60 && s.y === 30))
        assert.equal(g.editableSegments.length, 1)
        assert.deepEqual(g.editableSegments[0].visitIndexes, [0, 1])
        assert.deepEqual([g.editableSegments[0].startMinutes, g.editableSegments[0].endMinutes], [0, 9])
        assert.deepEqual(g.eventTimeLabels.map(e => [e.x, e.y]), [[0, 10], [90, 70]])
        assert.equal(g.terminals.length, 2)
    }
    assert.equal(geometry(train).movementPaths[0].path, 'M 0 10 L 30 30 L 60 30 L 90 70 ')
})

test('股道由完整路径及 Link ID 确定，不按名称、端点接触或候选进路猜测', () => {
    const alternate = { ...route, name: '名字仍写1道', nodeIDs: ['A', 'D', 'E', 'Z'], linkIDs: ['in2', 'T2', 'out2'] }
    assert.equal(build(alternate).throughTracks.pass[0].trackID, 'T2')
    const train = build(alternate, { ...movement, routeID: '', routeIDList: '["R"]' })
    assert.ok(geometry(train).horizontalSegments.some(s => s.y === 50))
    assert.deepEqual(stationPlanThroughTracks({ ...route, linkIDs: ['in', 'parallel', 'out'] }, tracks), [])
    assert.deepEqual(stationPlanThroughTracks({ ...route, nodeIDs: ['A', 'B', 'D', 'Z'] }, tracks), [])
    assert.deepEqual(stationPlanThroughTracks({ ...route, linkIDs: undefined }, [...tracks, { ...tracks[0], id: 'parallel' }]), [])
})

test('反向通过按进路节点顺序展开对应股道，展示中段不引入虚构停留作业', () => {
    const reverse = { ...route, startNodeID: 'Z', endNodeID: 'A', nodeIDs: ['Z', 'C', 'B', 'A'], linkIDs: ['out', 'T1', 'in'] }
    const train = build(reverse)
    assert.equal(train.throughTracks.pass[0].startNodeID, 'C')
    assert.equal(train.throughTracks.pass[0].endNodeID, 'B')
    const expanded = rows.flatMap(row => row.children?.map(child => ({ ...child, isTrackNode: true })) || [row])
    assert.equal(geometry(train, expanded).path, 'M 0 110 L 30 50 L 60 30 L 90 10 ')
    assert.deepEqual(geometry(train).editableSegments.map(s => s.movementID), ['pass'])
    assert.deepEqual(stationPlanThroughTracks({ ...reverse, nodeIDs: route.nodeIDs, linkIDs: route.linkIDs }, tracks), train.throughTracks.pass)
})

test('仅显示股道的图仍绘制通过中段，隐藏行不会被错误映射或连接', () => {
    const trackOnly = rows.filter(row => row.sourceID === 'T1')
    const g = geometry(build(), trackOnly)
    assert.equal(g.path, 'M 30 10 L 60 10 ')
    assert.equal(g.editableSegments.length, 0)
    assert.equal(g.eventTimeLabels.length, 0)
    assert.equal(g.terminals.length, 0)
    assert.equal(geometry(build(), rows.filter(row => row.kind === 'node')).path, '')
    assert.equal(geometry(build(), [{ ...trackOnly[0], key: 'track:other', sourceID: 'other' }]).path, '')
})

test('已有大表选择了通过两端时自动补入对应股道，其他图不强制增加无关股道', () => {
    const boundaries = rows.filter(row => row.kind === 'node')
    assert.deepEqual(includeStationPlanThroughRows(boundaries, rows, [build()]).map(r => r.sourceID), ['A', 'T1', 'Z'])
    assert.deepEqual(includeStationPlanThroughRows([boundaries[0]], rows, [build()]), [boundaries[0]])
    assert.deepEqual(includeStationPlanThroughRows(rows, rows, [build()]), rows)
})

test('拖动真实作业时刻后通过中段同步重绘，保留原快照且不产生内部事件', () => {
    const train = build(), before = structuredClone(train), segment = geometry(train).editableSegments[0]
    const preview = previewStationPlanSegmentEdit(train, { trainID: 'train', segment, mode: 'start', shiftFollowing: false,
        startMinutes: 3, endMinutes: 9, rowKey: segment.rowKey })
    assert.equal(geometry(preview).path, 'M 30 10 L 50 30 L 70 30 L 90 70 ')
    assert.equal(preview.visits.length, 2)
    assert.deepEqual(train, before)
    assert.equal(geometry(build(route, { ...movement, endMinutes: 0 })).horizontalSegments[0].x1, 0)
    assert.equal(geometry(build(route, { ...movement, endMinutes: 0 })).horizontalSegments[0].x2, 0)
})

test('经过多条具名股道时按路径顺序绘制，普通接发车及缺少路径的数据保持原行为', () => {
    const multiple = { ...route, nodeIDs: ['A', 'B', 'C', 'D', 'E', 'Z'], linkIDs: ['in', 'T1', 'middle', 'T2', 'out'] }
    assert.deepEqual(build(multiple).throughTracks.pass.map(t => t.trackID), ['T1', 'T2'])
    assert.deepEqual(geometry(build(multiple)).horizontalSegments.map(s => s.y), [30, 50])
    for (const r of [{ ...route, type: 'Arrival' }, { ...route, type: 'Departure' }, { ...route, nodeIDs: undefined }]) {
        assert.equal(geometry(build(r)).path, 'M 0 10 L 90 70 ')
        assert.deepEqual(build(r).throughTracks, {})
    }
    for (const type of ['through', 'pass', '通过', '通过进路']) assert.equal(build({ ...route, type }).throughTracks.pass[0].trackID, 'T1')
})

test('过程快照的通过类型也能匹配股道，次序线仍连接真实进出站事件', () => {
    const snapshot = { trainID: 'train', activityMovementMap: { activity: 'pass' }, process: {
        activities: [{ id: 'activity', type: 'Through', startEvent: 'entry', endEvent: 'exit' }],
        precedences: [{ id: 'duration', leadingEvent: 'entry', followingEvent: 'exit', isExact: true }],
    } }
    const train = build({ ...route, type: '' }, movement, [snapshot]), g = geometry(train)
    assert.equal(train.throughTracks.pass[0].trackID, 'T1')
    assert.deepEqual(g.connectorPaths, [{ precedenceID: 'duration', isExact: true, path: 'M 0 10 L 90 70 ' }])
    // Report rendering receives the same serializable train snapshot.
    assert.deepEqual(geometry(JSON.parse(JSON.stringify(train))), g)
})
