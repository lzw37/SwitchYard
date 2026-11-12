import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { useSolveJobLogs } from './useSolveJobLogs.ts'
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve() }
const row = sequence => ({ sequence, timestamp: '2026-10-29T00:00:00Z', text: 'line ' + sequence })
const page = (sequences, hasMore = false) => ({ entries: sequences.map(row), nextSequence: sequences.at(-1) || 0, hasMore })
function fixture(job = 'A') {
    const jobId = ref(job), instanceId = ref('instance'), enabled = ref(true), requests = []
    const scope = effectScope()
    const logs = scope.run(() => useSolveJobLogs({ jobId: () => jobId.value, instanceId: () => instanceId.value, enabled: () => enabled.value,
        loadPage: (jobId, after, signal) => new Promise((resolve, reject) => requests.push({ jobId, after, signal, resolve, reject })), errorMessage: () => 'log load failed' }))
    return { jobId, instanceId, enabled, requests, logs, stop: () => scope.stop() }
}
test('logs require a selected task and instance and do not poll an unopened tab', async t => {
    const f = fixture(''); t.after(f.stop)
    await f.logs.refresh(); assert.equal(f.requests.length, 0)
    f.enabled.value = false; f.jobId.value = 'A'; await flush(); assert.equal(f.requests.length, 0)
    f.instanceId.value = ''; f.enabled.value = true; await flush(); assert.equal(f.requests.length, 0)
    f.instanceId.value = 'instance'; assert.equal(f.requests[0].jobId, 'A')
})
test('switching tasks clears history, aborts the old request and ignores late responses', async t => {
    const f = fixture(); t.after(f.stop)
    f.jobId.value = 'B'
    assert.equal(f.requests[0].signal.aborted, true)
    f.requests[0].resolve(page([1, 2])); await flush(); assert.deepEqual(f.logs.entries.value, [])
    f.requests[1].resolve(page([8])); await flush(); assert.equal(f.logs.entries.value[0].sequence, 8)
})
test('incremental pages append once and continue from the last persisted sequence', async t => {
    const f = fixture(); t.after(f.stop)
    f.requests[0].resolve(page([1, 2], true)); await flush()
    assert.equal(f.requests[1].after, 2)
    f.requests[1].resolve(page([3])); await flush()
    const refresh = f.logs.refresh(); assert.equal(f.requests[2].after, 3)
    f.requests[2].resolve(page([3, 4])); await refresh
    assert.deepEqual(f.logs.entries.value.map(e => e.sequence), [1, 2, 3, 4])
})
test('transient errors preserve history and retry from the same cursor', async t => {
    const f = fixture(); t.after(f.stop)
    f.requests[0].resolve(page([1])); await flush()
    let refresh = f.logs.refresh(); f.requests[1].reject(new Error('offline')); await refresh
    assert.equal(f.logs.error.value, 'log load failed'); assert.equal(f.logs.entries.value.length, 1)
    refresh = f.logs.refresh(); assert.equal(f.requests[2].after, 1); f.requests[2].resolve(page([2])); await refresh
    assert.equal(f.logs.error.value, ''); assert.equal(f.logs.entries.value.length, 2)
})
test('switching instances and disposal cannot leak old task data or errors', async t => {
    const f = fixture(); t.after(f.stop)
    f.instanceId.value = 'second'; f.requests[0].reject(new Error('old instance')); await flush()
    assert.equal(f.logs.error.value, '')
    f.stop(); f.requests[1].resolve(page([1])); await flush(); assert.deepEqual(f.logs.entries.value, [])
})
test('long histories continue beyond eight pages without waiting for the next poll', async t => {
    const scope = effectScope(); t.after(() => scope.stop())
    const cursors = []
    const logs = scope.run(() => useSolveJobLogs({ jobId: () => 'A', instanceId: () => 'I', enabled: () => true,
        loadPage: async (_id, after) => { cursors.push(after); return page([after + 1], after < 9) }, errorMessage: () => 'failed' }))
    for (let i = 0; i < 20; i++) await flush()
    assert.equal(cursors.length, 10); assert.equal(logs.entries.value.length, 10); assert.equal(logs.hasMore.value, false)
})

test('closing and reopening the log tab retains history and resumes from its cursor', async t => {
    const f = fixture(); t.after(f.stop)
    f.requests[0].resolve(page([1, 2])); await flush()
    f.enabled.value = false
    assert.deepEqual(f.logs.entries.value.map(entry => entry.sequence), [1, 2])
    f.enabled.value = true
    assert.equal(f.requests[1].after, 2)
    f.requests[1].resolve(page([3])); await flush()
    assert.deepEqual(f.logs.entries.value.map(entry => entry.sequence), [1, 2, 3])
})

test('completed results can still receive trailing logs until the final sequence is reached', async t => {
    const f = fixture(); t.after(f.stop)
    f.requests[0].resolve({ ...page([1]), isComplete: false }); await flush()
    assert.equal(f.logs.complete.value, false)
    const read = f.logs.refresh()
    f.requests[1].resolve({ ...page([2]), isComplete: true }); await read
    assert.equal(f.logs.complete.value, true)
    assert.deepEqual(f.logs.entries.value.map(entry => entry.sequence), [1, 2])
})

test('a completion refresh requested during a running read is not lost', async t => {
    const f = fixture(); t.after(f.stop)
    await f.logs.refresh()
    f.requests[0].resolve(page([1])); await flush()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(f.requests.length, 2)
    assert.equal(f.requests[1].after, 1)
    f.requests[1].resolve(page([2])); await flush()
})
test('an invalid nonadvancing page reports an error without looping forever', async t => {
    const f = fixture(); t.after(f.stop)
    f.requests[0].resolve(page([], true)); await flush()
    assert.equal(f.requests.length, 1); assert.equal(f.logs.error.value, 'log load failed')
})

test('a 100000-line backlog drains across scheduling turns without external polling', async t => {
    const scope = effectScope(); t.after(() => scope.stop())
    let requests = 0
    const logs = scope.run(() => useSolveJobLogs({ jobId: () => 'bulk', instanceId: () => 'I', enabled: () => true,
        loadPage: async (_id, after) => {
            requests++
            return { ...page(Array.from({ length: 1000 }, (_, index) => after + index + 1), after < 99000), isComplete: after >= 99000 }
        }, errorMessage: () => 'failed' }))
    const deadline = Date.now() + 2000
    while (!logs.complete.value && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(logs.entries.value.length, 100000)
    assert.equal(requests, 100)
    assert.equal(logs.complete.value, true)
    assert.equal(logs.entries.value[99999].sequence, 100000)
})
