import test from 'node:test'
import assert from 'node:assert/strict'
import { analysisTime, analysisWindow } from './resultAnalysis.ts'

test('analysis windows use the same multi-day clock as the operation plan', () => {
    const expected = { startSeconds: -3600, endSeconds: 90000, stepMinutes: 45 }
    assert.deepEqual(analysisWindow('D-1 23:00', '25:00', 45), expected)
    assert.deepEqual(analysisWindow(analysisTime(expected.startSeconds), analysisTime(expected.endSeconds), 45), expected)
    assert.deepEqual(analysisWindow('00:00:01', '00:10:07', 3), { startSeconds: 1, endSeconds: 607, stepMinutes: 3 })
})

test('the form rejects ranges the service cannot bin and accepts its exact limits', () => {
    assert.ok(analysisWindow('D+2 00:00', 'D+9 00:00', 5))
    assert.ok(analysisWindow('00:00', '33:36', 1))
    for (const [start, end, step] of [
        ['bad', '24:00', 30], ['01:00', '01:00', 1], ['01:00', '00:00', 60], ['00:00', 'D+7 00:00:01', 60],
        ['00:00', '33:36:01', 1], ['00:00', '01:00', 0], ['00:00', '01:00', 1.5], ['00:00', '01:00', 1441],
        ['00:00:00.5', '01:00', 60], ['D+25000 00:00', 'D+25000 01:00', 60], ['D-25000 00:00', 'D-25000 01:00', 60],
    ]) assert.equal(analysisWindow(start, end, step), null)
})
