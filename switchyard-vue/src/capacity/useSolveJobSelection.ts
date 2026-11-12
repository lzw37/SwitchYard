import { computed, ref, watch } from 'vue'
import type { SolveJob } from './solveJobs'

export function canDeleteSolveJob(job: SolveJob) {
    return ['draft', 'completed', 'failed', 'cancelled'].includes(job.status)
}

export function useSolveJobSelection(options: {
    instanceId: () => string
    status: () => string
    jobs: () => SolveJob[]
}) {
    const selected = ref(new Map<string, SolveJob>())
    const eligibleJobs = computed(() => options.jobs().filter(job =>
        job.instanceId === options.instanceId() && canDeleteSolveJob(job)))
    const selectedJobs = computed(() => [...selected.value.values()])
    const checkedOnPage = computed(() => eligibleJobs.value.filter(job => selected.value.has(job.jobId)).length)
    const allChecked = computed(() => eligibleJobs.value.length > 0 && checkedOnPage.value === eligibleJobs.value.length)
    const indeterminate = computed(() => checkedOnPage.value > 0 && !allChecked.value)

    function toggle(job: SolveJob, checked: boolean) {
        if (checked && job.instanceId === options.instanceId() && canDeleteSolveJob(job)) selected.value.set(job.jobId, job)
        else selected.value.delete(job.jobId)
    }
    function togglePage(checked: boolean) { eligibleJobs.value.forEach(job => toggle(job, checked)) }
    function remove(jobIds: string[]) { jobIds.forEach(id => selected.value.delete(id)) }
    function isChecked(jobId: string) { return selected.value.has(jobId) }

    watch([options.instanceId, options.status], () => selected.value.clear(), { flush: 'sync' })
    watch(options.jobs, jobs => {
        for (const job of jobs) {
            if (selected.value.has(job.jobId)) toggle(job, true)
        }
    }, { flush: 'sync' })

    return { selectedJobs, eligibleJobs, allChecked, indeterminate, toggle, togglePage, remove, isChecked }
}
