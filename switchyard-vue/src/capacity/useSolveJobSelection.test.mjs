import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, ref } from 'vue'
import { useSolveJobSelection } from './useSolveJobSelection.ts'

const job = (jobId, status = 'completed', instanceId = 'A') => ({ jobId, status, instanceId })
function fixture() {
    const instance = ref('A'), status = ref(''), jobs = ref([]), scope = effectScope()
    const selection = scope.run(() => useSolveJobSelection({
        instanceId: () => instance.value, status: () => status.value, jobs: () => jobs.value,
    }))
    return { instance, status, jobs, ...selection, stop: () => scope.stop() }
}

test('select all includes only deletable tasks in the current instance', t => {
    const f = fixture(); t.after(f.stop)
    f.jobs.value = ['draft', 'completed', 'failed', 'cancelled', 'queued', 'running', 'cancelling'].map(value => job(value, value))
    f.jobs.value.push(job('foreign', 'completed', 'B'))
    f.togglePage(true)
    assert.deepEqual(f.selectedJobs.value.map(item => item.jobId), ['draft', 'completed', 'failed', 'cancelled'])
    assert.equal(f.allChecked.value, true)
    f.toggle(f.jobs.value[0], false)
    assert.equal(f.indeterminate.value, true)
    f.togglePage(false)
    assert.deepEqual(f.selectedJobs.value, [])
})

test('selections persist across pages, and deselecting a page preserves other pages', t => {
    const f = fixture(); t.after(f.stop)
    f.jobs.value = [job('one')]; f.togglePage(true)
    f.jobs.value = [job('two')]
    assert.equal(f.allChecked.value, false)
    f.togglePage(true)
    assert.deepEqual(f.selectedJobs.value.map(item => item.jobId), ['one', 'two'])
    f.togglePage(false)
    assert.deepEqual(f.selectedJobs.value.map(item => item.jobId), ['one'])
})

test('instance and filter changes clear previous selections', t => {
    const f = fixture(); t.after(f.stop)
    f.jobs.value = [job('one')]; f.togglePage(true)
    f.status.value = 'failed'
    assert.deepEqual(f.selectedJobs.value, [])
    f.togglePage(true); f.instance.value = 'B'
    assert.deepEqual(f.selectedJobs.value, [])
})

test('refresh removes newly active selections and updates selected task snapshots', t => {
    const f = fixture(); t.after(f.stop)
    f.jobs.value = [job('one'), job('two')]; f.togglePage(true)
    f.jobs.value = [job('one', 'running'), job('two', 'failed')]
    assert.deepEqual(f.selectedJobs.value.map(item => [item.jobId, item.status]), [['two', 'failed']])
    assert.equal(f.allChecked.value, true)
    f.remove(['two'])
    assert.deepEqual(f.selectedJobs.value, [])
})
