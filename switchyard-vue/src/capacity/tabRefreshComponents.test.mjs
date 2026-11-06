import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import { compileScript, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import { useDeferredTabRefresh } from './useDeferredTabRefresh.ts'
import { mergeProcessTemplateRefresh } from './processTemplateRefresh.ts'

const require = createRequire(import.meta.url)
const sourceRoot = fileURLToPath(new URL('../', import.meta.url))
const settle = async () => { for (let i = 0; i < 25; i++) { await Promise.resolve(); await vue.nextTick() } }
const defer = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

// Execute real SFC setup/watchers and loaders, while leaving presentation components unmounted.
function componentFixture(filename, overrides = {}) {
    const requests = [], errors = [], cleanup = []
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
    let intercept
    const response = (method, url, config) => {
        requests.push({ method, url, config })
        const special = intercept?.(method, url, config)
        if (special) return special
        let data
        if (url.endsWith('/GetStationSchemes')) data = backend.schemes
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
        'element-plus': { ElMessage: messages, ElMessageBox: { confirm: async () => {} } },
        '@/stores/capacity': { useCapacityStore: () => capacity },
        '@/stores/auth': { useAuthStore: () => ({ isAdmin: false, username: 'test' }) },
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
    return { state, props, backend, requests, errors, capacity, intercept: handler => { intercept = handler },
        stop() { cleanup.forEach(fn => fn()); scope.stop() } }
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
