import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import { useDeferredTabRefresh } from './useDeferredTabRefresh.ts'
import { mergeProcessTemplateRefresh } from './processTemplateRefresh.ts'

const require = createRequire(import.meta.url)
const sourceRoot = fileURLToPath(new URL('../', import.meta.url))
const settle = async () => { for (let i = 0; i < 25; i++) { await Promise.resolve(); await vue.nextTick() } }
const defer = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

// Execute real SFC setup/watchers and loaders, while leaving presentation components unmounted.
function componentFixture(filename, overrides = {}, componentProps = {}, { username = 'test' } = {}) {
    const requests = [], errors = [], cleanup = [], confirmations = [], emitted = []
    const backend = {
        schemes: [{ id: 's', name: 'Station' }],
        plans: [{ instanceID: 'i', stationSchemeID: 's', operationPlanID: 'p', name: 'Plan' }],
        routes: [{ id: 'r1', description: 'Route', type: 'Arrival' }],
        trains: [{ id: 'train', name: 'Train', trainNumber: 'T1' }],
        templates: [{ id: 'template', instanceID: 'i', stationSchemeID: 's', name: 'Template', revision: 1,
            description: '', activities: [], events: [], precedences: [], anchors: [], routeAnchors: [] }],
        catalog: { nodes: [], routes: [{ id: 'r1', name: 'Route', type: 'Arrival', startNodeID: null, endNodeID: null }] },
        layout: { nodes: [], links: [], cells: [], metadata: {} },
        chartResources: { cells: [{ id: 'C', name: 'Cell', linkIDList: 'L' }], nodes: [], tracks: [], routeTimes: [] },
        subTables: [{ subTableID: 'sub', subTableName: 'Main', cellIDs: ['C'] }],
        job: { jobId: 'j', instanceId: 'i', stationSchemeId: 's', sourceOperationPlanId: 'p', status: 'draft',
            name: 'Draft task', revision: 1, agentId: 'a', modelId: 'm', settings: {} },
        input: { trains: ['saved'] },
        ...overrides,
    }
    let intercept, confirm = async () => {}
    const response = (method, url, config, options) => {
        requests.push({ method, url, config })
        const special = intercept?.(method, url, config, options)
        if (special) return special
        let data
        if (url === '/api/capacity-agents') data = backend.agents || []
        else if (url.endsWith('/GetStationSchemes')) data = backend.schemes
        else if (url.endsWith('/GetOperationPlans')) data = backend.plans
        else if (url.endsWith('/GetStationRoutes')) data = backend.routes
        else if (url.endsWith('/GetTrainOperationPlan')) data = { trains: backend.trains, movements: [], processConstraints: [] }
        else if (url.endsWith('/GetJson')) data = backend.layout
        else if (url.endsWith('/GetOperationPlanChartResources')) data = backend.chartResources
        else if (url.endsWith('/GetOperationOccupationTimeSubTables') || url.endsWith('/SaveOperationOccupationTimeSubTables')) data = backend.subTables
        else if (url.endsWith('/GetCatalog')) data = backend.catalog
        else if (url.endsWith('/GetTemplates')) data = backend.templates
        else if (url.endsWith('/jobs/j/draft')) data = backend.job
        else if (url.endsWith('/jobs/j/input')) data = backend.input
        else if (url.endsWith('/jobs/j')) data = backend.job
        else data = []
        return Promise.resolve({ data: structuredClone(data) })
    }
    const axios = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (url, config, options) => response(method, url, config, options)]))
    const capacity = vue.reactive({
        stationSchemeIdsByInstance: { i: 's' }, operationPlanUpdate: null,
        stationSchemeId(id) { return this.stationSchemeIdsByInstance[id] || '' },
        selectStationScheme(id, scheme) { this.stationSchemeIdsByInstance[id] = scheme },
        clearStationScheme(id) { delete this.stationSchemeIdsByInstance[id] },
        notifyOperationPlanSaved(update) { this.operationPlanUpdate = update },
    })
    const modules = new Map()
    const lifecycleVue = { ...vue, onMounted() {}, onBeforeUnmount(fn) { cleanup.push(fn) } }
    const messages = Object.fromEntries(['error', 'warning', 'success', 'info'].map(kind => [kind, message => errors.push({ kind, message })]))
    const mocks = {
        vue: lifecycleVue, axios, '@/utils/axios': axios,
        'vue-i18n': { useI18n: () => ({ t: key => key, locale: vue.ref('en') }) },
        'element-plus': { ElMessage: messages, ElMessageBox: { confirm: async (...args) => { confirmations.push(args); return confirm(...args) } } },
        '@/stores/capacity': { useCapacityStore: () => capacity },
        '@/stores/auth': { useAuthStore: () => ({ isAdmin: false, username, ...backend.auth }) },
    }
    function load(file) {
        if (modules.has(file)) return modules.get(file).exports
        const mod = { exports: {} }; modules.set(file, mod)
        const source = fs.readFileSync(file, 'utf8')
        const script = file.endsWith('.vue') ? compileScript(parse(source, { filename: file }).descriptor, { id: 'test' }).content : source
        const compiled = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText
        const localRequire = name => {
            if (name in mocks) return mocks[name]
            if (name.endsWith('.vue')) return {}
            if (name.startsWith('.') || name.startsWith('@/')) {
                const target = name.startsWith('@/') ? path.join(sourceRoot, name.slice(2)) : path.resolve(path.dirname(file), name)
                const resolved = ['', '.ts', '.js'].map(suffix => target + suffix).find(candidate => fs.existsSync(candidate))
                if (resolved) return load(resolved)
            }
            return require(name)
        }
        new Function('require', 'module', 'exports', compiled)(localRequire, mod, mod.exports)
        return mod.exports
    }
    globalThis.window ??= { setTimeout, clearTimeout, requestAnimationFrame: callback => setTimeout(callback, 0),
        cancelAnimationFrame: clearTimeout, addEventListener() {}, removeEventListener() {} }
    const scope = vue.effectScope()
    const props = vue.reactive({ selectedInstanceId: 'i', instanceID: 'i', stationSchemeID: 's', active: true, preview: false, ...componentProps })
    const component = load(fileURLToPath(new URL(filename, import.meta.url))).default
    const state = scope.run(() => component.setup(props, { expose() {}, emit(...event) { emitted.push(event) } }))
    return { state, props, backend, requests, errors, capacity, confirmations, emitted, confirm: handler => { confirm = handler }, intercept: handler => { intercept = handler },
        stop() { cleanup.forEach(fn => fn()); scope.stop() } }
}

// Compile the real control bindings, so tests exercise template event wiring as well as setup state.
function renderControl(filename, fixture, matches) {
    const file = fileURLToPath(new URL(filename, import.meta.url))
    const descriptor = parse(fs.readFileSync(file, 'utf8'), { filename: file }).descriptor
    const find = node => matches(node) ? node : (node.children || []).map(find).find(Boolean)
    const control = find(descriptor.template.ast)
    assert.ok(control, 'The requested control must exist in the component template')
    const template = compileTemplate({ source: control.loc.source, filename: file, id: 'control-test' })
    assert.deepEqual(template.errors, [])
    const compiled = ts.transpileModule(template.code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    const mod = { exports: {} }
    new Function('require', 'module', 'exports', compiled)(() => ({ ...vue, resolveComponent: name => ({ name }) }), mod, mod.exports)
    const context = vue.proxyRefs({ ...fixture.props, ...fixture.state })
    return () => mod.exports.render(context, [])
}

test('deferred refresh coalesces returns and waits for editing, rejecting obsolete in-flight responses', async t => {
    const scope = vue.effectScope(), active = vue.ref(true), blocked = vue.ref(false), key = vue.ref('scope')
    const requests = [], applied = []
    const refresh = scope.run(() => useDeferredTabRefresh({ active: () => active.value, scope: () => key.value, blocked: () => blocked.value,
        refresh: async isCurrent => { const pending = defer(); requests.push(pending); const value = await pending.promise; if (isCurrent()) applied.push(value) } }))
    t.after(() => scope.stop())
    active.value = false; active.value = true; await settle()
    assert.equal(requests.length, 1)
    blocked.value = true
    requests[0].resolve('stale'); await settle()
    assert.deepEqual(applied, [])
    await refresh.request(); assert.equal(requests.length, 1)
    blocked.value = false; await settle()
    requests[1].resolve('fresh'); await settle()
    assert.deepEqual(applied, ['fresh'])
    active.value = false; active.value = true; await settle()
    key.value = 'other'
    requests[2].resolve('wrong scope'); await settle()
    assert.deepEqual(applied, ['fresh'])
})

test('template refresh keeps dirty and new local templates while refreshing clean records and removing deleted ones', () => {
    const old = [{ id: 'dirty', name: 'old' }, { id: 'clean', name: 'old' }, { id: 'deleted', name: 'old' }]
    const local = [{ ...old[0], name: 'my edit' }, old[1], old[2], { id: 'new', name: 'new draft' }]
    const result = mergeProcessTemplateRefresh([{ id: 'dirty', name: 'remote edit' }, { id: 'clean', name: 'updated' }], local,
        new Map(old.map(item => [item.id, JSON.stringify(item)])))
    assert.deepEqual(result.templates, [{ id: 'clean', name: 'updated' }, { id: 'dirty', name: 'my edit' }, { id: 'new', name: 'new draft' }])
    assert.equal(JSON.parse(result.saved.get('dirty')).name, 'remote edit')
})

test('analysis tables expose route metadata and independently filter live plan details through the real controls', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.state.stationRouteOptions.value = [
        { id: 'A', name: 'Express arrival', type: 'Arrival', startNodeID: 'N1', endNodeID: 'N2' },
        { id: 'B', name: 'Freight departure', type: 'Departure', startNodeID: 'N2', endNodeID: 'N3' },
    ]
    f.state.stationRouteEndOptions.value = [{ id: 'E1', bindingNodeID: 'N1', segmentTag: 'West', sidingTag: '' }]
    f.state.stationPlanNodeNames.value = { N2: 'Track 2', N3: 'East' }
    f.state.trainOperationPlanTrains.value = [{ id: 'T1', trainNumber: 'T1', name: 'Fixed', trainType: '', isFixedOperation: true }, { id: 'T2', trainNumber: 'T2', name: 'Nonfixed', trainType: '', isFixedOperation: false }]
    f.state.trainOperationPlanMovements.value = [{ route: 'A', trainID: 'T1' }, { route: 'B', trainID: 'T2' }]
    assert.equal(f.state.occupationAnalysisRouteRows.value[0].startNodeName, 'West (E1)')
    assert.equal(f.state.bottleneckAnalysisRouteRows.value[0].endNodeName, 'Track 2 (N2)')
    assert.equal(f.state.bottleneckAnalysisRouteRows.value[1].routeType, 'departure')
    const controls = field => renderControl('./OperationPlan.vue', f, node => node.tag === 'OperationAnalysisRouteFilters' && node.loc.source.includes(`v-model="${field}"`))
    controls('occupationAnalysisRouteFilters')().props['onUpdate:modelValue']({ types: ['arrival'], startNodeIDs: ['N1'], endNodeIDs: ['N2'], description: ' EXPRESS ' })
    assert.equal(f.state.filteredOperationOccupationTimeTableRows.value[0].children[0].routeID, 'A')
    assert.equal(f.state.filteredOperationOccupationTimeTableRows.value.filter(row => row.rowType === 'group').length, 1)
    assert.equal(f.state.filteredOperationBottleneckAnalysisRows.value.length, 2)
    controls('bottleneckAnalysisRouteFilters')().props['onUpdate:modelValue']({ types: ['departure'], startNodeIDs: [], endNodeIDs: [], description: '' })
    assert.deepEqual(f.state.filteredOperationBottleneckAnalysisRows.value.map(row => row.routeID), ['B'])
    const table = name => renderControl('./OperationPlan.vue', f, node => node.tag === 'el-table' && node.loc.source.includes(`:data="${name}"`))().props.data
    assert.equal(table('filteredOperationOccupationTimeTableRows')[0].children[0].startNodeName, 'West (E1)')
    assert.deepEqual(table('filteredOperationBottleneckAnalysisRows').map(row => row.routeID), ['B'])
    f.state.bottleneckAnalysisRouteFilters.value.description = 'missing'
    assert.deepEqual(f.state.filteredOperationBottleneckAnalysisRows.value, [])
    assert.equal(f.state.operationBottleneckAnalysisEmptyText.value, 'operationPlan.analysisRouteFilters.empty')
    f.state.currentOperationPlanId.value = 'another-plan'; await settle()
    assert.deepEqual(f.state.occupationAnalysisRouteFilters.value, { types: [], startNodeIDs: [], endNodeIDs: [], description: '' })
    assert.deepEqual(f.state.bottleneckAnalysisRouteFilters.value, { types: [], startNodeIDs: [], endNodeIDs: [], description: '' })
})

test('analysis filters preserve saved occupation totals and bottleneck capacities in snapshot fallback', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.state.stationRouteOptions.value = [
        { id: 'A', name: 'Arrival', type: 'Arrival', startNodeID: 'N1', endNodeID: 'N2' },
        { id: 'B', name: 'Departure', type: 'Departure', startNodeID: 'N2', endNodeID: 'N1' },
    ]
    const row = (rowType, routeID, seconds) => ({ rowKey: `${rowType}:${routeID}`, rowType, routeID, routeName: routeID,
        operationCount: 1, cellDurations: { C: seconds }, interruptCellDurations: {} })
    f.state.operationAnalysisSnapshot.value = { cells: [], occupationTimeTableRows: [row('route', 'A', 100), row('fixed-total', '', 100), row('route', 'B', 200), row('total', '', 300), row('utilization', '', 0.5)],
        bottleneckAnalysisRows: [{ routeID: 'A', routeName: 'Arrival', throughputCapacity: 20 }, { routeID: 'B', routeName: 'Departure', throughputCapacity: 10 }], throughputSummaryRows: [] }
    f.state.usingOperationAnalysisSnapshot.value = true
    const before = structuredClone(vue.toRaw(f.state.operationAnalysisSnapshot.value))
    f.state.occupationAnalysisRouteFilters.value.types = ['arrival']
    f.state.bottleneckAnalysisRouteFilters.value.endNodeIDs = ['N2']
    const filtered = f.state.filteredOperationOccupationTimeTableRows.value
    assert.equal(filtered[0].children[0].routeType, 'arrival')
    assert.equal(filtered.find(row => row.rowType === 'total').cellDurations.C, 300)
    assert.equal(filtered.find(row => row.rowType === 'utilization').cellDurations.C, 0.5)
    assert.equal(f.state.filteredOperationBottleneckAnalysisRows.value[0].throughputCapacity, 20)
    assert.deepEqual(vue.toRaw(f.state.operationAnalysisSnapshot.value), before)
    f.state.occupationAnalysisRouteFilters.value.description = 'missing'
    assert.deepEqual(f.state.filteredOperationOccupationTimeTableRows.value, [])
    assert.equal(f.state.operationOccupationTimeTableEmptyText.value, 'operationPlan.analysisRouteFilters.empty')
})

test('operation plan return refreshes selector directories while retaining an unfinished train edit, then reloads details', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    assert.equal(f.state.trainOperationPlanTrains.value[0].name, 'Train')
    f.state.trainOperationPlanTrainEditingId.value = 'train'
    f.state.trainOperationPlanTrainForm.value = { ...f.state.trainOperationPlanTrains.value[0], name: 'Unsaved' }
    f.backend.plans.push({ operationPlanID: 'p2', name: 'New plan' })
    f.backend.routes = [{ id: 'r2', description: 'New route', type: 'Arrival' }]
    f.backend.trains[0].name = 'Backend updated'
    f.props.active = false; f.props.active = true; await settle()
    assert.deepEqual(f.state.operationPlanOptions.value.map(item => item.operationPlanID), ['p', 'p2'])
    assert.equal(f.state.stationRouteOptions.value[0].id, 'r2')
    assert.equal(f.state.trainOperationPlanTrainForm.value.name, 'Unsaved')
    assert.equal(f.state.trainOperationPlanTrains.value[0].name, 'Train')
    f.state.trainOperationPlanTrainEditingId.value = ''; await settle()
    assert.equal(f.state.trainOperationPlanTrains.value[0].name, 'Backend updated')
    assert.equal(f.state.currentOperationPlanId.value, 'p')
})

test('operation plan manual refresh updates the plan dropdown and keeps same-scope rows after a failed reload', async t => {
    t.mock.method(console, 'error', () => {})
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.backend.plans.push({ operationPlanID: 'p2', name: 'New plan' })
    await f.state.refreshOperationPlanData(); await settle()
    assert.equal(f.state.operationPlanOptions.value.length, 2)
    f.intercept((_method, url) => url.endsWith('/GetTrainOperationPlan') ? Promise.reject(new Error('offline')) : undefined)
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.state.trainOperationPlanTrains.value[0].id, 'train')
    assert.equal(f.state.currentOperationPlanId.value, 'p')
})

test('a train edit started during a background request rejects its response and reloads after cancellation', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    const pending = defer()
    f.intercept((_method, url) => url.endsWith('/GetTrainOperationPlan') ? pending.promise : undefined)
    f.props.active = false; f.props.active = true; await settle()
    f.state.trainOperationPlanTrainEditingId.value = 'train'
    f.state.trainOperationPlanTrainForm.value = { name: 'Editing' }
    pending.resolve({ data: { trains: [{ id: 'train', name: 'Stale' }], movements: [] } }); await settle()
    assert.equal(f.state.trainOperationPlanTrains.value[0].name, 'Train')
    assert.equal(f.state.trainOperationPlanTrainForm.value.name, 'Editing')
    f.intercept(undefined); f.backend.trains[0].name = 'Latest'
    f.state.trainOperationPlanTrainEditingId.value = ''; await settle()
    assert.equal(f.state.trainOperationPlanTrains.value[0].name, 'Latest')
})

test('reopening the operation plan route preview fetches the latest same-scheme layout', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    await f.state.loadRoutePickerLayoutPreview()
    f.backend.layout.metadata = { gridSettings: { spacing: 37 } }
    await f.state.loadRoutePickerLayoutPreview()
    assert.equal(f.state.routePickerLayoutGridSpacing.value, 37)
    assert.equal(f.requests.filter(request => request.url.endsWith('/GetJson')).length, 2)
})

test('process editor refreshes route choices and saved templates while preserving the selected local draft', async t => {
    const f = componentFixture('./components/OperationProcessEditor.vue'); t.after(f.stop); await settle()
    f.state.current.value.name = 'My draft'
    f.backend.templates.push({ ...f.backend.templates[0], id: 'new-template', name: 'New saved template' })
    f.backend.catalog.routes.push({ id: 'r2', name: 'New route', type: 'Dwelling', startNodeID: null, endNodeID: null })
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.state.current.value.id, 'template')
    assert.equal(f.state.current.value.name, 'My draft')
    assert.equal(f.state.templates.value.length, 2)
    assert.equal(f.state.catalog.value.routes.length, 2)
})

test('model solving return refreshes plan options without replacing an open JSON edit or saved task choices', async t => {
    const f = componentFixture('./ModelSolving.vue'); t.after(f.stop); await settle()
    await f.state.selectJob('j'); await settle()
    f.state.inputEditorVisible.value = true
    f.state.editingInputJson.value = '{"local":true}'
    f.backend.plans.push({ operationPlanID: 'p2', name: 'New plan' })
    f.backend.job.name = 'Remote name'; f.backend.job.revision = 2
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.state.operationPlans.value.length, 2)
    assert.equal(f.state.taskName.value, 'Draft task')
    assert.equal(f.state.editingInputJson.value, '{"local":true}')
    assert.equal(f.state.operationPlanId.value, 'p')
    assert.equal(f.state.selectedModelId.value, 'm')
    assert.equal(f.requests.filter(request => request.method === 'put').length, 0)
    f.state.inputEditorVisible.value = false
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.state.taskName.value, 'Remote name')
    assert.equal(f.state.currentJob.value.revision, 2)
})

test('task manager batch delete confirms once, flushes drafts and clears deleted task details', async t => {
    const f = componentFixture('./ModelSolving.vue'); t.after(f.stop); await settle()
    await f.state.selectJob('j'); await settle()
    const removed = []
    f.state.jobManager.value = { removeFromSelection: ids => removed.push(...ids), refresh: async () => {} }
    f.state.taskName.value = 'Changed draft'
    const control = renderControl('./ModelSolving.vue', f, node => node.tag === 'SolveJobManager')
    await control().props.onDeleteSelected([
        f.state.currentJob.value,
        { jobId: 'k', instanceId: 'i', status: 'completed' },
        { jobId: 'k', instanceId: 'i', status: 'completed' },
        { jobId: 'running', instanceId: 'i', status: 'running' },
        { jobId: 'foreign', instanceId: 'other', status: 'completed' },
    ])
    assert.equal(f.confirmations.length, 1)
    assert.deepEqual(f.requests.filter(item => item.method === 'delete').map(item => item.url), ['/api/capacity-agents/jobs/j', '/api/capacity-agents/jobs/k'])
    const saved = f.requests.findIndex(item => item.method === 'put')
    const deleted = f.requests.findIndex(item => item.method === 'delete')
    assert.ok(saved >= 0 && saved < deleted, 'Finish pending draft saves before deletion')
    assert.deepEqual(removed, ['j', 'k'])
    assert.equal(f.state.currentJob.value, null)
    assert.equal(f.state.selectedJobId.value, '')
    assert.equal(f.state.managementBusy.value, false)
})

test('batch deletion continues after failures and keeps failed tasks selected', async t => {
    const f = componentFixture('./ModelSolving.vue'); t.after(f.stop); await settle()
    const removed = []
    f.state.jobManager.value = { removeFromSelection: ids => removed.push(...ids), refresh: async () => {} }
    f.intercept((method, url) => {
        if (method === 'delete' && url.endsWith('/first')) return Promise.reject({ response: { status: 409, data: { message: 'Task is running' } } })
        if (method === 'delete' && url.endsWith('/gone')) return Promise.reject({ response: { status: 404 } })
    })
    await f.state.deleteSelectedJobs(['first', 'second', 'gone'].map(jobId => ({ jobId, instanceId: 'i', status: 'completed' })))
    assert.equal(f.requests.filter(item => item.method === 'delete').length, 3)
    assert.deepEqual(removed, ['second', 'gone'])
    const message = f.errors.find(item => item.kind === 'warning')?.message
    assert.match(message.message, /deleteSelectedPartial/)
    assert.match(message.message, /first: Task is running/)
    assert.equal(f.state.managementBusy.value, false)
})

test('batch deletion cancellation sends no deletes and navigation stops remaining requests', async t => {
    const f = componentFixture('./ModelSolving.vue'); t.after(f.stop); await settle()
    const jobs = ['one', 'two'].map(jobId => ({ jobId, instanceId: 'i', status: 'completed' }))
    f.confirm(async () => { throw new Error('cancel') })
    await f.state.deleteSelectedJobs(jobs)
    assert.equal(f.requests.filter(item => item.method === 'delete').length, 0)
    f.confirm(async () => {})
    const pending = defer()
    f.intercept((method, url) => method === 'delete' && url.endsWith('/one') ? pending.promise : undefined)
    const deleting = f.state.deleteSelectedJobs(jobs)
    await settle()
    assert.equal(f.state.managementBusy.value, true)
    f.props.selectedInstanceId = 'other'
    pending.resolve({}); await deleting
    assert.equal(f.requests.filter(item => item.method === 'delete').length, 1)
    assert.equal(f.state.managementBusy.value, false)
})

test('deleted plan selections are reconciled after a pending editor draft is cancelled', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.state.trainOperationPlanTrainEditingId.value = 'train'
    f.state.trainOperationPlanTrainForm.value = { name: 'Draft in removed plan' }
    f.backend.plans = [{ operationPlanID: 'replacement', name: 'Replacement' }]
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.state.currentOperationPlanId.value, 'p')
    assert.equal(f.state.trainOperationPlanTrainForm.value.name, 'Draft in removed plan')
    f.state.trainOperationPlanTrainEditingId.value = ''; await settle()
    assert.equal(f.state.currentOperationPlanId.value, 'replacement')
    assert.equal(f.state.trainOperationPlanTrains.value[0].id, 'train')
})

test('returning to the inner plan view refreshes its plan and train data', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.backend.trains[0].name = 'Changed while in templates'
    f.backend.plans[0].name = 'Renamed plan'
    f.state.activeOperationPlanTab.value = 'trainOperationPlan'; await settle()
    assert.equal(f.state.trainOperationPlanTrains.value[0].name, 'Changed while in templates')
    assert.equal(f.state.operationPlanOptions.value[0].name, 'Renamed plan')
})

test('process template refresh waits for an in-flight save and preserves locally added templates', async t => {
    const f = componentFixture('./components/OperationProcessEditor.vue'); t.after(f.stop); await settle()
    f.state.templates.value.push({ ...f.backend.templates[0], id: 'local', name: 'Unsaved new template' })
    f.state.saving.value = true
    const before = f.requests.length
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.requests.length, before)
    f.backend.templates[0].name = 'Server update'
    f.state.saving.value = false; await settle()
    assert.equal(f.state.templates.value.find(item => item.id === 'template').name, 'Server update')
    assert.equal(f.state.templates.value.find(item => item.id === 'local').name, 'Unsaved new template')
})

test('model task details arriving after a local edit cannot replace that edit', async t => {
    const f = componentFixture('./ModelSolving.vue'); t.after(f.stop); await settle()
    await f.state.selectJob('j'); await settle()
    const pending = defer()
    f.intercept((_method, url) => url.endsWith('/jobs/j') ? pending.promise : undefined)
    f.props.active = false; f.props.active = true; await settle()
    f.state.taskName.value = 'My newer edit'
    pending.resolve({ data: { ...f.backend.job, name: 'Late remote name', revision: 2 } }); await settle()
    assert.equal(f.state.taskName.value, 'My newer edit')
    assert.equal(f.state.currentJob.value.revision, 1)
    f.intercept(undefined)
    await f.state.flushDraft()
})

test('nonempty chart resource reloads do not autosave derived subtable layouts or block subsequent returns', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.state.activeOperationPlanTab.value = 'operationOccupationTimeTable'; await settle()
    assert.equal(f.state.operationOccupationTimeSubTables.value[0].id, 'sub')
    assert.equal(f.state.occupationSubTablesDirty.value, false)
    assert.equal(f.state.planRefreshBlocked.value, false)
    assert.equal(f.state.loadingOperationOccupationTimeSubTableSettings.value, false)
    assert.equal(f.requests.filter(request => request.method === 'put').length, 0)
    const before = f.requests.filter(request => request.url.endsWith('/GetTrainOperationPlan')).length
    f.backend.chartResources.cells[0].name = 'Updated Cell'
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.state.stationLayoutCells.value[0].name, 'Updated Cell')
    assert.equal(f.state.planRefreshBlocked.value, false)
    assert.equal(f.requests.filter(request => request.url.endsWith('/GetTrainOperationPlan')).length, before + 1)
    assert.equal(f.requests.filter(request => request.method === 'put').length, 0)
})

test('plan charts share station geometry and preserve explicit page order across resource reloads', async t => {
    const nodes = [
        ['east', 110, 6], ['westLow', 10, 80], ['b2', 70, 60], ['a2', 50, 60],
        ['westHigh', 10, 10], ['b1', 70, 30], ['a1', 50, 30], ['center', 60, 4],
    ].map(([id, x, y]) => ({ id, x, y }))
    const tracks = [
        { id: 'two', name: 'II', fromNodeID: 'a2', toNodeID: 'b2' },
        { id: 'one', name: 'I', fromNodeID: 'a1', toNodeID: 'b1' },
        { id: 'west2', fromNodeID: 'westLow', toNodeID: 'a2' },
        { id: 'west1', x1: 10, y1: 10, x2: 50, y2: 30 },
        { id: 'east1', fromNodeID: 'b1', toNodeID: 'east' },
    ]
    const cells = [
        ['E', 'east1'], ['U', 'unavailable'], ['T2', 'two'], ['WL', 'west2'],
        ['T1', 'one,east1'], ['WH', 'west1'],
    ].map(([id, linkIDList]) => ({ id, linkIDList }))
    const f = componentFixture('./OperationPlan.vue', { chartResources: { nodes, tracks, cells }, subTables: [] })
    t.after(f.stop); await settle()
    f.intercept((_method, url) => {
        if (url.endsWith('/GetStationPlanCharts')) return Promise.resolve({ data: { isConfigured: false, charts: [] } })
        if (url.endsWith('/GetTrainOperationPlan')) return Promise.resolve({ data: {
            trains: f.backend.trains, movements: [['east', 'westLow'], ['a2', 'westHigh'], ['center', 'b1']]
                .map(([startNodeID, endNodeID], i) => ({ trainID: 'train', movementID: String(i), startNodeID, endNodeID,
                    earliestStartTime: '00:01', latestEndTime: '00:02' })),
        } })
    })
    f.state.activeOperationPlanTab.value = 'stationPlanView'; await settle()
    await f.state.loadTrainOperationPlan(); await settle()
    const axis = () => f.state.stationPlanRows.value.map(row => row.sourceID)
    const occupancy = () => f.state.resourceOccupancyChartRows.value.map(row => row.cellID)
    const tables = () => f.state.operationOccupationTimeSubTables.value.map(table => [...table.cellIds])
    assert.deepEqual(axis(), ['westHigh', 'westLow', 'one', 'two', 'center', 'east'])
    assert.deepEqual(occupancy(), ['WH', 'WL', 'T1', 'T2', 'E', 'U'])
    assert.deepEqual(tables(), [['WH', 'WL'], ['T1', 'T2'], ['E', 'U']])
    assert.equal(f.state.occupationSubTablesDirty.value, false)
    assert.equal(f.requests.some(request => request.url.endsWith('/SaveOperationOccupationTimeSubTables')), false)

    f.state.applyStationPlanCharts([{ chartID: 's1', chartName: 'Saved', endpointNodeIDs: ['east', 'b2', 'westHigh'] }], 's1')
    f.state.selectResourceOccupancyChartCells(['U', 'WH', 'E'])
    f.backend.subTables = [{ subTableID: 'old', subTableName: 'Manual', cellIDs: ['T2', 'WH', 'E'] }]
    f.backend.chartResources.cells.reverse()
    await f.state.loadOperationPlanChartResources('i', 's', f.state.operationPlanChartLoadVersion)
    await f.state.loadOperationOccupationTimeSubTableSettings('i', 's')
    assert.deepEqual(axis(), ['east', 'two', 'westHigh'])
    assert.deepEqual(occupancy(), ['U', 'WH', 'E'])
    assert.deepEqual(f.state.activeOperationOccupationTimeSubTableCells.value.map(cell => cell.id), ['T2', 'WH', 'E'])
    await settle()
    f.state.restoreDefaultOccupationTimeSubTables(); await settle()
    assert.deepEqual(tables(), [['WH', 'WL'], ['T1', 'T2'], ['E', 'U']])
    assert.equal(f.state.occupationSubTablesDirty.value, true)
    f.backend.subTables = []
    await f.state.saveOperationOccupationTimeSubTableSettingsNow()
    assert.deepEqual(f.requests.findLast(request => request.url.endsWith('/SaveOperationOccupationTimeSubTables')).config.subTables, [])
    assert.equal(f.state.occupationSubTablesDirty.value, false)

    f.state.operationAnalysisSnapshot.value = { cells: [{ id: 'T2' }, { id: 'T1' }] }
    f.state.usingOperationAnalysisSnapshot.value = true; await settle()
    assert.deepEqual(tables(), [[], ['T1', 'T2'], []])
})

test('station plan chart filters find tracks and nodes and keep hidden selections when saving', async t => {
    const nodes = [
        { id: 'a', name: 'North Switch', x: 20, y: 10 },
        { id: 'b', name: 'South Switch', x: 40, y: 10 },
        { id: 'c', name: 'North Spare', x: 65, y: 10 },
        { id: 'd', name: 'East Exit', x: 75, y: 20 },
    ]
    const tracks = [{ id: 'main', name: 'Main Platform', fromNodeID: 'a', toNodeID: 'b' }]
    const f = componentFixture('./OperationPlan.vue', { chartResources: { nodes, tracks, cells: [] } })
    t.after(f.stop); await settle()
    f.intercept((_method, url, config) => {
        if (url.endsWith('/GetStationPlanCharts')) return Promise.resolve({ data: { isConfigured: false, charts: [] } })
        if (url.endsWith('/SaveStationPlanCharts')) return Promise.resolve({ data: { isConfigured: true, charts: config.charts } })
        if (url.endsWith('/GetTrainOperationPlan')) return Promise.resolve({ data: { trains: f.backend.trains,
            movements: [{ trainID: 'train', movementID: 'm', startNodeID: 'a', endNodeID: 'd',
                earliestStartTime: '00:01', latestEndTime: '00:02' }],
        } })
    })
    const state = f.state
    state.activeOperationPlanTab.value = 'stationPlanView'; await settle()
    await state.loadTrainOperationPlan(); await settle()
    state.openStationPlanSettings(true)
    assert.equal(state.stationPlanSettingsVisible.value, true)

    const search = renderControl('./OperationPlan.vue', f, node => node.tag === 'el-input' && node.loc.source.includes('v-model="stationPlanAxisSearch"'))
    const usedOnly = renderControl('./OperationPlan.vue', f, node => node.tag === 'ActionButton' && node.loc.source.includes('operationPlan.stationPlanCharts.usedNodesOnly'))
    const query = value => search().props['onUpdate:modelValue'](value)
    const visible = () => state.stationPlanVisibleAxisDraft.value.map(row => row.sourceID)
    assert.deepEqual(visible(), ['main', 'c', 'd'])
    query('  PLATFORM  ')
    assert.deepEqual(visible(), ['main'])
    query(' north ')
    assert.deepEqual(visible(), ['main', 'c'])
    query('spare')
    state.selectStationPlanRows(true)
    usedOnly().props.onClick()
    assert.deepEqual(visible(), [])
    assert.equal(usedOnly().props.active, true)
    usedOnly().props.onClick()
    assert.deepEqual(visible(), ['c'])
    usedOnly().props.onClick()
    query('north')
    assert.deepEqual(visible(), ['main'])
    query('')
    assert.deepEqual(visible(), ['main', 'd'])
    state.selectStationPlanRows(true)
    state.selectStationPlanRows(false)
    assert.deepEqual([...state.stationPlanNodeDraft.value], ['c'])
    state.selectStationPlanRows(true)
    state.moveStationPlanAxisRow(0, 1)
    assert.deepEqual(visible(), ['d', 'main'])
    query('platform')
    await state.saveStationPlanSettings()
    const saved = f.requests.find(request => request.url.endsWith('/SaveStationPlanCharts'))
    assert.deepEqual(saved.config.charts.at(-1).endpointNodeIDs, ['d', 'c', 'a', 'b'])

    state.openStationPlanSettings(true)
    assert.deepEqual(visible(), ['main', 'c', 'd'])
})

test('simulation derives the shared default tables without saving over the plan', async t => {
    const layout = {
        nodes: [{ id: 'w', x: -60, y: 10 }, { id: 'a', x: -10, y: 20 },
            { id: 'b', x: 10, y: 20 }, { id: 'e', x: 60, y: 30 }],
        tracks: [{ id: 'exit', fromNodeID: 'b', toNodeID: 'e' },
            { id: 'track', name: 'I', fromNodeID: 'a', toNodeID: 'b' }, { id: 'entry', fromNodeID: 'w', toNodeID: 'a' }],
        cells: [{ id: 'E', linkIDList: 'exit' }, { id: 'T', linkIDList: 'track' }, { id: 'W', linkIDList: 'entry' }],
    }
    const f = componentFixture('./OperationSimulation.vue', { layout, subTables: [] })
    t.after(f.stop); await settle()
    await f.state.refreshSimulationData(); await settle()
    assert.deepEqual(f.errors, [])
    assert.deepEqual(f.state.ganttSubTables.value.map(table => table.cellIds), [['W'], ['T'], ['E']])
    assert.equal(f.state.ganttSubTableSaveRevision, 0)
    assert.equal(f.state.ganttSubTableSaveTimer, null)
    f.backend.subTables = [{ subTableID: 'custom', subTableName: 'Custom', cellIDs: ['E', 'W'] }]
    await f.state.loadGanttSubTableSettings()
    assert.deepEqual(f.state.activeGanttSubTableCells.value.map(cell => cell.id), ['E', 'W'])
})

test('a remotely deleted shared station selection remains unchanged on return', async t => {
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.backend.schemes = [{ id: 'other', name: 'Other station' }]
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.capacity.stationSchemeId('i'), 's')
    assert.equal(f.state.currentOperationPlanId.value, 'p')
    assert.equal(f.state.trainOperationPlanTrains.value[0].id, 'train')
    assert.equal(f.state.stationSchemeOptions.value[0].id, 'other')
})

test('failed subtable and bottleneck saves keep drafts and postpone backend detail replacement', async t => {
    t.mock.method(console, 'error', () => {})
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.intercept((method) => method === 'put' ? Promise.reject(new Error('offline')) : undefined)
    f.state.operationOccupationTimeSubTables.value[0].name = 'Unsaved subtable'
    await settle()
    await f.state.saveOperationOccupationTimeSubTableSettingsNow()
    f.state.operationBottleneckSummaryCategories.value = [{ id: 'category', name: 'Unsaved category', routeIDs: ['r1'], sortOrder: 0 }]
    await f.state.saveOperationBottleneckSummaryCategoriesNow()
    const before = f.requests.filter(request => request.url.endsWith('/GetTrainOperationPlan')).length
    f.backend.trains[0].name = 'Remote changed'
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.state.occupationSubTablesDirty.value, true)
    assert.equal(f.state.bottleneckCategoriesDirty.value, true)
    assert.equal(f.state.operationOccupationTimeSubTables.value[0].name, 'Unsaved subtable')
    assert.equal(f.state.operationBottleneckSummaryCategories.value[0].name, 'Unsaved category')
    assert.equal(f.requests.filter(request => request.url.endsWith('/GetTrainOperationPlan')).length, before)
})

test('late agent polling responses cannot overwrite the newer list loaded on return', async t => {
    const f = componentFixture('./ModelSolving.vue'); t.after(f.stop); await settle()
    const first = defer(), second = defer()
    let count = 0
    f.intercept((_method, url) => url === '/api/capacity-agents' ? (++count === 1 ? first.promise : second.promise) : undefined)
    const oldPoll = f.state.loadAgents(true)
    f.props.active = false; f.props.active = true; await settle()
    second.resolve({ data: [{ agentId: 'new', models: [{ id: 'new-model', name: 'New model' }], isConnected: true }] })
    await settle()
    first.resolve({ data: [{ agentId: 'old', models: [{ id: 'old-model', name: 'Old model' }], isConnected: true }] })
    await oldPoll; await settle()
    assert.equal(f.state.agents.value[0].agentId, 'new')
    assert.equal(f.state.agents.value[0].models[0].id, 'new-model')
})

test('agent selection remains on the chosen dropdown value when polling replaces the previously clicked table row', async t => {
    const agent = (id, models) => ({ agentId: id, name: id, isConnected: true, canUse: true, isAvailable: true,
        models: models.map(id => ({ id, name: id, version: '1' })) })
    const f = componentFixture('./ModelSolving.vue', { agents: [agent('a', ['m']), agent('b', ['m', 'b-model'])] })
    t.after(f.stop); await settle()
    await f.state.selectJob('j'); await f.state.loadAgents(true); await settle()
    const table = renderControl('./ModelSolving.vue', f, node => node.tag === 'el-table')
    const dropdown = renderControl('./ModelSolving.vue', f, node => node.tag === 'el-select' &&
        node.props.some(prop => prop.type === 7 && prop.name === 'model' && prop.exp?.content === 'selectedAgentId'))
    const clickRow = row => {
        // Element Plus emits both events on a user click; only a user action may change the Agent.
        table().props.onCurrentChange?.(row)
        table().props.onRowClick?.(row)
    }
    f.state.agentManagerVisible.value = true
    clickRow(f.state.agents.value[0])
    dropdown().props['onUpdate:modelValue']('b')
    dropdown().props.onChange('b')
    assert.equal(f.state.selectedModelId.value, 'm', 'A model supported by both Agents stays selected')
    f.state.selectedModelId.value = 'b-model'
    f.state.agentManagerVisible.value = false
    for (let i = 0; i < 3; i++) {
        const oldRow = f.state.agents.value[0]
        await f.state.loadAgents(true); await settle()
        const refreshedOldRow = f.state.agents.value[0]
        assert.notEqual(refreshedOldRow, oldRow, 'Polling replaces row objects')
        // A retained table instance can emit this programmatic event after the dialog closes.
        table().props.onCurrentChange?.(refreshedOldRow, oldRow)
        assert.equal(f.state.selectedAgentId.value, 'b')
        assert.equal(f.state.selectedModelId.value, 'b-model')
        assert.equal(table().props['current-row-key'], 'b')
    }
    await f.state.flushDraft()
    const saved = f.requests.filter(request => request.method === 'put').at(-1).config
    assert.equal(saved.agentId, 'b')
    assert.equal(saved.modelId, 'b-model')
    clickRow(f.state.agents.value[0])
    assert.equal(f.state.selectedAgentId.value, 'a', 'An explicit table row click still switches Agent')
    assert.equal(f.state.selectedModelId.value, 'm', 'An incompatible model is replaced on explicit selection')
})

test('agent table clicks respect connection, access, availability and locked task state', async t => {
    const agent = id => ({ agentId: id, name: id, isConnected: true, canUse: true, isAvailable: true,
        models: [{ id: 'm', name: 'Model', version: '1' }] })
    const f = componentFixture('./ModelSolving.vue', { agents: [agent('a'), agent('b')] })
    t.after(f.stop); await settle()
    await f.state.selectJob('j'); await f.state.loadAgents(true); await settle()
    const table = renderControl('./ModelSolving.vue', f, node => node.tag === 'el-table')
    const click = row => { table().props.onCurrentChange?.(row); table().props.onRowClick?.(row) }
    for (const flag of ['isConnected', 'canUse', 'isAvailable']) {
        click({ ...f.state.agents.value[1], [flag]: false })
        assert.equal(f.state.selectedAgentId.value, 'a')
        assert.equal(f.state.selectedModelId.value, 'm')
    }
    f.state.currentJob.value = { ...f.state.currentJob.value, status: 'running' }
    click(f.state.agents.value[1])
    assert.equal(f.state.selectedAgentId.value, 'a')
    assert.equal(f.state.selectedModelId.value, 'm')
})

test('retrying another user task requires the selected Agent permission even for administrators', async t => {
    const f = componentFixture('./ModelSolving.vue', {
        auth: { isAdmin: true, username: 'admin' },
        agents: [{ agentId: 'a', name: 'Private Agent', isConnected: true, canUse: false, isAvailable: true,
            models: [{ id: 'm', name: 'Model', version: '1' }] }],
        job: { jobId: 'j', instanceId: 'i', stationSchemeId: 's', sourceOperationPlanId: 'p', status: 'completed',
            requestedBy: 'another-user', name: 'Shared task', revision: 1, agentId: 'a', modelId: 'm', settings: {} },
    })
    t.after(f.stop); await settle()
    await f.state.selectJob('j'); await f.state.loadAgents(true); await settle()
    assert.equal(f.state.canSubmit.value, false)
    await f.state.submitJob()
    assert.equal(f.requests.some(request => request.url.endsWith('/jobs/j/start')), false, 'inaccessible Agent cannot be submitted through the handler')
    f.backend.agents[0].canUse = true
    await f.state.loadAgents(true); await settle()
    assert.equal(f.state.canSubmit.value, true, 'the server may explicitly grant Agent access to the administrator')
    f.backend.agents[0].isAvailable = false
    await f.state.loadAgents(true); await settle()
    assert.equal(f.state.canSubmit.value, false, 'Agent availability still applies')
})

test('an analysis queue save failure keeps dirty analysis settings from being replaced on return', async t => {
    t.mock.method(console, 'error', () => {})
    const f = componentFixture('./OperationPlan.vue'); t.after(f.stop); await settle()
    f.intercept((method, url) => method === 'put' && url.endsWith('/SaveOperationAnalysisResult') ? Promise.reject(new Error('offline')) : undefined)
    f.state.analysisDraftDirty.value = true
    const payload = { instanceID: 'i', stationSchemeID: 's', operationPlanID: 'p', totalTimeSeconds: 123,
        cells: [], occupationTimeTableRows: [], bottleneckAnalysisRows: [], throughputSummaryRows: [] }
    f.state.analysisSaveQueue.schedule(f.state.operationPlanScopeKey.value,
        { payload, scopeKey: f.state.operationPlanScopeKey.value, signature: JSON.stringify(payload), epoch: 0, editRevision: 0 }, 100000)
    await f.state.analysisSaveQueue.flush()
    const before = f.requests.filter(request => request.url.endsWith('/GetTrainOperationPlan')).length
    f.props.active = false; f.props.active = true; await settle()
    assert.equal(f.state.analysisDraftDirty.value, true)
    assert.equal(f.state.planRefreshBlocked.value, true)
    assert.equal(f.requests.filter(request => request.url.endsWith('/GetTrainOperationPlan')).length, before)
})

test('connecting process activities infers intervals, preserves manual overrides and never merges anchored ends', async t => {
    const f = await processDurationFixture(t)
    const model = f.state.current.value
    const [arrival, dwelling] = model.activities
    dwelling.type = 'Dwelling'; dwelling.routeList = ['D']
    f.state.catalog.value.routes.push({ id: 'D', name: 'Track', type: 'Dwelling', startNodeID: 'N1', endNodeID: 'N2' })
    await settle()
    f.state.addPrecedence()
    f.state.activateEvent(arrival.endEvent, arrival.id, 'end')
    f.state.activateEvent(dwelling.startEvent, dwelling.id, 'start')
    const link = model.precedences[0]
    assert.equal(link.isExact, true)
    const arrivalEnd = model.events.find(event => event.id === arrival.endEvent)
    assert.deepEqual(arrivalEnd.anchorList, model.events.find(event => event.id === dwelling.startEvent).anchorList)
    link.isExact = false; link.interval = 2; await settle()
    assert.equal(link.isExact, false)
    model.precedences = []; await settle()
    model.anchors.push({ id: 'manual', name: 'Manual', routeIDs: ['D'] })
    arrivalEnd.anchorList = ['manual']; await settle()
    f.state.addPrecedence()
    f.state.activateEvent(arrival.endEvent, arrival.id, 'end')
    f.state.activateEvent(dwelling.startEvent, dwelling.id, 'start')
    await settle()
    assert.deepEqual(arrivalEnd.anchorList, ['manual'])
    const control = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'el-select' && node.loc.source.includes('v-model="selectedPrecedence.followingEvent"'))
    control().props['onUpdate:modelValue'](arrival.startEvent)
    control().props.onChange(arrival.startEvent)
    assert.equal(model.precedences[0].isExact, false)
    assert.deepEqual(model.events.find(event => event.id === arrival.startEvent).anchorList, ['manual'])
})

test('route choices filter by type, put feasible routes first and preserve same-type incompatible selections', async t => {
    const f = await processDurationFixture(t)
    const model = f.state.current.value, activity = f.state.selectedActivity.value
    f.state.catalog.value = { nodes: [], routes: [
        { id: 'r2', name: 'Incompatible', type: 'Arrival', startNodeID: 'N3', endNodeID: 'N4' },
        { id: 'r1', name: 'Compatible', type: 'Arrival', startNodeID: 'N1', endNodeID: 'N2' },
        { id: 'r3', name: 'Also compatible', type: 'Arrival', startNodeID: 'N2', endNodeID: 'N1' },
        { id: 'r4', name: 'Departure', type: 'Departure', startNodeID: 'N2', endNodeID: 'N4' },
        { id: 'D', name: 'Track', type: 'Dwelling', startNodeID: 'N1', endNodeID: 'N2' },
    ] }
    model.anchors = [{ id: 'a', name: 'Anchor', routeIDs: ['D'] }]
    const start = model.events.find(event => event.id === activity.startEvent)
    start.anchorList = ['a']
    assert.ok(f.state.feasibleRouteIDs.value.has('r1'))
    assert.ok(!f.state.feasibleRouteIDs.value.has('r2'))
    assert.deepEqual(f.state.activityRouteOptions.value.map(route => route.id), ['r1', 'r3', 'r2'])
    assert.deepEqual(f.state.catalog.value.routes.map(route => route.id), ['r2', 'r1', 'r3', 'r4', 'D'])
    start.anchorList = []
    assert.deepEqual(f.state.activityRouteOptions.value.map(route => route.id), ['r2', 'r1', 'r3'])
    start.anchorList = ['a']
    assert.deepEqual(f.state.activityRouteOptions.value.map(route => route.id), ['r1', 'r3', 'r2'])
    const picker = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'el-select' && node.loc.source.includes('v-model="selectedActivity.routeList"'))
    picker().props['onUpdate:modelValue'](['r2']); picker().props.onChange(['r2'])
    assert.deepEqual(start.anchorList, ['a'])
    assert.deepEqual(f.state.infeasibleSelectedRoutes.value, ['r2'])
    f.state.changeActivityType('Arrival')
    assert.deepEqual(activity.routeList, ['r2'])
    f.state.setRouteAnchor('r2', 'startAnchor', 'a')
    await f.state.saveTemplate()
    const saved = f.requests.findLast(request => request.url.endsWith('/UpdateTemplate')).config
    assert.deepEqual(saved.activities[0].routeList, ['r2'])
    assert.deepEqual(saved.events.find(event => event.id === start.id).anchorList, ['a'])
    assert.equal(saved.routeAnchors.find(binding => binding.routeID === 'r2').startAnchor, 'a')
    f.state.changeActivityType('Departure')
    assert.deepEqual(f.state.activityRouteOptions.value.map(route => route.id), ['r4'])
    assert.deepEqual(f.state.selectedActivity.value.routeList, [])
    assert.equal(f.state.selectedActivity.value.selectedRoute, null)
    f.state.catalog.value.routes.push({ id: 'D2', name: 'Another track', type: 'Dwelling', startNodeID: 'N3', endNodeID: 'N4' })
    f.state.changeActivityType('Dwelling')
    picker().props['onUpdate:modelValue'](['D']); picker().props.onChange(['D'])
    assert.deepEqual(f.state.current.value.anchors.find(anchor => anchor.dwellingActivityID === activity.id).routeIDs, ['D'])
    assert.deepEqual(f.state.activityRouteOptions.value.map(route => route.id), ['D', 'D2'])
    assert.ok(f.state.feasibleRouteIDs.value.has('D2'), 'unselected dwelling routes are not constrained by the anchor they will define')
    picker().props['onUpdate:modelValue'](['D2']); picker().props.onChange(['D2'])
    assert.deepEqual(f.state.infeasibleSelectedRoutes.value, [])
    assert.deepEqual(f.state.current.value.anchors.find(anchor => anchor.dwellingActivityID === activity.id).routeIDs, ['D2'])
})

test('feasibility button checks the unsaved draft on the backend and locates reported conflicts', async t => {
    const f = await processDurationFixture(t)
    f.state.current.value.name = 'Unsaved draft'
    await settle()
    const before = JSON.stringify(f.state.current.value)
    const issue = { category: 'resource', severity: 'error', message: 'Release requires 180 seconds', activityIDs: ['other'], eventIDs: [], routeIDs: ['r2'], cellIDs: ['YQ'] }
    f.intercept((method, url, config) => url.endsWith('/CheckFeasibility') ? Promise.resolve({ data: {
        status: 'infeasible', summary: 'Conflicting resource clearance', issues: [issue], schedule: [],
        calculationParameterSetID: config.calculationParameterSetID, calculationParameterSetName: 'Default', elapsedMilliseconds: 5, checkedCombinations: 1,
    } }) : undefined)
    const button = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'ActionButton' && node.loc.source.includes('@click="openFeasibilityDialog"'))
    assert.equal(button().props.disabled, false)
    await button().props.onClick()
    assert.equal(f.state.feasibilityResult.value.status, 'infeasible')
    const request = f.requests.find(request => request.url.endsWith('/CheckFeasibility'))
    assert.equal(request.method, 'post')
    assert.equal(request.config.template.name, 'Unsaved draft')
    assert.equal(request.config.calculationParameterSetID, 'default')
    assert.equal(JSON.stringify(f.state.current.value), before)
    assert.equal(f.requests.some(request => /CreateTemplate|UpdateTemplate/.test(request.url)), false)
    const report = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'ProcessFeasibilityReport')
    assert.deepEqual(report().props.result, f.state.feasibilityResult.value)
    const reportFilename = './components/ProcessFeasibilityReport.vue'
    const reportFixture = componentFixture(reportFilename, {}, report().props)
    t.after(reportFixture.stop)
    const alert = renderControl(reportFilename, reportFixture, node => node.tag === 'el-alert')
    assert.equal(alert().props.type, 'error')
    assert.equal(alert().props.title, 'Conflicting resource clearance')
    f.state.feasibilityResult.value.status = 'unknown'
    assert.equal(alert().props.type, 'warning')
    f.state.feasibilityResult.value.status = 'feasible'
    assert.equal(alert().props.type, 'success')
    report().props['on-locate'](issue)
    assert.equal(f.state.feasibilityVisible.value, false)
    assert.equal(f.state.selectedActivity.value.id, 'other')
})

test('cancelled and stale feasibility responses cannot replace current draft results', async t => {
    const f = await processDurationFixture(t)
    const first = defer(), second = defer()
    let calls = 0
    f.intercept((method, url) => url.endsWith('/CheckFeasibility') ? (++calls === 1 ? first.promise : second.promise) : undefined)
    const pending = f.state.openFeasibilityDialog()
    await settle()
    assert.equal(f.state.feasibilityChecking.value, true)
    f.state.closeFeasibilityDialog()
    const next = f.state.openFeasibilityDialog()
    await settle()
    second.resolve({ data: { status: 'unknown', summary: 'Missing parameters', issues: [], schedule: [] } })
    await next
    first.resolve({ data: { status: 'feasible', summary: 'Obsolete', issues: [], schedule: [] } })
    await pending
    assert.equal(f.state.feasibilityResult.value.summary, 'Missing parameters')
    f.state.current.value.activities[0].minDuration = 9
    await settle()
    assert.equal(f.state.feasibilityVisible.value, false)
    assert.equal(f.state.feasibilityResult.value, null)
})

test('feasibility failures are shown without saving and the demo cannot invoke backend checking', async t => {
    const f = await processDurationFixture(t)
    f.intercept((method, url) => url.endsWith('/CheckFeasibility') ? Promise.reject(new Error('Backend unavailable')) : undefined)
    await f.state.openFeasibilityDialog()
    assert.equal(f.state.feasibilityChecking.value, false)
    assert.match(f.state.feasibilityError.value, /Backend unavailable/)
    assert.equal(f.state.feasibilityResult.value, null)
    f.props.active = false
    await settle()
    assert.equal(f.state.feasibilityVisible.value, false)
    f.props.preview = true
    await settle()
    const count = f.requests.length
    await f.state.openFeasibilityDialog()
    assert.equal(f.requests.length, count)
})

test('activity and anchor name inputs preserve automatic and customized names when saving', async t => {
    const f = await processDurationFixture(t)
    f.state.selectedActivity.value.type = 'Dwelling'
    await settle()
    const anchorID = f.state.current.value.anchors[0].id
    const activityName = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'el-input' && node.loc.source.includes(':model-value="selectedActivity.name"'))
    const anchorName = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'el-input' && node.loc.source.includes(':model-value="selectedAnchor.name"'))
    activityName().props['onUpdate:modelValue']('技术停留')
    await settle()
    assert.equal(f.state.current.value.anchors[0].name, '技术停留锚')
    await f.state.saveTemplate()
    assert.equal(f.state.current.value.anchors[0].nameCustomized, false)
    f.state.selectObject('anchor', anchorID)
    anchorName().props['onUpdate:modelValue']('固定锚名称')
    await settle()
    assert.equal(f.state.selectedAnchor.value.name, '固定锚名称')
    await f.state.saveTemplate()
    f.state.selectObject('activity', 'activity')
    activityName().props['onUpdate:modelValue']('装卸停留')
    await settle()
    await f.state.saveTemplate()
    const saved = f.requests.findLast(request => request.url.endsWith('/UpdateTemplate')).config
    assert.equal(saved.anchors[0].name, '固定锚名称')
    assert.equal(saved.anchors[0].nameCustomized, true)
    assert.equal(saved.activities[0].name, '装卸停留')
})

async function processDurationFixture(t, values = {}) {
    const activity = (id, routeList) => ({ id, name: id, type: 'Arrival', minDuration: 5, maxDuration: 15,
        startEvent: `${id}-start`, endEvent: `${id}-end`, routeList, selectedRoute: routeList.at(-1), x: 85, y: 140 })
    const activities = [activity('activity', ['r1', 'r2', 'r3']), activity('other', ['r2'])]
    const data = {
        sets: [{ id: 'alternate', name: 'Alternative', isDefault: false }, { id: 'default', name: 'Default', isDefault: true }],
        times: { r1: 100, r2: 180, r3: 120 },
        ...values,
    }
    const f = componentFixture('./components/OperationProcessEditor.vue', {
        templates: [{ id: 'template', instanceID: 'i', stationSchemeID: 's', name: 'Template', revision: 1,
            description: '', activities, events: activities.flatMap(item => [item.startEvent, item.endEvent]
                .map(id => ({ id, name: id, time: null, nodeID: null, nodeList: [], anchorList: [], automaticAnchorIDs: [], selectedAnchor: null }))),
            precedences: [], anchors: [], routeAnchors: [] }],
        catalog: { nodes: [], routes: ['r1', 'r2', 'r3'].map(id => ({ id, name: id, type: 'Arrival', startNodeID: null, endNodeID: null })) },
    })
    t.after(f.stop)
    let intercept
    f.intercept((method, url, config) => {
        const special = intercept?.(method, url, config)
        if (special) return special
        if (url.endsWith('/GetCalculationParameterSets')) return Promise.resolve({ data: structuredClone(data.sets) })
        if (url.endsWith('/GetStationRouteTimes')) return Promise.resolve({ data: { times: [], operationTimeS: data.times[config.params.routeID] } })
        if (method === 'put' && url.endsWith('/UpdateTemplate')) return Promise.resolve({ data: { ...structuredClone(config), revision: config.revision + 1 } })
    })
    await settle()
    f.state.selectObject('activity', 'activity')
    await settle()
    return { ...f, data, intercept: handler => { intercept = handler } }
}

test('process minimum duration button chooses a parameter set, uses all candidate routes and persists only on save', async t => {
    const f = await processDurationFixture(t)
    const button = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'ActionButton' &&
        node.props.some(prop => prop.type === 7 && prop.name === 'on' && prop.exp?.content === 'openDurationDialog'))
    assert.equal(button().props.disabled, false)
    await button().props.onClick(); await settle()
    assert.equal(f.state.durationDialogVisible.value, true)
    assert.equal(f.state.durationParameterSetID.value, 'default')
    assert.deepEqual(f.requests.find(request => request.url.endsWith('/GetCalculationParameterSets')).config.params,
        { instanceID: 'i', stationSchemeID: 's' })
    const selector = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'el-select' &&
        node.props.some(prop => prop.type === 7 && prop.name === 'model' && prop.exp?.content === 'durationParameterSetID'))
    selector().props['onUpdate:modelValue']('alternate')
    const apply = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'ActionButton' &&
        node.props.some(prop => prop.type === 7 && prop.name === 'on' && prop.exp?.content === 'applyRouteMinimumDuration'))
    await apply().props.onClick(); await settle()
    assert.equal(f.state.selectedActivity.value.minDuration, 100 / 60)
    assert.equal(f.state.selectedActivity.value.maxDuration, 15)
    assert.equal(f.state.current.value.activities[1].minDuration, 5)
    const minimumInput = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'el-input-number' &&
        node.props.some(prop => prop.type === 7 && prop.name === 'bind' && prop.arg?.content === 'model-value' &&
            prop.exp?.content.includes('selectedActivity.minDuration')))
    const renderedInput = minimumInput()
    assert.equal(renderedInput.props['model-value'], 1.666667)
    renderedInput.props['onUpdate:modelValue']?.(1.666667)
    assert.equal(f.state.selectedActivity.value.minDuration, 100 / 60, 'Formatting the input cannot round the stored duration')
    assert.equal(f.state.durationDialogVisible.value, false)
    assert.equal(f.state.dirty.value, true)
    const lookups = f.requests.filter(request => request.url.endsWith('/GetStationRouteTimes'))
    assert.deepEqual(lookups.map(request => request.config.params.routeID).sort(), ['r1', 'r2', 'r3'])
    for (const request of lookups) assert.deepEqual(request.config.params, {
        instanceID: 'i', stationSchemeID: 's', routeID: request.config.params.routeID,
        trainTypeID: '', calculationParameterSetID: 'alternate', includeOperationTime: true,
    })
    assert.equal(f.requests.filter(request => request.method !== 'get').length, 0)
    await f.state.saveTemplate(); await settle()
    const saved = f.requests.find(request => request.url.endsWith('/UpdateTemplate')).config
    assert.equal(saved.activities[0].minDuration, 100 / 60)
    assert.equal(saved.activities[0].maxDuration, 15)
    assert.equal(f.state.dirty.value, false)
})

test('process route time import accepts zero, skips unconfigured candidates and reports incomplete data', async t => {
    const f = await processDurationFixture(t, { times: { r1: null, r2: 0, r3: 90 } })
    await f.state.openDurationDialog()
    await f.state.applyRouteMinimumDuration(); await settle()
    assert.equal(f.state.selectedActivity.value.minDuration, 0)
    assert.equal(f.state.selectedActivity.value.maxDuration, 15)
    assert.ok(f.errors.some(error => error.kind === 'warning'), 'Missing candidate times are reported')
})

test('process route time import leaves duration unchanged when no candidate has an operation time', async t => {
    const f = await processDurationFixture(t, { times: { r1: null, r2: null, r3: null } })
    await f.state.openDurationDialog()
    await f.state.applyRouteMinimumDuration(); await settle()
    assert.equal(f.state.selectedActivity.value.minDuration, 5)
    assert.equal(f.state.dirty.value, false)
    assert.ok(f.state.durationError.value || f.errors.some(error => error.kind === 'warning'))
})

test('importing a minimum greater than the maximum keeps the maximum and exposes the duration conflict', async t => {
    const f = await processDurationFixture(t, { times: { r1: 1000, r2: 1200, r3: 1500 } })
    await f.state.openDurationDialog()
    await f.state.applyRouteMinimumDuration(); await settle()
    assert.equal(f.state.selectedActivity.value.minDuration, 1000 / 60)
    assert.equal(f.state.selectedActivity.value.maxDuration, 15)
    assert.ok(f.state.validationErrors.value.some(error => /minimum.*maximum/.test(error)))
    assert.ok(f.errors.some(error => error.kind === 'warning'))
})

test('a failed or malformed candidate time response cannot partially update a process activity', async t => {
    for (const response of [() => Promise.reject(new Error('offline')),
        () => Promise.resolve({ data: { times: [], operationTimeS: -1 } }),
        () => Promise.resolve({ data: { times: [], operationTimeS: '30' } }),
        () => Promise.resolve({ data: { times: [] } })]) {
        const f = await processDurationFixture(t)
        f.intercept((_method, url, config) => url.endsWith('/GetStationRouteTimes') && config.params.routeID === 'r2' ? response() : undefined)
        await f.state.openDurationDialog()
        await f.state.applyRouteMinimumDuration(); await settle()
        assert.equal(f.state.selectedActivity.value.minDuration, 5)
        assert.equal(f.state.dirty.value, false)
        assert.equal(f.state.durationApplying.value, false)
        assert.ok(f.state.durationError.value || f.errors.some(error => error.kind === 'error'))
        f.stop()
    }
})

test('cancelled route time requests cannot overwrite a later dialog or the activity draft', async t => {
    const f = await processDurationFixture(t)
    const pending = defer()
    await f.state.openDurationDialog()
    f.intercept((_method, url) => url.endsWith('/GetStationRouteTimes') ? pending.promise : undefined)
    const oldApply = f.state.applyRouteMinimumDuration(); await settle()
    f.state.closeDurationDialog(); await settle()
    f.intercept(undefined)
    await f.state.openDurationDialog()
    pending.resolve({ data: { times: [], operationTimeS: 1 } })
    await oldApply; await settle()
    assert.equal(f.state.selectedActivity.value.minDuration, 5)
    assert.equal(f.state.durationDialogVisible.value, true)
    assert.equal(f.state.durationApplying.value, false)
    await f.state.applyRouteMinimumDuration(); await settle()
    assert.equal(f.state.selectedActivity.value.minDuration, 100 / 60)
})

test('changing activity, scope or tab invalidates a pending process duration import', async t => {
    for (const change of [f => f.state.selectObject('activity', 'other'),
        f => { f.props.stationSchemeID = 'other-station' }, f => { f.props.active = false }]) {
        const f = await processDurationFixture(t)
        const original = f.state.selectedActivity.value
        const pending = defer()
        await f.state.openDurationDialog()
        f.intercept((_method, url) => url.endsWith('/GetStationRouteTimes') ? pending.promise : undefined)
        const importing = f.state.applyRouteMinimumDuration(); await settle()
        change(f); await settle()
        pending.resolve({ data: { times: [], operationTimeS: 1 } })
        await importing; await settle()
        assert.equal(original.minDuration, 5)
        assert.equal(f.state.durationDialogVisible.value, false)
        assert.equal(f.state.durationApplying.value, false)
        f.stop()
    }
})

test('a cancelled parameter set lookup cannot replace the choices of a reopened duration dialog', async t => {
    const f = await processDurationFixture(t)
    const pending = defer()
    f.intercept((_method, url) => url.endsWith('/GetCalculationParameterSets') ? pending.promise : undefined)
    const opening = f.state.openDurationDialog(); await settle()
    f.state.closeDurationDialog(); await settle()
    f.intercept(undefined)
    await f.state.openDurationDialog()
    pending.resolve({ data: [{ id: 'obsolete', name: 'Obsolete', isDefault: true }] })
    await opening; await settle()
    assert.deepEqual(f.state.durationParameterSets.value.map(item => item.id), ['alternate', 'default'])
    assert.equal(f.state.durationParameterSetID.value, 'default')
    assert.equal(f.state.durationLoading.value, false)
})

test('process duration import is unavailable without candidate routes or in demo mode', async t => {
    const f = await processDurationFixture(t)
    const button = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'ActionButton' &&
        node.props.some(prop => prop.type === 7 && prop.name === 'on' && prop.exp?.content === 'openDurationDialog'))
    f.state.selectedActivity.value.routeList = []; await settle()
    assert.equal(button().props.disabled, true)
    await f.state.openDurationDialog()
    assert.equal(f.state.durationDialogVisible.value, false)
    f.props.preview = true; await settle()
    f.state.selectObject('activity', f.state.current.value.activities[0].id); await settle()
    const demoButton = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'ActionButton' &&
        node.props.some(prop => prop.type === 7 && prop.name === 'on' && prop.exp?.content === 'openDurationDialog'))
    assert.equal(demoButton().props.disabled, true)
    await f.state.openDurationDialog()
    assert.equal(f.state.durationDialogVisible.value, false)
    assert.equal(f.requests.filter(request => request.url.endsWith('/GetCalculationParameterSets')).length, 0)
})

test('process duration import cannot run without parameter sets or after their lookup fails', async t => {
    for (const fail of [false, true]) {
        const f = await processDurationFixture(t, { sets: [] })
        if (fail) f.intercept((_method, url) => url.endsWith('/GetCalculationParameterSets') ? Promise.reject(new Error('offline')) : undefined)
        await f.state.openDurationDialog(); await settle()
        assert.equal(f.state.durationParameterSetID.value, '')
        assert.equal(f.state.durationLoading.value, false)
        assert.ok(f.state.durationError.value)
        const apply = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'ActionButton' &&
            node.props.some(prop => prop.type === 7 && prop.name === 'on' && prop.exp?.content === 'applyRouteMinimumDuration'))
        assert.equal(apply().props.disabled, true)
        await f.state.applyRouteMinimumDuration()
        assert.equal(f.state.selectedActivity.value.minDuration, 5)
        assert.equal(f.requests.filter(request => request.url.endsWith('/GetStationRouteTimes') || request.method !== 'get').length, 0)
        f.stop()
    }
})

test('process duration dialog falls back to the first parameter set when none is marked default', async t => {
    const f = await processDurationFixture(t, { sets: [{ ID: 'first', Name: 'First', IsDefault: false },
        { ID: 'second', Name: 'Second', IsDefault: false }] })
    await f.state.openDurationDialog()
    assert.equal(f.state.durationParameterSetID.value, 'first')
    await f.state.applyRouteMinimumDuration()
    assert.equal(f.state.selectedActivity.value.minDuration, 100 / 60)
    assert.ok(f.requests.filter(request => request.url.endsWith('/GetStationRouteTimes'))
        .every(request => request.config.params.calculationParameterSetID === 'first'))
})

test('a legacy response with unresolved questions can be saved without supplying a reply or recompiling', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const f = componentFixture('./components/ProcessAgentDialog.vue', {}, { scope })
    t.after(f.stop)
    const context = { ...scope, schemaVersion: '1', contextVersion: 'snapshot', stationSchemeName: 'Station',
        agents: ['alternate', 'deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: 'day',
        parameterSets: [{ id: 'day', name: 'Day', isDefault: true }], catalog: f.backend.catalog, layout: { nodes: [], links: [] } }
    const complete = { schemaVersion: '1', diagnostics: [], questions: [], template: { ...f.backend.templates[0], id: 'preview', revision: 0 },
        intent: { name: 'Through', activities: [], precedences: [], questions: [] },
        feasibility: { status: 'feasible', calculationParameterSetID: 'day', schedule: [], issues: [] } }
    const save = defer()
    let preview = { ...complete, questions: ['请确认列车在本站的停留时长（分钟），例如固定时长或最少/最多时长。'] }
    f.intercept((_method, url) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: context })
        if (url.endsWith('/GenerateDraft')) return Promise.resolve({ data: preview })
        if (url.endsWith('/SaveGeneratedDrafts')) return save.promise
    })
    await f.state.loadContext()
    assert.equal(f.state.agentID.value, 'deepseek')
    f.state.description.value = 'Through train'
    await f.state.generate()
    assert.equal(f.state.canGenerate.value, true)
    assert.equal(f.state.canAdopt.value, true)
    const incomplete = renderControl('./components/ProcessAgentDialog.vue', f, node => node.tag === 'el-alert' &&
        node.props.some(prop => prop.name === 'if' && prop.exp?.content === 'incompleteResponse'))
    assert.match(incomplete().props.title, /incomplete process/)
    assert.doesNotMatch(incomplete().props.title, /停留时长/)
    preview = complete
    await f.state.generate()
    const generation = f.requests.filter(req => req.url.endsWith('/GenerateDraft')).at(-1).config
    assert.equal(Object.hasOwn(generation, 'answers'), false)
    assert.equal(generation.contextVersion, 'snapshot')
    assert.equal(f.state.canAdopt.value, true)
    const pending = f.state.adopt()
    await f.state.adopt()
    assert.equal(f.requests.filter(req => req.url.endsWith('/SaveGeneratedDrafts')).length, 1)
    assert.deepEqual(f.requests.at(-1).config.drafts[0].intent, complete.intent)
    save.reject({ response: { status: 503, data: { message: 'Temporarily unavailable' } } })
    await pending
    assert.equal(f.state.error.value, 'Temporarily unavailable')
    assert.equal(f.state.canAdopt.value, true)
    assert.deepEqual(f.emitted, [])
    assert.equal(f.requests.some(req => req.url.endsWith('/CompileAgentDraft')), false)
    f.state.close()
    assert.deepEqual(f.emitted, [['close']])
})

test('saving generated drafts protects station scope and preserves unrelated unsaved edits', async t => {
    const f = await processDurationFixture(t)
    const original = f.state.current.value
    original.name = 'Local changes'
    const template = { ...f.backend.templates[0], id: 'saved1', revision: 1, name: 'Generated' }
    const context = { instanceID: 'i', stationSchemeID: 's', catalog: f.backend.catalog }
    f.state.agentVisible.value = true
    f.state.openSavedAgentDrafts([{ ...template, stationSchemeID: 'other' }], 0, context)
    assert.equal(f.state.current.value.id, original.id)
    f.state.openSavedAgentDrafts([template], 0, context)
    assert.equal(f.state.current.value.id, 'saved1')
    assert.equal(f.state.dirty.value, false)
    assert.equal(f.state.templates.value.find(item => item.id === original.id).name, 'Local changes')
})

test('the station type selection is restored for the same user and scheme, and Automatic clears it', t => {
    const filename = './components/ProcessAgentDialog.vue'
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const items = new Map()
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: key => items.get(key) ?? null,
        setItem: (key, value) => items.set(key, value),
        removeItem: key => items.delete(key),
    } })
    t.after(() => {
        if (original) Object.defineProperty(globalThis, 'localStorage', original)
        else delete globalThis.localStorage
    })
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    function open(username = 'alice', activeScope = scope, proposal) {
        const f = componentFixture(filename, {}, { scope: activeScope, proposal }, { username })
        t.after(f.stop)
        return f.state.stationType
    }
    const first = open()
    assert.equal(first.value, 'auto')
    first.value = 'high-speed'
    assert.equal(open().value, 'high-speed')
    assert.equal(open('bob').value, 'auto')
    assert.equal(open('alice', { ...scope, instanceID: 'other' }).value, 'auto')
    const otherScheme = open('alice', { ...scope, stationSchemeID: 'other' })
    assert.equal(otherScheme.value, 'auto')
    otherScheme.value = 'other'
    const preview = open('alice', scope, { intent: { name: 'External draft' } })
    assert.equal(preview.value, 'auto')
    preview.value = 'other'
    assert.equal(open().value, 'high-speed')
    open().value = 'district'
    assert.equal(open().value, 'district')
    open().value = 'auto'
    assert.equal(open().value, 'auto')
    assert.deepEqual([...items.values()], ['other'])
    assert.equal(open('alice', { ...scope, stationSchemeID: 'other' }).value, 'other')
})

test('station type scopes generation and saving keeps the previewed defaults and memory revisions', async t => {
    const filename = './components/ProcessAgentDialog.vue'
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const f = componentFixture(filename, {}, { scope })
    t.after(f.stop)
    const memoryUses = [{ id: 'sem.high-speed-station-conventions', revision: 2, kind: 'semantic' }]
    const districtUses = [{ id: 'proc.district-station-process', revision: 1, kind: 'procedural' }]
    const scopedUses = [{ id: 'proc.arrival-dwell-departure', revision: 4, kind: 'procedural' }]
    const defaults = ['Dwell: 2–30 minutes']
    const complete = { schemaVersion: '1', diagnostics: [], questions: [],
        intent: { name: 'Process', activities: [], precedences: [], questions: [] },
        template: { ...f.backend.templates[0], id: 'preview', revision: 0 },
        feasibility: { status: 'feasible', calculationParameterSetID: 'day', schedule: [], issues: [] } }
    f.intercept((_method, url, input) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1', contextVersion: 'v',
            agents: ['deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: 'day', catalog: f.backend.catalog } })
        if (url.endsWith('/GenerateDraft')) {
            if (input.stationType === 'high-speed') return Promise.resolve({ data: { ...complete, memoryUses } })
            if (input.stationType === 'district') return Promise.resolve({ data: { ...complete, memoryUses: districtUses } })
            if (input.stationType === 'other') return Promise.resolve({ data: { ...complete, assumptions: defaults, memoryUses: scopedUses } })
            return Promise.resolve({ data: { schemaVersion: '1', diagnostics: [], questions: ['Which direction?'] } })
        }
        if (url.endsWith('/SaveGeneratedDrafts')) return Promise.resolve({ data: { templates: [complete.template] } })
    })
    await f.state.loadContext()
    f.state.description.value = 'A stopping train'
    await f.state.generate()
    assert.equal(Object.hasOwn(f.requests.at(-1).config, 'stationType'), false)
    const select = renderControl(filename, f, node => node.tag === 'el-select' &&
        node.props.some(prop => prop.name === 'model' && prop.exp?.content === 'stationType'))
    select().props['onUpdate:modelValue']('high-speed')
    assert.equal(f.state.result.value, null)
    await f.state.generate()
    assert.equal(f.requests.at(-1).config.stationType, 'high-speed')
    assert.equal(Object.hasOwn(f.requests.at(-1).config, 'answers'), false)
    const memoryDetail = renderControl(filename, f, node => node.tag === 'details' &&
        node.props.some(prop => prop.value?.content?.includes('agent-memory')))
    function renderedText(node) {
        if (Array.isArray(node)) return node.map(renderedText).join('')
        return typeof node === 'string' ? node : node?.children ? renderedText(node.children) : ''
    }
    assert.match(renderedText(memoryDetail()), /Semantic · sem.high-speed-station-conventions@2/)
    const districtOption = select().children.default().find(option => option.props?.value === 'district')
    assert.equal(districtOption?.props.label, 'District station')
    select().props['onUpdate:modelValue'](districtOption.props.value)
    assert.equal(f.state.result.value, null)
    await f.state.generate()
    const districtRequest = f.requests.at(-1)
    assert.match(districtRequest.url, /\/GenerateDraft$/)
    assert.equal(districtRequest.config.stationType, 'district')
    assert.equal(districtRequest.config.schemaVersion, '1')
    assert.match(renderedText(memoryDetail()), /Procedural · proc.district-station-process@1/)
    select().props['onUpdate:modelValue']('other')
    assert.equal(f.state.result.value, null)
    assert.equal(f.state.canAdopt.value, false)
    await f.state.generate()
    assert.equal(f.requests.at(-1).config.stationType, 'other')
    assert.equal(Object.hasOwn(f.requests.at(-1).config, 'answers'), false)
    assert.match(renderedText(memoryDetail()), /Procedural · proc.arrival-dwell-departure@4/)
    assert.doesNotMatch(renderedText(memoryDetail()), /high-speed/)
    const displayedDefaults = renderControl(filename, f, node => node.tag === 'section' &&
        node.props.some(prop => prop.value?.content === 'agent-defaults'))
    assert.match(renderedText(displayedDefaults()), /Defaults used.*Dwell: 2–30 minutes/)
    await f.state.adopt()
    assert.deepEqual(f.state.result.value.memoryUses, scopedUses)
    assert.deepEqual(f.state.result.value.assumptions, defaults)
    assert.equal(f.emitted[0][0], 'saved')
    assert.equal(f.requests.filter(req => req.url.endsWith('/CompileAgentDraft')).length, 0)
})

test('external intents are previewed and saved without any validation request', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const editor = componentFixture('./components/OperationProcessEditor.vue')
    t.after(editor.stop)
    await settle()
    const intent = { name: 'Through', description: 'Through in three minutes', activities: [], precedences: [], questions: [] }
    const context = { ...scope, contextVersion: 'snapshot', schemaVersion: '1', calculationParameterSetID: 'day',
        defaultAgentID: 'deepseek', agents: ['deepseek'], catalog: editor.backend.catalog, layout: { nodes: [], links: [] } }
    assert.equal(editor.state.previewAgentIntent(intent, { ...context, stationSchemeID: 'elsewhere' }), false)
    assert.equal(editor.state.previewAgentIntent(intent, context), true)
    const proposal = editor.state.agentProposal.value
    intent.name = 'Mutated afterwards'
    assert.equal(proposal.intent.name, 'Through')
    assert.equal(editor.state.previewAgentIntent(intent, context), false)
    assert.equal(editor.state.current.value.id, 'template')
    const f = componentFixture('./components/ProcessAgentDialog.vue', {}, { scope, proposal })
    t.after(f.stop)
    const complete = { schemaVersion: '1', processingMode: 'asGenerated', template: { ...editor.backend.templates[0], id: 'local', revision: 0 },
        intent: proposal.intent, questions: [], diagnostics: [], feasibility: null }
    let previewCount = 0
    f.intercept((_method, url) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: context })
        if (url.endsWith('/SaveGeneratedDrafts')) return Promise.resolve({ data: { templates: [{ ...complete.template, id: 'saved', revision: 1 }] } })
        if (url.endsWith('/PreviewAgentDraft')) {
            previewCount++
            return Promise.resolve({ data: { ...complete, template: { ...complete.template, id: 'preview' + previewCount } } })
        }
    })
    await f.state.loadContext()
    assert.equal(f.state.result.value.template.id, 'preview1')
    assert.deepEqual(f.emitted, [])
    await f.state.adopt()
    assert.equal(f.emitted[0][0], 'saved')
    assert.equal(f.emitted[0][1][0].id, 'saved')
    assert.deepEqual(f.requests.map(item => item.url.split('/').at(-1)), ['AgentContext', 'PreviewAgentDraft', 'SaveGeneratedDrafts'])
})

// The original catalog IDs exceed JavaScript's safe integer range and must remain strings.
function incompleteBreakupIntent() {
    const departureTracks = ['385103721274540032', '385103721253568512']
    const leadTwo = ['385103721459089408'], towardLeadTwo = ['385103104615383040', '385103104737017856']
    const steps = [
        ['a', '接车', 'Arrival', 1, ['385094219993186304', '385094220043517952']],
        ['b', '到达场停留', 'Dwelling', null, departureTracks],
        ['c', '原机往牵出线2', 'Shunting', 2, towardLeadTwo],
        ['d', '原机在牵出线2停留', 'Dwelling', null, leadTwo],
        ['e', '原机入段', 'Locomotive', 1, ['385107123190628352']],
        ['f', '调机由牵出线1到发线挂车', 'Shunting', 2, ['385103462431457280', '385103462544703488']],
        ['g', '车列牵出至牵出线2', 'Shunting', 2, towardLeadTwo],
        ['h', '车列在牵出线2停留换向', 'Dwelling', null, leadTwo],
        ['i', '车列送入调车线', 'Shunting', 2, [
            '385103190221127680', '385103190330179584', '385103190401482752', '385103190502146048', '385103190573449216',
        ]],
        ['j', '调机返回', 'Shunting', null, []],
    ]
    const order = [
        ['a', 'b', 0, true], ['a', 'c', 5, false], ['c', 'd', 0, true], ['d', 'e', 0, true], ['c', 'f', 0, false],
        ['b', 'g', 0, true], ['f', 'g', 5, false], ['e', 'g', 0, false], ['g', 'h', 0, true], ['h', 'i', 0, true], ['i', 'j', 0, true],
    ]
    return { name: '到达解体', activities: steps.map(([key, name, type, duration, routeIDs]) => ({
        key, name, type, minDuration: duration, maxDuration: duration, routeIDs: [...routeIDs], sourceText: name,
    })), precedences: order.map(([from, to, interval, isExact]) => ({
        leadingEvent: from + '.end', followingEvent: to + '.start', interval, isExact, sourceText: '到达解体',
    })), questions: [] }
}

for (const mode of ['single', 'streamed batch']) {
    test(`incomplete breakup diagrams preserve all activities, routes and precedences through ${mode} generation and reopening a saved draft`, async t => {
        const scope = { instanceID: 'i', stationSchemeID: 's' }
        const filename = './components/ProcessAgentDialog.vue', editorFile = './components/OperationProcessEditor.vue'
        const intent = incompleteBreakupIntent()
        if (mode === 'streamed batch') intent.eventAnchorBindings = [{ event: 'c.start', dwellingKey: 'b' }]
        const rawOutput = JSON.stringify(intent)
        const original = { schemaVersion: '1', processingMode: 'asGenerated', processName: intent.name, intent, rawOutput,
            template: null, diagnostics: [], questions: [] }
        const routes = new Map(intent.activities.flatMap(a => a.routeIDs.map(id => [id, { id, type: a.type, name: '进路 ' + id }])))
        const station = { ...scope, schemaVersion: '1', contextVersion: 'snapshot', calculationParameterSetID: 'day',
            agents: ['deepseek'], defaultAgentID: 'deepseek', catalog: { nodes: [], routes: [...routes.values()] }, layout: { nodes: [], links: [] } }
        const f = componentFixture(filename, {}, { scope })
        t.after(f.stop)
        const sibling = { ...original, processName: '另一过程', rawOutput: '其他过程', intent: null }
        let stream, stored
        f.intercept((_method, url, input) => {
            if (url.endsWith('/AgentContext')) return Promise.resolve({ data: station })
            if (url.endsWith('/GenerateDraft')) {
                if (mode === 'single') return Promise.resolve({ data: original })
                return Promise.resolve({ headers: { 'content-type': 'application/x-ndjson' },
                    data: new ReadableStream({ start(controller) { stream = controller } }) })
            }
            if (url.endsWith('/SaveGeneratedDrafts')) {
                assert.deepEqual(input.drafts[0].intent, intent)
                assert.equal(input.drafts[0].rawOutput, rawOutput)
                assert.equal(Object.hasOwn(input.drafts[0], 'template'), false)
                stored = input.drafts.map((d, i) => ({ ...f.backend.templates[0], id: 'saved-' + i, name: d.processName, revision: 1,
                    generatedDraft: { intent: d.intent, rawOutput: d.rawOutput } }))
                return Promise.resolve({ data: { templates: stored } })
            }
            assert.fail('Unexpected request ' + url)
        })
        await f.state.loadContext()
        f.state.description.value = '生成到达解体'
        const running = f.state.generate()
        const preview = renderControl(filename, f, node => node.tag === 'div' &&
            node.props.some(prop => prop.name === 'class' && prop.value?.content === 'agent-diagram'))
        function descendants(vnode) {
            return [vnode, ...(Array.isArray(vnode.children) ? vnode.children.flatMap(descendants) : [])]
        }
        const diagramProps = root => descendants(root).find(vnode => vnode.type?.name === 'ProcessDiagram')?.props
        function checkDiagram(props) {
            assert.ok(props?.model, 'The review must actually render ProcessDiagram')
            const model = props.model
            assert.equal(model.kind, 'agent-preview')
            assert.deepEqual(model.activities.map(a => [a.name, a.minDuration, a.maxDuration, a.routeList]),
                intent.activities.map(a => [a.name, a.minDuration, a.maxDuration, a.routeIDs]))
            const references = new Map(intent.activities.flatMap((a, i) => [
                [a.key + '.start', model.activities[i].startEvent], [a.key + '.end', model.activities[i].endEvent],
            ]))
            assert.deepEqual(model.precedences.map(p => [p.leadingEvent, p.followingEvent, p.interval, p.isExact]),
                intent.precedences.map(p => [references.get(p.leadingEvent), references.get(p.followingEvent), p.interval, p.isExact]))
            if (intent.eventAnchorBindings) {
                const anchor = key => model.events.find(e => e.id === references.get(key)).anchorList
                assert.equal(anchor('b.start').length, 1)
                assert.deepEqual(anchor('a.end'), anchor('b.start'))
                assert.deepEqual(anchor('c.start'), anchor('b.start'))
                assert.notDeepEqual(anchor('c.end'), anchor('c.start'))
                assert.deepEqual(anchor('c.end'), anchor('d.start'))
            }
            assert.equal(new Set(model.events.map(e => e.id)).size, 20)
            assert.ok(model.activities.every(a => Number.isFinite(a.x) && Number.isFinite(a.y)))
        }
        if (mode === 'streamed batch') {
            const send = async frame => { stream.enqueue(new TextEncoder().encode(JSON.stringify(frame) + '\n')); await settle() }
            await send({ type: 'progress', progress: { stage: 'preview', itemIndex: 1, draft: original } })
            assert.equal(f.state.generating.value, true)
            checkDiagram(diagramProps(preview()))
            await send({ type: 'progress', progress: { stage: 'preview', itemIndex: 2, draft: sibling } })
            await send({ type: 'result', result: { schemaVersion: '1', processingMode: 'asGenerated', drafts: [original, sibling],
                diagnostics: [], agentID: 'deepseek', generationAttempts: 1 } })
        }
        await running
        await settle()
        if (mode === 'streamed batch') {
            f.state.switchReviewTab('proposal-2')
            assert.equal(diagramProps(preview()), undefined, 'A raw-text sibling must not show the previous diagram')
            f.state.switchReviewTab('proposal')
        }
        const renderedProps = diagramProps(preview())
        checkDiagram(renderedProps)
        const diagramFile = './components/ProcessDiagram.vue'
        const diagram = componentFixture(diagramFile, {}, renderedProps)
        t.after(diagram.stop)
        const svg = renderControl(diagramFile, diagram, node => node.tag === 'svg')()
        const withClass = (root, name) => descendants(root).filter(node => node.props?.class?.split(' ').includes(name))
        const cards = withClass(svg, 'process-activity')
        assert.equal(cards.length, 10)
        assert.equal(withClass(svg, 'process-edge').length, 11)
        for (const index of [1, 3, 7, 9]) assert.match(withClass(cards[index], 'process-card-duration')[0].children, /not provided/i)
        assert.match(diagram.state.activityCardLabels.value.get(renderedProps.model.activities[9].id).text, /not provided/i)
        assert.equal(f.state.canAdopt.value, true)
        assert.equal(f.state.result.value.template, null)
        assert.equal(JSON.stringify(f.state.result.value.intent), rawOutput, 'Rendering must preserve the original values')
        await f.state.adopt()
        const saved = f.emitted.find(([event]) => event === 'saved')
        assert.deepEqual(saved[1].map(item => item.id), mode === 'single' ? ['saved-0'] : ['saved-0', 'saved-1'])
        assert.equal(stored[0].activities.length, 0)
        const legacyRaw = JSON.stringify({ sourceTexts: ['到达解体'], intent })
        const legacy = { ...stored[0], id: 'legacy', generatedDraft: { rawOutput: legacyRaw } }
        const editor = componentFixture(editorFile, { templates: JSON.parse(JSON.stringify([...stored, legacy])), catalog: station.catalog })
        t.after(editor.stop)
        await settle()
        editor.state.selectTemplate('saved-0')
        const canvas = renderControl(editorFile, editor, node => node.tag === 'div' &&
            node.props.some(prop => prop.name === 'class' && prop.value?.content === 'process-canvas-scroll'))
        checkDiagram(diagramProps(canvas()))
        assert.equal(editor.state.current.value.activities.length, 0)
        assert.deepEqual(editor.state.current.value.generatedDraft.intent, intent)
        assert.equal(editor.state.dirty.value, false)
        if (mode === 'single') {
            editor.state.selectTemplate('legacy')
            assert.equal(editor.state.generatedOutput.value, legacyRaw)
            checkDiagram(diagramProps(canvas()))
            assert.deepEqual(editor.state.current.value.generatedDraft, { rawOutput: legacyRaw })
        }
        assert.deepEqual(f.requests.map(r => r.url.split('/').at(-1)), ['AgentContext', 'GenerateDraft', 'SaveGeneratedDrafts'])
        assert.equal(editor.requests.some(r => /CheckFeasibility|CompileAgentDraft|UpdateTemplate/.test(r.url)), false)
    })
}

test('recovering a retained or saved batch reuses each matching preview once and only writes on adoption', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const editor = componentFixture('./components/OperationProcessEditor.vue')
    t.after(editor.stop)
    await settle()
    const station = { ...scope, schemaVersion: '1', contextVersion: 'v1', calculationParameterSetID: 'day',
        agents: ['deepseek'], defaultAgentID: 'deepseek', catalog: editor.backend.catalog, layout: { nodes: [], links: [] } }
    const drafts = ['下行到达解体', '上行到达解体'].map(source => {
        const intent = { name: '到达解体', activities: [{ key: 'a', name: source, type: 'Arrival', routeIDs: [], minDuration: 1, maxDuration: 2, sourceText: source }],
            precedences: [], questions: [] }
        return { schemaVersion: '1', processingMode: 'asGenerated', sourceTexts: [source], processName: intent.name, intent,
            rawOutput: JSON.stringify({ sourceTexts: [source], intent }), diagnostics: [], questions: [] }
    })
    const rawOutput = '{"processes":[' + drafts.map(draft => draft.rawOutput + '}').join(',') + ']}'
    const archive = { schemaVersion: '1', processingMode: 'asGenerated', rawOutput, diagnostics: ['format error'], questions: [] }
    const retained = { ...scope, stationType: 'district', contextVersion: 'v1', agentID: 'deepseek', generationAttempts: 1, description: '两份作业',
        calculationParameterSetID: 'day', drafts: [drafts[0], archive], selectedIndex: 1, saveRequestID: 'original-save', diagnostics: ['format error'] }
    const filename = './components/ProcessAgentDialog.vue'
    let fail = true
    function fixture(props) {
        const f = componentFixture(filename, {}, { scope, ...props })
        t.after(f.stop)
        f.intercept((_method, url, input) => {
            if (url.endsWith('/AgentContext')) return Promise.resolve({ data: station })
            if (url.endsWith('/PreviewAgentBatchOutput')) {
                assert.deepEqual(input, { ...scope, rawOutput, schemaVersion: '1' })
                if (fail) return Promise.reject({ response: { data: { message: 'Invalid batch' } } })
                return Promise.resolve({ data: { schemaVersion: '1', drafts, diagnostics: [] } })
            }
            if (url.endsWith('/SaveGeneratedDrafts')) return Promise.resolve({ data: { templates: input.drafts.map((d, i) =>
                ({ ...editor.backend.templates[0], id: 'restored-' + i, revision: 1, generatedDraft: d })) } })
            assert.fail('Unexpected request ' + url)
        })
        return f
    }
    const review = fixture({ pendingBatch: retained })
    await review.state.loadContext(undefined, retained)
    await review.state.recoverOutput()
    assert.equal(review.state.error.value, 'Invalid batch')
    assert.equal(review.state.result.value.rawOutput, rawOutput)
    assert.equal(review.state.batch.value.saveRequestID, 'original-save')
    fail = false
    await review.state.recoverOutput()
    assert.deepEqual(review.state.batch.value.drafts.map(draft => draft.rawOutput), drafts.map(draft => draft.rawOutput))
    assert.equal(review.state.activeTab.value, 'proposal-2')
    assert.equal(review.requests.some(r => r.url.endsWith('/SaveGeneratedDrafts')), false)
    await review.state.adopt()
    assert.equal(review.requests.at(-1).config.drafts.length, 2)
    assert.notEqual(review.requests.at(-1).config.requestId, 'original-save')

    const [first, raw] = [drafts[0], archive].map((draft, index) => ({ ...editor.backend.templates[0], id: 'old-' + index,
        revision: 1, generatedDraft: { requestId: 'original-save', index, rawOutput: draft.rawOutput, intent: draft.intent } }))
    editor.state.templates.value = [first, raw]
    editor.state.selectTemplate(raw.id)
    editor.state.pendingAgentBatch.value = retained
    function openArchive() {
        editor.state.openSavedBatchOutput()
        assert.equal(editor.state.agentVisible.value, true)
        return fixture({ savedSource: editor.state.savedAgentSource.value, pendingBatch: retained })
    }
    fail = true
    const saved = openArchive()
    await saved.state.loadContext()
    assert.equal(saved.state.canAdopt.value, false)
    assert.equal(saved.state.canGenerate.value, false)
    assert.equal(saved.state.result.value.rawOutput, rawOutput)
    assert.equal(saved.requests.some(r => /GenerateDraft|SaveGeneratedDrafts/.test(r.url)), false)
    fail = false
    await saved.state.recoverOutput()
    assert.deepEqual(saved.state.batch.value.drafts.map(draft => draft.rawOutput), [drafts[1].rawOutput])
    await saved.state.adopt()
    const firstSave = saved.requests.at(-1).config
    assert.match(firstSave.requestId, /^[0-9a-f-]{36}$/)
    const receipt = saved.emitted.find(([name]) => name === 'saved')
    editor.state.openSavedAgentDrafts(...receipt.slice(1))
    assert.equal(editor.state.pendingAgentBatch.value.saveRequestID, retained.saveRequestID)
    editor.state.selectTemplate(raw.id)
    const replay = openArchive()
    await replay.state.loadContext()
    await replay.state.adopt()
    assert.deepEqual(replay.requests.at(-1).config, firstSave)
})

test('as-generated tabs keep the original output and save the entire batch in one idempotent request', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const filename = './components/ProcessAgentDialog.vue'
    const editor = await processDurationFixture(t)
    const original = editor.state.current.value
    original.name = 'Local unsaved edit'
    editor.state.agentVisible.value = true
    const station = { ...scope, schemaVersion: '1', contextVersion: 'v1', calculationParameterSetID: 'day',
        agents: ['deepseek'], defaultAgentID: 'deepseek', catalog: editor.backend.catalog, layout: { nodes: [], links: [] } }
    const template = { ...editor.backend.templates[0], id: 'p1', revision: 0, name: 'Stop' }
    const first = { schemaVersion: '1', processingMode: 'asGenerated', sourceTexts: ['保定至邯郸停站通过'], processName: 'Stop',
        template, intent: { name: 'Stop', activities: [], precedences: [], questions: [] }, diagnostics: [], questions: [] }
    const second = { schemaVersion: '1', processingMode: 'asGenerated', processName: 'Missing duration', diagnostics: [], questions: [],
        intent: { name: 'Missing duration', activities: [{ key: 'a', minDuration: null, routeIDs: ['unmatched'] }], precedences: [], questions: [] } }
    const rawOutput = 'Remaining output: {"name":'
    const f = componentFixture(filename, {}, { scope })
    t.after(f.stop)
    let stream
    const save = defer()
    f.intercept((_method, url) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: station })
        if (url.endsWith('/GenerateDraft')) return Promise.resolve({ headers: { 'content-type': 'application/x-ndjson' },
            data: new ReadableStream({ start(controller) { stream = controller } }) })
        if (url === '/OperationProcess/CheckFeasibility') return Promise.resolve({ data: {
            status: 'unknown', summary: 'Missing parameters', issues: [], schedule: [],
        } })
        if (url.endsWith('/SaveGeneratedDrafts')) return save.promise
        assert.fail('Unexpected request ' + url)
    })
    await f.state.loadContext()
    f.state.description.value = 'Generate these processes'
    const running = f.state.generate()
    async function send(frame) {
        stream.enqueue(new TextEncoder().encode(JSON.stringify(frame) + '\n'))
        await settle()
    }
    for (const [index, draft] of [first, second].entries()) {
        await send({ type: 'progress', progress: { stage: 'preview', itemIndex: index + 1, draft } })
        assert.equal(f.state.draftTabs.value.length, index + 1)
        assert.equal(f.state.asGenerated.value, true)
        assert.equal(f.state.canAdopt.value, false)
    }
    assert.equal(f.requests.some(req => req.url.endsWith('/CheckFeasibility')), false)
    await send({ type: 'result', result: { schemaVersion: '1', processingMode: 'asGenerated', drafts: [first, second],
        diagnostics: [], generationAttempts: 1, agentID: 'deepseek', rawOutput } })
    await running
    await settle()
    assert.deepEqual(f.requests.filter(req => req.url.endsWith('/CheckFeasibility')).map(req => req.config), [
        { template, calculationParameterSetID: 'day' },
    ])
    f.state.switchReviewTab('proposal-3')
    assert.equal(f.state.originalOutput.value, rawOutput)
    assert.equal(f.state.canAdopt.value, true)
    const pending = f.state.adopt()
    await f.state.adopt()
    const attempts = f.requests.filter(req => req.url.endsWith('/SaveGeneratedDrafts'))
    assert.equal(attempts.length, 1)
    const payload = attempts[0].config
    assert.deepEqual(payload.drafts.map(x => x.processName), ['Stop', 'Missing duration', 'Model output'])
    assert.equal(payload.drafts[1].intent.activities[0].minDuration, null)
    assert.deepEqual(payload.drafts[0].sourceTexts, first.sourceTexts)
    assert.ok(payload.drafts.every(draft => !Object.hasOwn(draft, 'batchCheck')))
    assert.equal(payload.drafts[2].rawOutput, rawOutput)
    assert.match(payload.requestId, /^[a-f0-9-]{36}$/i)
    save.reject(new Error('Connection lost'))
    await pending
    assert.equal(f.state.batch.value.drafts.length, 3)
    assert.equal(f.state.canAdopt.value, true)
    const retained = f.state.batch.value
    const reopened = componentFixture(filename, {}, { scope, pendingBatch: retained })
    t.after(reopened.stop)
    const items = payload.drafts.map((draft, i) => ({ ...template, id: 'saved-' + i, revision: 1,
        name: draft.processName, generatedDraft: { intent: draft.intent, rawOutput: draft.rawOutput } }))
    reopened.intercept((_method, url, input) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...station, contextVersion: 'new' } })
        if (url.endsWith('/SaveGeneratedDrafts')) {
            assert.deepEqual(input, payload)
            return Promise.resolve({ data: { templates: items } })
        }
        assert.fail('Unexpected request ' + url)
    })
    await reopened.state.loadContext(undefined, retained)
    assert.deepEqual(reopened.state.batch.value.drafts[0].batchCheck, retained.drafts[0].batchCheck)
    await reopened.state.adopt()
    const result = reopened.emitted.at(-1)
    assert.equal(result[0], 'saved')
    editor.state.openSavedAgentDrafts(...result.slice(1))
    await settle()
    assert.equal(editor.state.current.value.id, 'saved-2')
    assert.equal(editor.state.generatedOutput.value, rawOutput)
    assert.equal(editor.state.viewingSavedGeneration.value, true)
    assert.equal(editor.state.dirty.value, false)
    assert.equal(editor.state.pendingAgentBatch.value, null)
    assert.equal(editor.state.templates.value.filter(row => row.id.startsWith('saved-')).length, 3)
    assert.equal(editor.state.templates.value.find(row => row.id === original.id).name, 'Local unsaved edit')
    assert.deepEqual(f.requests.map(req => req.url.split('/').at(-1)), [
        'AgentContext', 'GenerateDraft', 'CheckFeasibility', 'SaveGeneratedDrafts',
    ])
    assert.deepEqual(reopened.requests.map(req => req.url.split('/').at(-1)), ['AgentContext', 'SaveGeneratedDrafts'])
    assert.equal(editor.requests.some(req => /CompileAgentDraft|CheckFeasibility|CreateTemplate/.test(req.url)), false)
})

test('generated processes use the selected parameter set for one sequential feasibility check per template, continuing after errors', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const filename = './components/ProcessAgentDialog.vue'
    const editor = await processDurationFixture(t)
    const f = componentFixture(filename, {}, { scope })
    t.after(f.stop)
    const drafts = ['Conflict', 'Request error', 'Missing parameters', 'Incomplete', 'Feasible'].map((name, index) => ({
        schemaVersion: '1', processingMode: 'asGenerated', processName: name, questions: [], diagnostics: [],
        template: { ...editor.backend.templates[0], id: 'p' + index, revision: 0, name },
    }))
    const rawOutput = '{"unfinished":'
    const pending = drafts.map(() => defer())
    const checks = () => f.requests.filter(req => req.url === '/OperationProcess/CheckFeasibility')
    f.intercept((_method, url) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1', contextVersion: 'snapshot',
            calculationParameterSetID: 'alternate', agents: ['deepseek'], defaultAgentID: 'deepseek', catalog: editor.backend.catalog } })
        if (url.endsWith('/GenerateDraft')) return Promise.resolve({ data: {
            schemaVersion: '1', processingMode: 'asGenerated', drafts, rawOutput, diagnostics: [], agentID: 'deepseek', generationAttempts: 1,
        } })
        if (url === '/OperationProcess/CheckFeasibility') return pending[checks().length - 1].promise
        assert.fail('Unexpected request ' + url)
    })
    await f.state.loadContext('alternate')
    f.state.description.value = 'Generate five processes'
    const generation = f.state.generate()
    await settle()
    const issue = { category: 'resource', severity: 'error', message: 'Release clearance overlaps', activityIDs: ['activity'], eventIDs: [], routeIDs: ['r2'], cellIDs: [] }
    const receipt = { calculationParameterSetID: 'alternate', calculationParameterSetName: 'Alternative', elapsedMilliseconds: 3, checkedCombinations: 1 }
    const responses = [
        { ...receipt, status: 'infeasible', summary: 'Resource conflict', issues: [issue], schedule: [] },
        new Error('Feasibility service unavailable'),
        { ...receipt, status: 'unknown', summary: 'Missing minimum duration', issues: [], schedule: [] },
        { ...receipt, status: 'invalid', summary: 'Missing activity reference', issues: [], schedule: [] },
        { ...receipt, status: 'feasible', summary: 'Found a schedule', issues: [], schedule: [
            { activityID: 'activity', name: 'Arrival', routeID: 'r1', routeName: 'Route 1', startSeconds: 0, endSeconds: 60 },
        ] },
    ]
    const progress = renderControl(filename, f, node => node.tag === 'p' && node.loc.source.includes('class="agent-check-progress"'))
    const selectedCheck = renderControl(filename, f, node => node.tag === 'section' &&
        node.props.some(prop => prop.name === 'class' && prop.value?.content === 'agent-check'))
    const tabs = renderControl(filename, f, node => node.tag === 'el-tab-pane' && node.loc.source.includes('v-for="tab in draftTabs"'))
    for (const [index, response] of responses.entries()) {
        assert.equal(checks().length, index + 1)
        assert.equal(progress().props.role, 'status')
        assert.match(progress().children, new RegExp(index + '/6 items processed'))
        assert.match(tabs().children[index].props.label, /Checking$/)
        assert.equal(checks()[index].method, 'post')
        assert.deepEqual(checks()[index].config, { template: drafts[index].template, calculationParameterSetID: 'alternate' })
        if (response instanceof Error) pending[index].reject(response)
        else pending[index].resolve({ data: response })
        await settle()
        const recorded = f.state.batch.value.drafts[index].batchCheck
        if (response instanceof Error) assert.equal(recorded.state, 'error')
        else {
            assert.equal(recorded.state, 'complete')
            assert.deepEqual(recorded.result, response)
        }
    }
    await generation
    assert.equal(checks().length, drafts.length)
    assert.equal(f.state.canAdopt.value, true)
    assert.match(progress().children, /6\/6 items processed/)
    assert.deepEqual(tabs().children.map(tab => tab.props.label), [
        'Conflict · Infeasible', 'Request error · Check error', 'Missing parameters · Unverified', 'Incomplete · Template needs completion',
        'Feasible · Feasible', 'Model output · Unable to check',
    ])
    assert.deepEqual(f.state.batch.value.drafts.map(draft => draft.template), [...drafts.map(draft => draft.template), undefined])
    assert.equal(f.state.batch.value.drafts.at(-1).rawOutput, rawOutput)
    for (const [index, response] of responses.entries()) {
        f.state.switchReviewTab(f.state.draftTabName(index))
        const control = selectedCheck().children.find(child => child.props?.title)
        if (response instanceof Error) {
            assert.equal(control.props.description, response.message)
            assert.equal(control.props.type, 'warning')
        } else {
            assert.equal(control.type.name, 'ProcessFeasibilityReport')
            assert.deepEqual(control.props.result, response)
        }
    }
    f.state.switchReviewTab(f.state.draftTabName(drafts.length))
    assert.equal(f.state.result.value.batchCheck.state, 'unavailable')
    assert.equal(selectedCheck().children.find(child => child.props?.title).props.type, 'warning')
    assert.deepEqual(f.requests.map(req => req.url.split('/').at(-1)), [
        'AgentContext', 'GenerateDraft', ...drafts.map(() => 'CheckFeasibility'),
    ])
})

test('a disconnected generation keeps every completed as-generated preview available to save', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const f = componentFixture('./components/ProcessAgentDialog.vue', {}, { scope })
    t.after(f.stop)
    let stream
    f.intercept((_method, url) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1', contextVersion: 'v1',
            agents: ['deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: 'day' } })
        if (url.endsWith('/GenerateDraft')) return Promise.resolve({ headers: { 'content-type': 'application/x-ndjson' },
            data: new ReadableStream({ start(controller) { stream = controller } }) })
    })
    await f.state.loadContext()
    f.state.description.value = '停站和立即折返'
    const running = f.state.generate()
    const drafts = ['停站', '立即折返'].map(name => ({ schemaVersion: '1', processingMode: 'asGenerated',
        processName: name, template: { ...f.backend.templates[0], name }, intent: { name }, questions: [], diagnostics: [] }))
    for (const [index, draft] of drafts.entries()) {
        const frame = { type: 'progress', progress: { stage: 'preview', itemIndex: index + 1, draft } }
        stream.enqueue(new TextEncoder().encode(JSON.stringify(frame) + '\n'))
    }
    stream.close()
    await running
    assert.deepEqual(f.state.batch.value.drafts, drafts)
    assert.equal(f.state.canAdopt.value, true)
    assert.match(f.state.error.value, /save the drafts already received/)
    assert.equal(f.requests.some(req => req.url.endsWith('/CheckFeasibility')), false)
})

test('closing the agent during a check preserves the running batch on reopen and leaving its station cancels the queue', async t => {
    const filename = './components/ProcessAgentDialog.vue'
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const station = { ...scope, schemaVersion: '1', contextVersion: 'snapshot', calculationParameterSetID: 'day',
        agents: ['deepseek'], defaultAgentID: 'deepseek' }
    const life = new AbortController()
    const f = componentFixture(filename, {}, { scope, batchCheckSignal: life.signal })
    const drafts = ['First', 'Second', 'Third'].map(name => ({ schemaVersion: '1', processingMode: 'asGenerated',
        processName: name, template: { ...f.backend.templates[0], id: name, name }, diagnostics: [], questions: [] }))
    const requests = []
    f.intercept((_method, url, _input, options) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: station })
        if (url.endsWith('/GenerateDraft')) return Promise.resolve({ data: { schemaVersion: '1', drafts, diagnostics: [] } })
        if (url.endsWith('/CheckFeasibility')) {
            const check = defer()
            requests.push({ ...check, signal: options.signal })
            return check.promise
        }
    })
    await f.state.loadContext()
    f.state.description.value = 'Three processes'
    const generation = f.state.generate()
    await settle()
    assert.equal(requests.length, 1)
    const retained = f.state.batch.value
    f.state.close()
    f.stop()
    assert.equal(requests[0].signal.aborted, false)
    const reopened = componentFixture(filename, {}, { scope, pendingBatch: retained, batchCheckSignal: life.signal })
    t.after(reopened.stop)
    reopened.intercept((_method, url) => {
        assert.ok(url.endsWith('/AgentContext'), 'Reviewing the retained batch must not make new generation or feasibility requests')
        return Promise.resolve({ data: station })
    })
    await reopened.state.loadContext(undefined, retained)
    assert.equal(reopened.state.result.value.batchCheck.state, 'running')
    requests[0].resolve({ data: { status: 'feasible', summary: 'First complete', issues: [], schedule: [] } })
    await settle()
    assert.equal(reopened.state.result.value.batchCheck.result.summary, 'First complete')
    assert.equal(requests.length, 2)
    life.abort()
    assert.equal(requests[1].signal.aborted, true)
    requests[1].reject(new Error('Canceled'))
    await generation
    await settle()
    assert.equal(requests.length, 2)
})

test('a batch without a parameter set reports unavailable, while a single generated process keeps its original preview', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    for (const { count, parameterSetID } of [{ count: 2, parameterSetID: '' }, { count: 1, parameterSetID: 'day' }]) {
        const f = componentFixture('./components/ProcessAgentDialog.vue', {}, { scope })
        t.after(f.stop)
        const drafts = Array.from({ length: count }, (_, index) => ({
            schemaVersion: '1', processingMode: 'asGenerated', template: { ...f.backend.templates[0], id: 't' + index },
            processName: 'Draft ' + index, diagnostics: [], questions: [],
        }))
        f.intercept((_method, url) => {
            if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1', contextVersion: 'snapshot',
                agents: ['deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: parameterSetID } })
            if (url.endsWith('/GenerateDraft')) return Promise.resolve({ data: { schemaVersion: '1', processingMode: 'asGenerated', drafts, diagnostics: [] } })
            assert.fail('Unexpected request ' + url)
        })
        await f.state.loadContext()
        f.state.description.value = 'Generate processes'
        await f.state.generate()
        await settle()
        if (count === 1) assert.equal(f.state.result.value.batchCheck, undefined)
        else assert.deepEqual(f.state.batch.value.drafts.map(draft => draft.batchCheck.state), ['unavailable', 'unavailable'])
        assert.equal(f.state.canAdopt.value, true)
        assert.deepEqual(f.requests.map(req => req.url.split('/').at(-1)), ['AgentContext', 'GenerateDraft'])
    }
})

test('older receipts save every generated item and the diagnostic-only item together, including after reopening', async t => {
    const editor = await processDurationFixture(t)
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const context = { ...scope, schemaVersion: '1', contextVersion: 'version', calculationParameterSetID: 'day',
        agents: ['deepseek'], defaultAgentID: 'deepseek', catalog: editor.backend.catalog }
    const source = editor.state.current.value
    source.name = 'Original unsaved edit'
    const drafts = ['Stop', 'Pass', 'Unavailable'].map(name => ({
        schemaVersion: '1', processName: name, sourceTexts: [name],
        generationAttempts: name === 'Pass' ? 3 : 2,
        intent: { name, activities: [], precedences: [], questions: [] }, questions: [],
        template: { ...editor.backend.templates[0], id: 'preview-' + name, revision: 0, name },
        diagnostics: [], feasibility: { status: 'feasible', calculationParameterSetID: 'day' },
    }))
    drafts[2] = { ...drafts[2], template: null, intent: null, diagnostics: ['No compatible route'] }
    const description = 'Generate Stop and Pass and Unavailable separately.'
    const filename = './components/ProcessAgentDialog.vue'
    function open(pendingBatch, version = 'version') {
        const f = componentFixture(filename, {}, { scope, pendingBatch })
        t.after(f.stop)
        f.intercept((_method, url, input) => {
            if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...context, contextVersion: version } })
            if (url.endsWith('/GenerateDraft')) {
                assert.equal(input.allowMultiple, true)
                assert.equal(input.description, description)
                return Promise.resolve({ data: { schemaVersion: '1', drafts, diagnostics: [], agentID: 'deepseek', generationAttempts: 3 } })
            }
            if (url.endsWith('/SaveGeneratedDrafts')) return Promise.resolve({ data: { templates: input.drafts.map((draft, i) =>
                ({ ...editor.backend.templates[0], id: 'saved' + i, name: draft.processName, revision: 1 })) } })
        })
        return f
    }
    const first = open(null)
    await first.state.loadContext()
    first.state.description.value = description
    await first.state.generate()
    assert.equal(first.requests.filter(req => req.url.endsWith('/GenerateDraft')).length, 1)
    assert.deepEqual(first.state.batch.value.drafts.map(draft => draft.processName), ['Stop', 'Pass', 'Unavailable'])
    const expectedCounts = { batchRetries: 1, draftRepairs: [{ itemIndex: 2, processName: 'Pass', count: 1 }] }
    assert.deepEqual(first.state.legacyRetryCounts.value, expectedCounts)
    const selector = renderControl(filename, first, node => node.tag === 'el-tabs' && node.loc.source.includes('@update:model-value="switchReviewTab"'))
    selector().props['onUpdate:modelValue']('proposal-3')
    assert.equal(first.state.canAdopt.value, true)
    assert.deepEqual(first.state.result.value.diagnostics, ['No compatible route'])
    const retained = { ...first.state.batch.value, saveRequestID: undefined }
    first.state.close()
    const reopened = open(retained, 'changed')
    await reopened.state.loadContext(undefined, retained)
    reopened.state.selectDraft(1)
    assert.equal(reopened.state.canAdopt.value, true)
    await reopened.state.adopt()
    const req = reopened.requests.at(-1)
    assert.match(req.url, /SaveGeneratedDrafts$/)
    assert.deepEqual(req.config.drafts.map(d => d.processName), ['Stop', 'Pass', 'Unavailable'])
    assert.equal(JSON.parse(req.config.drafts[2].rawOutput).diagnostics[0], 'No compatible route')
    assert.equal(reopened.requests.some(r => /CompileAgentDraft|GenerateDraft$/.test(r.url)), false)
    editor.state.agentVisible.value = true
    editor.state.openSavedAgentDrafts(...reopened.emitted.at(-1).slice(1))
    assert.equal(editor.state.current.value.name, 'Pass')
    assert.equal(editor.state.templates.value.find(item => item.id === source.id).name, 'Original unsaved edit')
    assert.equal(editor.state.pendingAgentBatch.value, null)
    editor.props.stationSchemeID = 'other'
    editor.state.agentVisible.value = true
    editor.state.rememberAgentBatch(retained)
    assert.equal(editor.state.pendingAgentBatch.value, null)
})

test('closing the generator while the provider runs drops the late response', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const f = componentFixture('./components/ProcessAgentDialog.vue', {}, { scope })
    t.after(f.stop)
    const generation = defer()
    f.intercept((_method, url) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1',
            contextVersion: 'snapshot', agents: ['deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: '',
            catalog: f.backend.catalog, layout: { nodes: [], links: [] } } })
        if (url.endsWith('/GenerateDraft')) return generation.promise
    })
    await f.state.loadContext()
    f.state.description.value = 'Generate'
    const pending = f.state.generate()
    f.state.close()
    generation.resolve({ data: { schemaVersion: '1', questions: [], diagnostics: [], intent: null } })
    await pending
    assert.equal(f.state.result.value, null)
    assert.deepEqual(f.emitted, [['close']])
})

test('the generator displays streamed progress before completion and cancels without losing reviewed drafts', async t => {
    const filename = './components/ProcessAgentDialog.vue'
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const previous = { schemaVersion: '1', processName: 'Existing', diagnostics: [], questions: [] }
    const retained = { ...scope, description: 'Stop and turn back', agentID: 'deepseek', stationType: 'auto',
        contextVersion: 'v1', calculationParameterSetID: 'day', drafts: [previous], selectedIndex: 0, diagnostics: [] }
    const f = componentFixture(filename, {}, { scope, pendingBatch: retained })
    t.after(f.stop)
    let stream, signal
    f.intercept((_method, url, _input, options) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1', contextVersion: 'v1',
            agents: ['deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: 'day' } })
        if (url.endsWith('/GenerateDraft')) {
            signal = options.signal
            return Promise.resolve({ headers: { 'content-type': 'application/x-ndjson' },
                data: new ReadableStream({ start(controller) { stream = controller } }) })
        }
    })
    const send = async frame => {
        stream.enqueue(new TextEncoder().encode(JSON.stringify(frame) + '\n'))
        await settle()
    }
    let now = 0, tick
    t.mock.method(performance, 'now', () => now)
    t.mock.method(globalThis, 'setInterval', callback => { tick = callback; return 9 })
    const clearTimer = t.mock.method(globalThis, 'clearInterval', () => {})
    await f.state.loadContext(undefined, retained)
    const first = f.state.generate()
    await send({ type: 'progress', progress: { stage: 'request', attempt: 1 } })
    assert.match(f.state.progressLabel.value, /Waiting for DeepSeek/)
    const batchRetry = { requestNumber: 2, scope: 'batch', reasons: ['Missing a process'] }
    await send({ type: 'progress', progress: { stage: 'repair', attempt: 2, retry: batchRetry } })
    assert.match(f.state.progressLabel.value, /batch retry/i)
    assert.match(f.state.retryLabel(batchRetry), /Model request 2.*entire batch/)
    now = 3200
    tick()
    assert.equal(f.state.elapsedSeconds.value, 3)
    await send({ type: 'progress', progress: { stage: 'output', outputChars: 0 } })
    assert.match(f.state.progressLabel.value, /Waiting for the draft text/)
    const snippet = '{"name":"<接车>","minDuration":3}'
    await send({ type: 'progress', progress: { stage: 'output', outputChars: 350, outputPreview: snippet } })
    await send({ type: 'progress', progress: { stage: 'waiting' } })
    assert.match(f.state.progressLabel.value, /Receiving the revised draft from DeepSeek/)
    assert.equal(f.state.progress.value.outputChars, 350)
    assert.equal(f.state.progress.value.attempt, 2)
    const preview = renderControl(filename, f, node => node.tag === 'pre' && node.loc.source.includes('outputPreview'))
    assert.equal(preview().children, snippet)
    await send({ type: 'progress', progress: { stage: 'validation', itemIndex: 2, itemCount: 2, processName: 'Turnaround' } })
    assert.match(f.state.progressItem.value, /Draft 2 of 2.*Turnaround/)
    assert.match(f.state.progressLabel.value, /time, space and resource occupancy in SwitchYard/)
    assert.equal(f.state.modelActive.value, false)
    assert.equal(f.state.progress.value.outputPreview, undefined)
    assert.equal(f.state.progress.value.outputChars, undefined)
    assert.equal(f.state.progress.value.requestNumber, undefined)
    assert.equal(f.state.draftProgressLabel(1), f.state.progressLabel.value)
    assert.match(f.state.draftProgressLabel(0), /Awaiting validation/)
    assert.equal(f.state.draftTabLabel({ index: 0, accepted: false, draft: { ...previous, feasibility: { status: 'feasible' } } }), previous.processName)
    for (const [feasibilityStatus, label] of [
        ['feasible', /found a feasible schedule/],
        ['unknown', /could not determine feasibility/],
        ['infeasible', /found no feasible schedule/],
        ['invalid', /needs completion/],
    ]) {
        await send({ type: 'progress', progress: { stage: 'validated', feasibilityStatus } })
        assert.match(f.state.progressLabel.value, label)
    }
    await send({ type: 'progress', progress: { stage: 'validated', accepted: false } })
    assert.match(f.state.progressLabel.value, /needs completion/)
    const draftRetry = { requestNumber: 3, scope: 'draft', itemIndex: 2, processName: 'Turnaround', reasons: ['Route does not return to the same end'] }
    await send({ type: 'progress', progress: { stage: 'repair', attempt: 3, retry: draftRetry } })
    assert.match(f.state.progressLabel.value, /revision/)
    assert.match(f.state.progressItem.value, /Draft 2.*Turnaround/)
    assert.match(f.state.draftProgressLabel(1), /is revising this draft/)
    assert.match(f.state.retryLabel(draftRetry), /Model request 3.*Revise draft 2.*Turnaround/)
    assert.deepEqual(f.state.latestRetries.value, [draftRetry, batchRetry])
    assert.equal(f.state.progress.value.outputChars, undefined)
    assert.equal(f.state.progress.value.outputPreview, undefined)
    const cancel = renderControl(filename, f, node => node.tag === 'el-button' && node.loc.source.includes('@click="cancelGeneration"'))
    cancel().props.onClick()
    assert.equal(signal.aborted, true)
    assert.equal(f.state.canGenerate.value, true)
    assert.equal(f.state.generationCancelled.value, true)
    assert.equal(f.state.result.value.processName, 'Existing')
    assert.equal(clearTimer.mock.callCount(), 1)
    assert.ok(!f.emitted.some(event => event[0] === 'close'))
    // A provider that races cancellation must not replace a newer attempt.
    const oldStream = stream
    const second = f.state.generate()
    await send({ type: 'progress', progress: { stage: 'request', attempt: 1 } })
    assert.equal(f.state.elapsedSeconds.value, 0)
    assert.deepEqual(f.state.retryHistory.value, [])
    assert.equal(f.state.generationCancelled.value, false)
    assert.equal(f.state.progressItem.value, '')
    try { oldStream.close() } catch { /* The reader may already have cancelled the first stream. */ }
    await first
    assert.equal(f.state.generating.value, true)
    stream.close()
    await second
    assert.equal(f.state.generating.value, false)
    assert.match(f.state.error.value, /progress connection was interrupted/i)
    assert.equal(f.state.result.value.processName, 'Existing')
    assert.equal(clearTimer.mock.callCount(), 2)
})

test('batch retry reasons remain visible after an empty result and survive review of successful drafts', async t => {
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const filename = './components/ProcessAgentDialog.vue'
    const retry = { requestNumber: 2, scope: 'batch', reasons: ['Expected ten processes'] }
    const batch = { schemaVersion: '1', generationAttempts: 2, drafts: [], diagnostics: ['Incomplete batch'], retryHistory: [retry] }
    function open(pendingBatch) {
        const f = componentFixture(filename, {}, { scope, pendingBatch })
        t.after(f.stop)
        f.intercept((_method, url) => {
            if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1', contextVersion: 'v1',
                agents: ['deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: 'day' } })
            if (url.endsWith('/GenerateDraft')) return Promise.resolve({ data: batch })
        })
        return f
    }
    const first = open()
    await first.state.loadContext()
    first.state.description.value = 'Generate ten processes'
    await first.state.generate()
    assert.equal(first.state.result.value, null)
    assert.equal(first.state.requestCount.value, 2)
    assert.match(first.state.error.value, /Incomplete batch/)
    function readRendered(node) {
        if (Array.isArray(node)) return node.map(readRendered).join('')
        return typeof node === 'string' ? node : node?.children ? readRendered(node.children) : ''
    }
    const section = renderControl(filename, first, node => node.tag === 'section' &&
        node.props.some(prop => prop.value?.content === 'agent-retries'))
    assert.match(readRendered(section()), /Model request 2.*Retry entire batch.*Expected ten processes/s)

    batch.drafts = ['Stop', 'Pass'].map(processName => ({ schemaVersion: '1', processName, diagnostics: [], questions: [] }))
    batch.diagnostics = []
    await first.state.generate()
    const retained = first.state.batch.value
    const reopened = open(retained)
    await reopened.state.loadContext(undefined, retained)
    assert.deepEqual(reopened.state.retryHistory.value, [retry])
    assert.deepEqual(reopened.state.latestRetries.value[0].reasons, ['Expected ten processes'])

    delete batch.retryHistory
    await first.state.generate()
    assert.equal(first.state.legacyRetryCounts.value, undefined)
    assert.match(readRendered(section()), /2 requests.*no reason details/s)
    batch.generationAttempts = 1
    await first.state.generate()
    assert.doesNotMatch(readRendered(section()), /Retries in this generation/)
})

test('the open dialog preserves complete reasoning deltas by model request, apart from draft output and retained drafts', async t => {
    const filename = './components/ProcessAgentDialog.vue'
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const f = componentFixture(filename, {}, { scope })
    t.after(f.stop)
    let stream
    f.intercept((_method, url) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1', contextVersion: 'v',
            agents: ['deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: 'day' } })
        if (url.endsWith('/GenerateDraft')) return Promise.resolve({ headers: { 'content-type': 'application/x-ndjson' },
            data: new ReadableStream({ start(controller) { stream = controller } }) })
    })
    const send = async frame => { stream.enqueue(new TextEncoder().encode(JSON.stringify(frame) + '\n')); await settle() }
    const step = progress => send({ type: 'progress', progress })
    function renderedText(node) {
        if (Array.isArray(node)) return node.map(renderedText).join('')
        return typeof node === 'string' ? node : node?.children ? renderedText(node.children) : ''
    }
    const details = renderControl(filename, f, node => node.tag === 'details' && node.loc.source.includes('class="agent-reasoning"'))
    const long = '甲\n乙 '.repeat(2700)
    await f.state.loadContext()
    f.state.description.value = 'Generate batch'
    const first = f.state.generate()
    await step({ stage: 'request', requestNumber: 1 })
    assert.match(renderedText(details()), /Waiting for reasoning text/)
    await step({ stage: 'reasoning', requestNumber: 1, reasoningDelta: '  begin\n' })
    await step({ stage: 'reasoning', requestNumber: 1, reasoningDelta: long })
    await step({ stage: 'reasoning', requestNumber: 1, reasoningDelta: '<script>尾</script>  ' })
    await step({ stage: 'output', requestNumber: 1, outputChars: 80, outputPreview: 'draft output' })
    const stop = { itemIndex: 1, itemCount: 2, processName: '保定至邯郸停站通过' }
    await step({ stage: 'review', ...stop })
    assert.match(f.state.progressLabel.value, /Checking the draft against its source/)
    assert.match(f.state.progressItem.value, /Draft 1 of 2.*保定至邯郸停站通过/)
    assert.match(renderedText(details()), /Request history/)
    assert.equal(details().props.open, false)
    assert.equal(f.state.progress.value.outputPreview, undefined)
    await step({ stage: 'validation', ...stop })
    assert.match(f.state.progressLabel.value, /Checking time, space and resource occupancy in SwitchYard/)
    assert.equal(f.state.reasoningLog.value.length, 1)
    assert.equal(f.state.progress.value.requestNumber, undefined)
    await step({ stage: 'repair', requestNumber: 2, attempt: 2, retry: { requestNumber: 2, scope: 'batch', reasons: ['Count'] } })
    await step({ stage: 'reasoning', requestNumber: 2, reasoningDelta: 'batch retry' })
    assert.equal(f.state.progressItem.value, '')
    assert.equal(details().props.open, true)
    await step({ stage: 'repair', requestNumber: 3, attempt: 3, itemIndex: 2, processName: 'Turnaround',
        retry: { requestNumber: 3, scope: 'draft', itemIndex: 2, reasons: ['Route'] } })
    await step({ stage: 'reasoning', requestNumber: 3, reasoningDelta: 'draft revision' })
    assert.match(f.state.progressLabel.value, /preparing a draft revision/)
    assert.match(f.state.progressItem.value, /Draft 2.*Turnaround/)
    assert.equal(f.state.reasoningLog.value[0].text, '  begin\n' + long + '<script>尾</script>  ')
    assert.match(renderedText(details()), /Model request 2.*batch retry.*Model request 3.*Draft 2.*Turnaround.*draft revision/s)
    assert.doesNotMatch(renderedText(details()), /draft output/)
    f.state.cancelGeneration()
    await first
    assert.equal(f.state.reasoningLog.value.length, 3)
    assert.match(renderedText(details()), /Request history/)
    const second = f.state.generate()
    assert.equal(f.state.reasoningLog.value.length, 0)
    await step({ stage: 'request', requestNumber: 1 })
    await send({ type: 'result', result: { schemaVersion: '1', generationAttempts: 1, drafts: ['Stop', 'Pass'].map(processName =>
        ({ processName, diagnostics: [], questions: [], schemaVersion: '1' })), diagnostics: [] } })
    await second
    assert.match(renderedText(details()), /No reasoning text received/)
    assert.ok(!JSON.stringify(f.state.batch.value).includes('reasoning'))
    const third = f.state.generate()
    await step({ stage: 'request' })
    await step({ stage: 'reasoning', reasoningDelta: 'complete' })
    await step({ stage: 'reasoning', reasoningDelta: ' reasoning text' })
    await step({ stage: 'validation', itemIndex: 1 })
    assert.equal(f.state.reasoningLog.value.length, 1)
    assert.match(renderedText(details()), /Request history/)
    await send({ type: 'result', result: { schemaVersion: '1', generationAttempts: 1, drafts: [], diagnostics: ['Incomplete batch'] } })
    await third
    assert.match(renderedText(details()), /complete reasoning text/)
    f.state.stationType.value = 'other'
    assert.equal(f.state.showReasoning.value, false)
    assert.equal(f.state.reasoningLog.value.length, 0)
})

test('draft tabs stream before a batch finishes, keep siblings during repair, and restore reviewed drafts after cancellation or disconnect', async t => {
    const filename = './components/ProcessAgentDialog.vue'
    const scope = { instanceID: 'i', stationSchemeID: 's' }
    const f = componentFixture(filename, {}, { scope })
    t.after(f.stop)
    let stream
    f.intercept((_method, url) => {
        if (url.endsWith('/AgentContext')) return Promise.resolve({ data: { ...scope, schemaVersion: '1', contextVersion: 'v',
            agents: ['deepseek'], defaultAgentID: 'deepseek', calculationParameterSetID: 'day' } })
        if (url.endsWith('/GenerateDraft')) return Promise.resolve({ headers: { 'content-type': 'application/x-ndjson' },
            data: new ReadableStream({ start(controller) { stream = controller } }) })
    })
    const send = async frame => { stream.enqueue(new TextEncoder().encode(JSON.stringify(frame) + '\n')); await settle() }
    const draft = name => ({ schemaVersion: '1', processName: name, diagnostics: [], questions: [],
        intent: { name, activities: [], precedences: [], questions: [] },
        template: { ...f.backend.templates[0], id: name, name, revision: 0 },
        feasibility: { status: 'feasible', calculationParameterSetID: 'day' } })
    const preview = (itemIndex, name, accepted) => send({ type: 'progress', progress: {
        stage: 'preview', itemIndex, draft: accepted === false
            ? { ...draft(name), template: null, feasibility: null, diagnostics: ['Missing activity source.'] }
            : draft(name), accepted: accepted === true ? true : undefined } })
    const names = () => f.state.draftTabs.value.map(tab => tab.draft.processName)
    const panes = renderControl(filename, f, node => node.tag === 'el-tab-pane' && node.loc.source.includes('v-for="tab in draftTabs"'))
    const tabControl = renderControl(filename, f, node => node.tag === 'el-tabs' && node.loc.source.includes('switchReviewTab'))

    await f.state.loadContext()
    f.state.description.value = 'Two independent processes'
    const first = f.state.generate()
    await preview(1, 'A first attempt')
    assert.equal(f.state.generating.value, true)
    assert.deepEqual(names(), ['A first attempt'])
    assert.deepEqual(panes().children.map(vnode => vnode.props.label), ['A first attempt'])
    assert.equal(f.state.result.value.processName, 'A first attempt')
    assert.equal(f.state.activeTab.value, 'proposal')
    assert.equal(f.state.canAdopt.value, false)
    await preview(2, 'B first attempt', false)
    assert.deepEqual(panes().children.map(vnode => vnode.props.label), ['A first attempt', 'B first attempt · Needs completion'])
    tabControl().props['onUpdate:modelValue']('proposal-2')
    assert.equal(f.state.result.value.processName, 'B first attempt')
    assert.deepEqual(f.state.result.value.diagnostics, ['Missing activity source.'])
    assert.equal(f.state.activeTab.value, 'proposal-2')
    assert.equal(f.state.batch.value, null)

    await send({ type: 'progress', progress: { stage: 'repair', retry: { requestNumber: 2, scope: 'batch', reasons: ['Wrong count'] } } })
    assert.deepEqual(names(), [])
    assert.equal(f.state.result.value, null)
    await preview(1, 'A')
    await preview(2, 'B')
    f.state.switchReviewTab('proposal-2')
    await send({ type: 'progress', progress: { stage: 'repair', itemIndex: 1,
        retry: { requestNumber: 3, scope: 'draft', itemIndex: 1, reasons: ['Wrong route'] } } })
    assert.ok(names().includes('B'))
    assert.equal(f.state.result.value.processName, 'B')
    await preview(1, 'A repaired', true)
    assert.deepEqual(names(), ['A repaired', 'B'])
    assert.equal(f.state.result.value.processName, 'B')
    await preview(2, 'B', true)
    assert.equal(f.state.canAdopt.value, false)
    await send({ type: 'result', result: { schemaVersion: '1', agentID: 'deepseek', generationAttempts: 3,
        drafts: [draft('A repaired'), draft('B')], diagnostics: [] } })
    await first
    assert.equal(f.state.batch.value.selectedIndex, 1)
    assert.equal(f.state.activeTab.value, 'proposal-2')
    assert.equal(f.state.result.value.processName, 'B')
    assert.equal(f.state.canAdopt.value, true)
    const batch = f.state.batch.value

    for (const end of ['cancel', 'disconnect']) {
        const pending = f.state.generate()
        await preview(1, 'Temporary draft')
        assert.deepEqual(names(), ['Temporary draft'])
        if (end === 'cancel') f.state.cancelGeneration()
        else stream.close()
        await pending
        assert.equal(f.state.generating.value, false)
        assert.deepEqual(f.state.batch.value, batch)
        assert.deepEqual(names(), ['A repaired', 'B'])
        assert.equal(f.state.result.value.processName, 'B')
        assert.equal(f.state.activeTab.value, 'proposal-2')
        if (end === 'disconnect') assert.match(f.state.error.value, /connection was interrupted/i)
    }
})
