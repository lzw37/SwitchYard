import assert from 'node:assert/strict'
import test from 'node:test'
import { mapResources, noMeasurement, spectrum, spectrumColor, utilizationColor } from './resultUtilizationMap.ts'

const scale = { left: { position: 25, percent: 20 }, right: { position: 75, percent: 60 } }

test('the default scale spans the entire spectrum; missing values are always gray', () => {
    assert.deepEqual([0, 25, 50, 75, 100].map(percent => utilizationColor(percent)), spectrum)
    for (const missing of [undefined, NaN, Infinity]) {
        assert.equal(utilizationColor(missing, scale), noMeasurement)
    }
    assert.notEqual(utilizationColor(0), noMeasurement)
})

test('values on or outside the chosen percentages use the corresponding handle color', () => {
    for (const percent of [-10, 0, 19.9, 20]) {
        assert.equal(utilizationColor(percent, scale), spectrum[1])
    }
    for (const percent of [60, 60.1, 100, 110]) {
        assert.equal(utilizationColor(percent, scale), spectrum[3])
    }
})

test('interior utilization interpolates along the spectrum from the assigned percentages', () => {
    assert.equal(utilizationColor(25, scale), '#34c3bd')
    assert.equal(utilizationColor(40, scale), spectrum[2])
    assert.equal(utilizationColor(50, scale), spectrumColor(62.5))
})

test('changing a percentage keeps the handle color; moving the handle changes it', () => {
    const relabeled = { ...scale, left: { position: 25, percent: 10 } }
    assert.equal(utilizationColor(10, relabeled), utilizationColor(20, scale))
    assert.equal(utilizationColor(35, relabeled), spectrum[2])
    const moved = { ...relabeled, left: { position: 12.5, percent: 10 } }
    assert.equal(utilizationColor(10, moved), '#31a5e5')
})

test('decreasing percentages clamp and interpolate without moving the handles', () => {
    const descending = { left: { position: 25, percent: 80 }, right: { position: 75, percent: 20 } }
    assert.equal(utilizationColor(81, descending), spectrum[1])
    assert.equal(utilizationColor(80, descending), spectrum[1])
    assert.equal(utilizationColor(50, descending), spectrum[2])
    assert.equal(utilizationColor(20, descending), spectrum[3])
    assert.equal(utilizationColor(19, descending), spectrum[3])
})

test('geometry is joined by resource ID, across distinct switch and circuit namespaces', () => {
    const layout = { tracks: [{ id: '1' }, { id: '2' }], switches: [{ id: 'X', name: 'SW-X' }],
        cells: [{ id: 'X', name: 'TC-X', linkIDList: '["1","2"]' }, { id: 'Y', linkIDList: '2;missing' }] }
    const stats = [
        { id: 'X', name: 'Measured', utilizationPercent: 0, busySeconds: 0 },
        { id: 'Z', name: 'Unmapped', utilizationPercent: 20, busySeconds: 72 },
    ]
    const rows = mapResources('cells', layout, stats)
    assert.deepEqual(rows.map(row => [row.id, row.linkIds, row.mapped, row.statistics?.utilizationPercent]), [
        ['Z', [], false, 20], ['X', ['1', '2'], true, 0], ['Y', ['2'], true, undefined],
    ])
    assert.deepEqual(mapResources('switches', layout, []).map(row => [row.id, row.name, row.mapped]), [['X', 'SW-X', true]])
    assert.equal(mapResources('cells', null, stats)[0].statistics.busySeconds, 72)
})
