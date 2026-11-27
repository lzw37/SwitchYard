import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse, compileScript } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'

const flush = () => new Promise(setImmediate)
function fixture(t, file, props, api, extras = {}) {
    const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
    const source = ts.transpileModule(compileScript(descriptor, { id: file }).content, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const exports = {}, unmount = [], events = []
    let leaveRoute
    const storage = extras.storage || new Map()
    runInNewContext(source, { exports, console: { error() {} }, AbortController, Blob, FormData, ...extras.globals, localStorage: {
        getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
    }, require(name) {
        if (name === 'vue') return { ...vue, onMounted() {}, onBeforeUnmount(fn) { unmount.push(fn) } }
        if (name === 'vue-i18n') return { useI18n: () => ({ t: key => key, locale: vue.ref('zh') }) }
        if (name === 'vue-router') return { useRouter: () => extras.router || {}, onBeforeRouteLeave(fn) { leaveRoute = fn } }
        if (name === '@/stores/auth') return { useAuthStore: () => ({ hydrateFromStorage() {}, username: 'test', role: '', ...extras.auth }) }
        if (name === '@/utils/axios') return { default: api }
        if (name === 'element-plus') return { ElMessage: { error() {}, success() {} }, ElMessageBox: { confirm: async () => {} } }
        if (name === '@element-plus/icons-vue') return {}
        if (name in extras) return extras[name]
        if (name.endsWith('.vue') || name.endsWith('/actionIcons') || name === './planNavigation') return {}
        throw new Error(`Unexpected import ${name}`)
    } })
    const scope = vue.effectScope()
    const reactiveProps = vue.reactive(props)
    const state = scope.run(() => exports.default.setup(reactiveProps, { expose() {}, emit: (...args) => events.push(args) }))
    t.after(() => { unmount.forEach(fn => fn()); scope.stop() })
    return { state, props: reactiveProps, events, storage, leaveRoute: () => leaveRoute() }
}

test('switching tabs refreshes instance names without discarding a draft when its instance disappears', async t => {
    let rows = [{ id: 'i', name: 'Before', isActive: 1 }]
    const f = fixture(t, './CapacityMain.vue', {}, { get: async () => ({ data: rows }) })
    await f.state.loadInstances()
    assert.equal(f.state.selectedInstance.value, null, 'listing projects does not load the first project')
    f.state.loadProject(rows[0])
    assert.equal(f.state.selectedInstance.value, 'i')
    rows = [{ id: 'i', name: 'Renamed', isActive: 1 }]
    f.state.activeTab.value = 'routeDesign'
    await flush()
    assert.equal(f.state.activeInstances.value[0].name, 'Renamed')
    rows = []
    f.state.activeTab.value = 'stationLayout'
    await flush()
    assert.equal(f.state.selectedInstance.value, 'i')
    assert.equal(f.state.unavailableInstance.value.name, 'Renamed')
    assert.deepEqual([...f.state.activeInstances.value], [])
})

test('instance refresh errors and older responses cannot clear or replace the selected scope', async t => {
    const requests = []
    const f = fixture(t, './CapacityMain.vue', {}, { get: () => new Promise((resolve, reject) => requests.push({ resolve, reject })) })
    const first = f.state.loadInstances(), second = f.state.loadInstances()
    requests[1].resolve({ data: [{ id: 'new', name: 'Latest', isActive: 1 }] })
    await second
    requests[0].resolve({ data: [{ id: 'old', name: 'Earlier', isActive: 1 }] })
    await first
    assert.equal(f.state.selectedInstance.value, null)
    f.state.loadProject(f.state.instances.value[0])
    const failed = f.state.loadInstances({ preserveSelection: true })
    requests[2].reject(new Error('offline'))
    await failed
    assert.equal(f.state.selectedInstance.value, 'new')
    assert.equal(f.state.instances.value[0].name, 'Latest')
})

test('project loading is explicit, remembers the account selection, and leaving clears navigation', async t => {
    const rows = [{ id: 'A', name: 'Alpha', isActive: 1 }, { id: 'B', name: 'Beta', isActive: 0 }]
    const f = fixture(t, './CapacityMain.vue', {}, { get: async () => ({ data: rows }) })
    await f.state.initializeProjects()
    assert.equal(f.state.activeTab.value, 'stationLayout')
    assert.equal(f.state.showInstanceManager.value, true, 'startup without a loaded project opens management')
    f.state.loadProject(rows[1])
    assert.equal(f.state.selectedInstance.value, null, 'disabled projects cannot be loaded')
    assert.equal(f.state.showInstanceManager.value, true)
    f.state.loadProject(rows[0])
    assert.equal(f.state.showInstanceManager.value, false, 'loading a project closes management')
    assert.equal(f.storage.get('capacity:current-project:test'), 'A')
    const restored = fixture(t, './CapacityMain.vue', {}, { get: async () => ({ data: rows }) }, { storage: f.storage })
    await restored.state.initializeProjects()
    assert.equal(restored.state.selectedInstance.value, 'A')
    assert.equal(restored.state.activeTab.value, 'stationLayout')
    assert.equal(restored.state.showInstanceManager.value, false, 'a restored project opens the station layout directly')
    f.state.newSolveTaskRequest.value = { requestId: 1 }
    f.state.viewPlanRequest.value = { requestId: 2 }
    f.state.activeTab.value = 'routeDesign'
    f.state.unloadProject()
    assert.equal(f.state.selectedInstance.value, null)
    assert.equal(f.state.activeTab.value, 'stationLayout')
    assert.equal(f.state.showInstanceManager.value, true)
    assert.equal(f.state.newSolveTaskRequest.value, null)
    assert.equal(f.state.viewPlanRequest.value, null)
    assert.equal(f.storage.size, 0)
    await f.state.loadInstances()
    assert.equal(f.state.selectedInstance.value, null, 'refresh cannot reload a project after leaving it')
})

test('restoration rejects unavailable projects and never uses another account selection', async t => {
    for (const storedId of ['missing', 'disabled']) {
        const storage = new Map([['capacity:current-project:test', storedId], ['capacity:current-project:other', 'active']])
        const f = fixture(t, './CapacityMain.vue', {}, { get: async () => ({ data: [{ id: 'active', isActive: 1 }, { id: 'disabled', isActive: 0 }] }) }, { storage })
        await f.state.initializeProjects()
        assert.equal(f.state.selectedInstance.value, null)
        assert.equal(f.state.showInstanceManager.value, true)
        assert.equal(storage.has('capacity:current-project:test'), false)
        assert.equal(storage.get('capacity:current-project:other'), 'active')
    }
})

test('deleting or disabling the loaded project leaves it without loading a replacement', async t => {
    let rows = [{ id: 'A', name: 'Alpha', isActive: 1 }, { id: 'B', name: 'Beta', isActive: 1 }]
    const f = fixture(t, './CapacityMain.vue', {}, { get: async () => ({ data: rows }) })
    await f.state.loadInstances()
    f.state.loadProject(rows[0])
    f.state.handleProjectDeleted('B')
    assert.equal(f.state.selectedInstance.value, 'A')
    rows = [{ ...rows[0], isActive: 0 }, rows[1]]
    await f.state.loadInstances({ preserveSelection: false })
    assert.equal(f.state.selectedInstance.value, null)
    assert.equal(f.state.activeTab.value, 'stationLayout')
    assert.equal(f.state.showInstanceManager.value, true)
    f.state.loadProject(rows[1])
    f.state.handleProjectDeleted('B')
    assert.equal(f.state.selectedInstance.value, null)
    assert.equal(f.storage.size, 0)
})

test('management opens on demand without changing the workspace tab and loading returns to station layout', async t => {
    const rows = [{ id: 'A', name: 'Alpha', isActive: 1 }, { id: 'B', name: 'Beta', isActive: 1 }]
    let requests = 0
    const f = fixture(t, './CapacityMain.vue', {}, { get: async () => { requests++; return { data: rows } } })
    await f.state.initializeProjects()
    f.state.loadProject(rows[0])
    f.state.activeTab.value = 'routeDesign'
    await flush()
    assert.equal(f.state.showInstanceManager.value, false, 'switching tabs cannot open management')
    const before = requests
    f.state.openProjectManager()
    await flush()
    assert.equal(requests, before + 1, 'opening management refreshes project metadata')
    assert.equal(f.state.showInstanceManager.value, true)
    assert.equal(f.state.activeTab.value, 'routeDesign', 'management overlays the current workspace')
    f.state.showInstanceManager.value = false
    await f.state.loadInstances()
    assert.equal(f.state.showInstanceManager.value, false, 'background refresh cannot reopen a dismissed dialog')
    f.state.openProjectManager()
    await flush()
    f.state.loadProject(rows[1])
    assert.equal(f.state.selectedInstance.value, 'B')
    assert.equal(f.state.showInstanceManager.value, false)
    assert.equal(f.state.activeTab.value, 'stationLayout')
})

test('canceling layout navigation preserves the tab, project, authentication and pending plan requests', async t => {
    const rows = [{ id: 'A', isActive: 1 }, { id: 'B', isActive: 1 }]
    let loggedOut = false, redirected = false
    const f = fixture(t, './CapacityMain.vue', {}, { get: async () => ({ data: rows }) }, {
        auth: { clearAuth() { loggedOut = true } }, router: { replace() { redirected = true } },
        './planNavigation': { normalizePlanNavigation: scope => scope },
    })
    await f.state.loadInstances()
    await f.state.loadProject(rows[0])
    f.state.stationLayout.value = { confirmLeave: async () => false }
    const plan = { instanceId: 'A', stationSchemeId: 'S', operationPlanId: 'P' }
    assert.equal(await f.state.beforeTabLeave('routeDesign', 'stationLayout'), false)
    assert.equal(await f.leaveRoute(), false)
    await f.state.openModelSolving(plan)
    await f.state.openResultPlan(plan)
    await f.state.loadProject(rows[1])
    assert.equal(await f.state.unloadProject(), false)
    await f.state.handleUserMenuCommand('logout')
    assert.equal(loggedOut, false)
    assert.equal(redirected, false)
    assert.equal(f.state.selectedInstance.value, 'A')
    assert.equal(f.state.activeTab.value, 'stationLayout')
    assert.equal(f.state.newSolveTaskRequest.value, null)
    assert.equal(f.state.viewPlanRequest.value, null)
})

test('overlapping layout navigation prompts once and only proceeds to the latest destination', async t => {
    const rows = [{ id: 'A', isActive: 1 }]
    const f = fixture(t, './CapacityMain.vue', {}, { get: async () => ({ data: rows }) }, {
        './planNavigation': { normalizePlanNavigation: scope => scope },
    })
    await f.state.loadInstances()
    await f.state.loadProject(rows[0])
    let prompts = 0, resolve
    f.state.stationLayout.value = { confirmLeave() { prompts++; return new Promise(done => { resolve = done }) } }
    const route = f.leaveRoute()
    const openPlan = f.state.openResultPlan({ instanceId: 'A', stationSchemeId: 'S', operationPlanId: 'P' })
    assert.equal(f.state.activeTab.value, 'stationLayout')
    resolve(true)
    assert.equal(await route, false)
    await openPlan
    assert.equal(f.state.activeTab.value, 'operationPlan')
    assert.equal(f.state.viewPlanRequest.value.operationPlanId, 'P')
    assert.equal(f.state.beforeTabLeave('operationPlan', 'stationLayout'), true, 'Element Plus observes the already approved programmatic change')
    assert.equal(prompts, 1)
})

test('startup lookup failure still opens project management for retry', async t => {
    let fail = true
    const rows = [{ id: 'A', name: 'Alpha', isActive: 1 }]
    const storage = new Map([['capacity:current-project:test', 'A']])
    const f = fixture(t, './CapacityMain.vue', {}, { get: async () => {
        if (fail) throw new Error('offline')
        return { data: rows }
    } }, { storage })
    await f.state.initializeProjects()
    assert.equal(f.state.showInstanceManager.value, true)
    assert.equal(f.state.selectedInstance.value, null)
    assert.equal(storage.get('capacity:current-project:test'), 'A', 'network failures keep the remembered selection')
    fail = false
    await f.state.loadInstances()
    assert.equal(f.state.selectedInstance.value, 'A')
    f.state.loadProject(rows[0])
    assert.equal(f.state.showInstanceManager.value, false)
    assert.equal(f.state.activeTab.value, 'stationLayout')
})

function projectManagerFixture(t, rows, api = {}, extras = {}) {
    return fixture(t, './CapacityInstanceManager.vue', { instances: rows, currentInstance: rows[0] || null, loading: false, unavailable: false }, api, {
        '@/components/ui/useViewportSize': { useViewportSize: () => ({ width: vue.ref(1280) }) },
        '@/types/pagination': { DEFAULT_PAGE_SIZES: [10, 20, 50, 100] },
        ...extras,
    })
}

test('archive import uploads multipart data, reports progress, and selects the new project without loading it', async t => {
    const current = { id: 'A', name: 'Alpha', owner: 'test', isActive: 1 }
    let request, finish
    const f = projectManagerFixture(t, [current], {
        post: (url, data, config) => {
            request = { url, data, config }
            return new Promise(resolve => { finish = resolve })
        },
    })
    f.state.openImport()
    f.state.importFormRef.value = { validate: async () => true }
    f.state.importForm.name = '  Migrated project  '
    const input = { files: [new File(['{}'], 'project.capacity')], value: 'selected-file' }
    f.state.selectArchiveFile({ target: input })
    assert.equal(input.value, '', 'the same file can be selected again')
    const pending = f.state.importProject()
    const duplicate = f.state.importProject()
    await flush()
    assert.equal(request.url, '/Capacity/ImportProject')
    assert.ok(request.data instanceof FormData)
    assert.equal(request.data.get('file').name, 'project.capacity')
    assert.equal(request.data.get('name'), 'Migrated project')
    assert.equal(request.config.headers['Content-Type'], 'multipart/form-data')
    assert.equal(request.config.timeout, 0)
    assert.equal(f.state.busy.value, true)
    await duplicate
    request.config.onUploadProgress({ loaded: 4, total: 4 })
    assert.equal(f.state.importProgress.value, 100)
    f.state.loadProject(current)
    assert.equal(f.events.length, 0, 'loading is blocked until the import finishes')
    finish({ data: { id: 'B', name: 'Migrated project', owner: 'test', isActive: 1 } })
    await pending
    assert.equal(f.state.busy.value, false)
    assert.equal(f.state.selectedId.value, 'B')
    assert.equal(f.props.currentInstance.id, 'A')
    assert.deepEqual(f.events, [['instancesChanged']])
    assert.equal(f.state.importDialogVisible.value, false)
    assert.equal(f.state.archiveFile.value, null)
})

test('invalid archive files cannot be submitted and failed imports retain the file for retry', async t => {
    let writes = 0
    const f = projectManagerFixture(t, [], { post: async (_url, data) => {
        writes++
        assert.equal(data.has('name'), false, 'empty name preserves the archived name')
        throw { response: { status: 400, data: 'Unsupported archive version.' } }
    } })
    f.state.openImport()
    f.state.importFormRef.value = { validate: async () => true }
    for (const file of [{ name: 'wrong.txt', size: 4 }, { name: 'empty.capacity', size: 0 }, { name: 'large.capacity', size: 100 * 1024 * 1024 + 1 }]) {
        f.state.selectArchiveFile({ target: { files: [file], value: '' } })
        assert.equal(f.state.archiveFile.value, null)
        assert.ok(f.state.importError.value)
        await f.state.importProject()
    }
    assert.equal(writes, 0)
    const file = new File(['{}'], 'project.capacity')
    f.state.selectArchiveFile({ target: { files: [file], value: '' } })
    await f.state.importProject()
    assert.equal(writes, 1)
    assert.match(f.state.importError.value, /Unsupported archive version/)
    assert.equal(f.state.importDialogVisible.value, true)
    assert.equal(f.state.archiveFile.value, file)
    assert.equal(f.state.busy.value, false)
    assert.deepEqual(f.events, [])
})

test('project export downloads one archive, sanitizes its filename, and releases the URL', async t => {
    const project = { id: 'A', name: 'Invalid/name:?', owner: 'test', isActive: 1 }
    const blob = new Blob(['{}'], { type: 'application/zip' })
    let request, clicked = false, removed = false, revoked, cleanup
    const link = { click() { clicked = true }, remove() { removed = true } }
    const f = projectManagerFixture(t, [project], { get: async (...args) => { request = args; return { data: blob } } }, {
        globals: {
            URL: { createObjectURL: value => { assert.equal(value, blob); return 'blob:archive' }, revokeObjectURL: url => { revoked = url } },
            document: { createElement: name => { assert.equal(name, 'a'); return link }, body: { append: value => { assert.equal(value, link) } } },
            window: { setTimeout: fn => { cleanup = fn } },
        },
    })
    await f.state.exportProject(project)
    assert.equal(request[0], '/Capacity/ExportProject')
    assert.equal(request[1].params.instanceID, 'A')
    assert.equal(request[1].responseType, 'blob')
    assert.equal(request[1].timeout, 0)
    assert.equal(link.download, 'Invalid_name___A.capacity')
    assert.equal(clicked && removed, true)
    assert.equal(f.state.busy.value, false)
    assert.deepEqual(f.events, [])
    cleanup()
    assert.equal(revoked, 'blob:archive')
})

test('export errors decode the blob response and release the busy state', async t => {
    const project = { id: 'A', name: 'Alpha', owner: 'test', isActive: 1 }
    const f = projectManagerFixture(t, [project], { get: async () => { throw { response: { status: 400, data: new Blob(['Snapshot changed.']) } } } })
    assert.equal(await f.state.archiveErrorMessage({ response: { status: 400, data: new Blob(['Snapshot changed.']) } }, 'failed'), 'failed: Snapshot changed.')
    await f.state.exportProject(project)
    assert.equal(f.state.busy.value, false)
    assert.deepEqual(f.events, [])
})

test('canceling the layout prompt blocks project deletion, deactivation or transfer before the server request', async t => {
    const rows = [{ id: 'A', name: 'Alpha', owner: 'test', isActive: 1 }]
    const writes = []
    const f = projectManagerFixture(t, rows, {
        put: async (...args) => writes.push(args), delete: async (...args) => writes.push(args),
    })
    const checked = []
    f.props.beforeProjectUnavailable = async id => { checked.push(id); return false }
    f.state.openEdit(rows[0])
    f.state.formData.isActive = 0
    await f.state.editInstance()
    f.state.formData.isActive = 1
    f.state.formData.owner = 'another-user'
    await f.state.editInstance()
    await f.state.deleteInstance('A')
    assert.deepEqual(checked, ['A', 'A', 'A'])
    assert.deepEqual(writes, [])
    assert.deepEqual(f.events, [])
})

test('project details and cross-page search do not change the loaded project', async t => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: `id-${i}`, name: `Name ${i}`, owner: i === 24 ? 'Alice' : 'Bob', isActive: 1 }))
    const f = projectManagerFixture(t, rows)
    f.state.selectRow(rows[12])
    assert.equal(f.state.selectedProject.value.id, 'id-12')
    assert.equal(f.props.currentInstance.id, 'id-0')
    assert.equal(f.events.length, 0)
    f.state.pagination.pageNumber = 2
    f.state.filter.value = '  ALICE  '
    await flush()
    assert.equal(f.state.pagination.pageNumber, 1)
    assert.equal(f.state.pagedInstances.value.length, 1)
    assert.equal(f.state.pagedInstances.value[0].id, 'id-24')
    for (const query of ['id-24', 'Name 24']) {
        f.state.filter.value = query
        assert.equal(f.state.filteredInstances.value[0].id, 'id-24')
    }
    assert.equal(f.events.length, 0)
    f.state.loadProject(rows[24])
    assert.equal(f.events[0][0], 'load')
    assert.equal(f.events[0][1].id, 'id-24')
    f.props.loading = true
    f.state.loadProject(rows[0])
    assert.equal(f.events.length, 1, 'a pending refresh cannot load a stale row')
})

test('creating and copying select the resulting details without replacing the loaded project', async t => {
    const rows = [{ id: 'original', name: 'Original', owner: 'test', createdDate: '', isActive: 1 }]
    const requests = []
    const f = projectManagerFixture(t, rows, { post: async (url, payload) => {
        requests.push({ url, payload })
        return { data: { ...rows[0], id: url.includes('Copy') ? 'copy' : 'created', name: 'New project' } }
    } })
    f.state.formRef.value = { validate: async () => true, clearValidate() {} }
    f.state.openCreate()
    f.state.formData.name = 'New project'
    await f.state.handleSubmit()
    assert.equal(f.state.selectedId.value, 'created')
    assert.equal(f.props.currentInstance.id, 'original')
    f.state.copyFormRef.value = { validate: async () => true, clearValidate() {} }
    f.state.openCopy(rows[0])
    await f.state.handleCopy()
    assert.equal(f.state.selectedId.value, 'copy')
    assert.equal(f.props.currentInstance.id, 'original')
    assert.equal(f.events.some(([name]) => name === 'load'), false)
    assert.equal(requests[1].payload.sourceInstanceID, 'original')
})

test('parameter metadata refresh preserves a dirty selection removed on the server', async t => {
    const sets = vue.ref([{ id: 'p', name: 'Original', isDefault: true }])
    const f = fixture(t, './components/CalculationParameterSetManager.vue', {
        instanceID: 'i', stationSchemeID: 's', modelValue: 'p', active: true, preserveSelection: true,
    }, {}, { axios: { default: {} }, '../calculationParameterSets': { useCalculationParameterSets: () => ({ sets, loading: vue.ref(false), error: vue.ref(''), reload() {} }) } })
    sets.value = [{ id: 'q', name: 'Replacement', isDefault: true }]
    await flush()
    assert.equal(f.events.length, 0, 'a deleted option cannot switch the scope of a draft')
    f.props.preserveSelection = false
    sets.value = [{ id: 'q', name: 'Renamed', isDefault: true }]
    await flush()
    assert.equal(f.events.length, 0, 'another tab may still hold a draft even when this one is clean')
    f.props.modelValue = ''
    sets.value = [{ id: 'q', name: 'Renamed again', isDefault: true }]
    await flush()
    assert.equal(f.events[0][0], 'update:modelValue')
    assert.equal(f.events[0][1], 'q')
})

test('comparison labels refresh without changing selected plans or unapplied filters', async t => {
    let schemeName = 'Station', planName = 'Plan'
    const scheme = vue.ref('s')
    const api = {
        get: async url => ({ data: url.includes('GetStationSchemes') ? [{ id: 's', name: schemeName }] : [{ operationPlanID: 'p', name: planName }] }),
        post: async () => ({ data: { templates: [], cells: [], routes: [], summary: {} } }),
        isAxiosError: () => false,
    }
    const f = fixture(t, './ResultAnalysis.vue', { selectedInstanceId: 'i', active: true }, api, {
        '@/stores/capacity': { useCapacityStore: () => ({ operationPlanUpdate: null }) },
        './useStationSchemeSelection': { useStationSchemeSelection: () => scheme },
        './resultAnalysis': {},
    })
    await flush()
    f.state.addPlan()
    f.state.formStart.value = '08:30'
    await flush()
    f.props.active = false
    await flush()
    schemeName = 'Station renamed'; planName = 'Plan renamed'
    f.props.active = true
    await flush()
    assert.equal(f.state.labeledComparedPlans.value[0].stationSchemeName, 'Station renamed')
    assert.equal(f.state.labeledComparedPlans.value[0].operationPlanName, 'Plan renamed')
    assert.equal(f.state.comparedPlans.value[0].operationPlanId, 'p')
    assert.equal(f.state.formStart.value, '08:30')
    assert.equal(f.state.applied.value.startSeconds, 0)
    f.props.active = false
    await flush()
    api.get = async url => ({ data: url.includes('GetStationSchemes') ? [{ id: 'other', name: 'Other station' }] : [] })
    f.props.active = true
    await flush()
    assert.equal(scheme.value, 's', 'a deleted shared station cannot reset drafts in other retained tabs')
    assert.equal(f.state.comparedPlans.value[0].operationPlanId, 'p')
})
