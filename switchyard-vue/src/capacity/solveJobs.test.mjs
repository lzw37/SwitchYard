import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import ts from 'typescript'
const source = fs.readFileSync(new URL('./solveJobs.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const { solveJobDisplayStatus, isSolveJobActive, isSolveJobWaitingForAgent, solveJobTiming } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))

test('dispatch waits for an explicit receipt and clears that state after acknowledgement', () => {
    const job = { status: 'queued', requiresAcknowledgement: true, agentConnected: true }
    assert.equal(solveJobDisplayStatus(job), 'awaitingReceipt')
    assert.equal(solveJobDisplayStatus({ ...job, acceptedAt: '2026-10-29T00:00:00Z' }), 'queued')
})
test('disconnected active jobs retain their lifecycle and offer recovery rather than retry', () => {
    for (const status of ['queued', 'running', 'cancelling']) {
        const job = { status, progress: 55, agentConnected: false, requiresAcknowledgement: true }
        assert.equal(solveJobDisplayStatus(job), 'waitingRecovery')
        assert.equal(isSolveJobWaitingForAgent(job), true)
        assert.equal(isSolveJobActive(job.status), true)
        assert.equal(job.status, status)
        assert.equal(job.progress, 55)
        assert.equal(solveJobDisplayStatus({ ...job, agentConnected: true, acceptedAt: 'received' }), status)
    }
})
test('drafts, terminal jobs, and legacy responses do not incorrectly show offline warnings', () => {
    for (const status of ['draft', 'completed', 'failed', 'cancelled']) {
        assert.equal(solveJobDisplayStatus({ status, agentConnected: false }), status)
        assert.equal(isSolveJobWaitingForAgent({ status, agentConnected: false }), false)
    }
    assert.equal(solveJobDisplayStatus({ status: 'queued' }), 'queued')
    assert.equal(solveJobDisplayStatus({ status: 'running' }), 'running')
})

const startedAt = '2026-10-29T00:00:00Z'
const started = Date.parse(startedAt)
const timedJob = { status: 'running', startedAt, settings: { timeLimitSeconds: 120 }, progress: 55 }

test('progress follows elapsed time and the persisted solve limit instead of solver stages', () => {
    assert.deepEqual(solveJobTiming(timedJob, started + 30000), { elapsedSeconds: 30, timeLimitSeconds: 120, percentage: 25 })
    assert.equal(solveJobTiming({ ...timedJob, progress: 90 }, started + 30000).percentage, 25)
    assert.equal(solveJobTiming({ ...timedJob, settings: { timeLimitSeconds: 60 } }, started + 30000).percentage, 50)
    assert.equal(solveJobTiming(timedJob, started + 31000).elapsedSeconds, 31)
    assert.equal(solveJobTiming(timedJob, started + 60000).percentage, 50)
})
test('queued and draft tasks have no elapsed solve time; successful tasks finish early at 100%', () => {
    for (const status of ['draft', 'queued']) assert.equal(solveJobTiming({ ...timedJob, status }, started + 90000).percentage, 0)
    assert.deepEqual(solveJobTiming({ ...timedJob, status: 'completed', completedAt: '2026-10-29T00:00:12Z' }, started + 90000),
        { elapsedSeconds: 12, timeLimitSeconds: 120, percentage: 100 })
})
test('failed and cancelled tasks freeze at completion while offline and cancelling tasks continue timing', () => {
    for (const status of ['failed', 'cancelled']) {
        const stopped = { ...timedJob, status, completedAt: '2026-10-29T00:00:36Z' }
        assert.equal(solveJobTiming(stopped, started + 60000).percentage, 30)
        assert.equal(solveJobTiming(stopped, started + 600000).percentage, 30)
    }
    assert.equal(solveJobTiming({ ...timedJob, agentConnected: false }, started + 60000).percentage, 50)
    assert.equal(solveJobTiming({ ...timedJob, status: 'cancelling' }, started + 60000).percentage, 50)
})
test('progress clamps elapsed time and handles incomplete legacy data without invented estimates', () => {
    assert.equal(solveJobTiming(timedJob, started - 1000).percentage, 0)
    assert.equal(solveJobTiming(timedJob, started + 121000).percentage, 100)
    assert.equal(solveJobTiming({ ...timedJob, startedAt: undefined }, started + 60000).percentage, 0)
    assert.equal(solveJobTiming({ ...timedJob, startedAt: 'invalid' }, started + 60000).elapsedSeconds, 0)
    for (const limit of [undefined, 0, -1, Infinity, NaN]) {
        const result = solveJobTiming({ ...timedJob, settings: { timeLimitSeconds: limit } }, started + 60000)
        assert.equal(result.percentage, 0)
        assert.equal(result.timeLimitSeconds, null)
    }
})

test('train-by-train progress uses reported train completion even when elapsed time differs', () => {
    const job = { ...timedJob, modelId: 'station-capacity-train-by-train-v1', progress: 33 }
    assert.deepEqual(solveJobTiming(job, started + 90000), { elapsedSeconds: 90, timeLimitSeconds: 120, percentage: 33 })
    assert.equal(solveJobTiming(job, started + 121000).percentage, 33)
    assert.equal(solveJobTiming({ ...job, progress: 66, agentConnected: false }, started + 121000).percentage, 66)
    assert.equal(solveJobTiming({ ...job, settings: undefined }, started + 30000).percentage, 33)
    for (const status of ['draft', 'queued']) assert.equal(solveJobTiming({ ...job, status }, started + 90000).percentage, 0)
    for (const status of ['cancelling', 'cancelled', 'failed']) {
        assert.equal(solveJobTiming({ ...job, status }, started + 90000).percentage, 33)
    }
    assert.equal(solveJobTiming({ ...job, status: 'completed' }, started + 90000).percentage, 100)
    for (const progress of [undefined, NaN, Infinity, -10]) {
        assert.equal(solveJobTiming({ ...job, progress }, started + 90000).percentage, 0)
    }
    assert.equal(solveJobTiming({ ...job, progress: 110 }, started + 90000).percentage, 100)
})
