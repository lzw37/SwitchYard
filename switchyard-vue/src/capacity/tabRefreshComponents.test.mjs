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
function componentFixture(filename, overrides = {}) {
    const requests = [], errors = [], cleanup = [], confirmations = []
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
    const response = (method, url, config) => {
        requests.push({ method, url, config })
        const special = intercept?.(method, url, config)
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
    const axios = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (url, config) => response(method, url, config)]))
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
        '@/stores/auth': { useAuthStore: () => ({ isAdmin: false, username: 'test', ...backend.auth }) },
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
    globalThis.window ??= { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }
    const scope = vue.effectScope()
    const props = vue.reactive({ selectedInstanceId: 'i', instanceID: 'i', stationSchemeID: 's', active: true, preview: false })
    const component = load(fileURLToPath(new URL(filename, import.meta.url))).default
    const state = scope.run(() => component.setup(props, { expose() {}, emit() {} }))
    return { state, props, backend, requests, errors, capacity, confirmations, confirm: handler => { confirm = handler }, intercept: handler => { intercept = handler },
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
    const alert = renderControl('./components/OperationProcessEditor.vue', f, node => node.tag === 'el-alert' && node.loc.source.includes(':title="feasibilityResult.summary"'))
    assert.equal(alert().props.type, 'error')
    f.state.feasibilityResult.value.status = 'unknown'
    assert.equal(alert().props.type, 'warning')
    f.state.feasibilityResult.value.status = 'feasible'
    assert.equal(alert().props.type, 'success')
    f.state.locateFeasibilityIssue(issue)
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
