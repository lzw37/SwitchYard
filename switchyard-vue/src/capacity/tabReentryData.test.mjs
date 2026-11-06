import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'

// Execute the component's real loaders with controlled requests, including
// delayed responses. This exercises publishing behavior without mounting WebGL.
function loaders(file, names, bindings) {
    const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
    const source = descriptor.scriptSetup.content
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const declarations = ast.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text))
    assert.equal(declarations.length, names.length)
    const context = { console: { error() {} }, ...bindings }
    runInNewContext(ts.transpile(declarations.map(node => node.getText(ast)).join('\n'), { target: ts.ScriptTarget.ES2022 }), context)
    return context
}
const ref = value => ({ value })
const plain = value => JSON.parse(JSON.stringify(value))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

function tractionFixture() {
    const calls = [], draft = ref({ value: 'saved' })
    class Session {
        constructor(scope, value) { this.scope = { ...scope }; this.fingerprint = JSON.stringify(value) }
    }
    const scope = { instanceID: 'I', stationSchemeID: 'S', calculationSetID: 'SET', routeCaseID: 'CASE' }
    const bindings = {
        props: { selectedInstanceId: 'I', active: true }, disposed: false, tabRefreshVersion: 0, tabRefreshDeferred: false,
        schemeVersion: 0, dataVersion: 0, workspaceDataVersion: 0, workspaceEpoch: 0,
        schemeId: ref('S'), selectedSetId: ref('SET'), selectedCaseId: ref('CASE'), selectedRouteId: ref('R'), continuationId: ref(''),
        captureWorkspace: () => draft.value, workspaceFingerprint: JSON.stringify, workspaceSession: new Session(scope, draft.value),
        TractionWorkspaceSession: Session, pendingSave: null, schemes: ref([{ id: 'S', name: 'old' }]),
        gateway: { getStationSchemes: async () => { calls.push('schemes'); return [{ id: 'S', name: 'renamed' }, { id: 'S2' }] } },
        reloadParameterSets: async () => calls.push('parameterSets'),
        loadData: async () => calls.push('layout+routes'),
        loadTractionSets: async () => { calls.push('sets'); return { sets: [{ id: 'SET', name: 'new set name' }], selectedId: 'SET' } },
        loadTractionRoutes: async () => { calls.push('cases'); return [{ id: 'CASE', routeId: 'R' }] },
        loadTractionWorkspace: async () => { calls.push('workspace'); return { value: 'server' } },
        loadTractionCalculation: async () => { calls.push('result'); return { result: 'new' } },
        loadProjectTrains: async () => { calls.push('trains'); return { revision: 2 } },
        loadWorkspaceData: async () => calls.push('initialize'),
        switchCalculationSet: async () => calls.push('switchSet'),
        applyWorkspace: value => { draft.value = plain(value) }, nextTick: async () => {},
        reportWorkspaceError: error => calls.push(error.message),
        capacityStore: { clearStationScheme: () => { bindings.schemeId.value = '' } },
        document: ref({}), routes: ref([]), calculationSets: ref([]), routeCases: ref([]), projectTrains: ref(null),
        calculation: ref({ result: 'old' }), workspaceReady: ref(true), workspaceError: ref(''), saved: ref(true),
        ...Object.fromEntries(['savingWrites', 'workspaceConflict', 'savingTrain', 'batchBusy', 'routeBusy', 'switchingSet',
            'workspaceLoading', 'updatingOccupancy', 'trainParametersVisible', 'lineParametersVisible', 'loadingSchemes',
            'calculationLoadError', 'loadingData', 'loadError'].map(name => [name, ref(name === 'savingWrites' ? 0 : false)])),
    }
    bindings.stationScope = () => ({ instanceID: bindings.props.selectedInstanceId, stationSchemeID: bindings.schemeId.value })
    bindings.setScope = () => ({ ...bindings.stationScope(), calculationSetID: bindings.selectedSetId.value })
    bindings.scopeKey = () => JSON.stringify([bindings.props.selectedInstanceId, bindings.schemeId.value, bindings.selectedSetId.value, bindings.selectedCaseId.value])
    const state = loaders('../traction/TractionMain.vue', ['refreshTabData', 'loadSchemes', 'invalidateTractionReads'], bindings)
    return { state, calls, draft }
}

test('traction reentry refreshes station/parameter catalogs and all clean workspace data', async () => {
    const { state, calls, draft } = tractionFixture()
    await state.refreshTabData()
    assert.deepEqual(calls, ['schemes', 'parameterSets', 'sets', 'layout+routes', 'cases', 'workspace', 'result', 'trains'])
    assert.equal(state.schemes.value[0].name, 'renamed')
    assert.equal(state.selectedSetId.value, 'SET')
    assert.equal(state.selectedCaseId.value, 'CASE')
    assert.equal(draft.value.value, 'server')
    assert.equal(state.workspaceReady.value, true)
    assert.equal(state.calculation.value.result, 'new')
})

test('traction preserves failed-save, in-flight-save, and dialog drafts while refreshing options', async () => {
    for (const kind of ['dirty', 'saving', 'conflict', 'dialog']) {
        const { state, calls, draft } = tractionFixture()
        if (kind === 'dirty') draft.value = { value: 'unsaved' }
        if (kind === 'saving') state.savingWrites.value = 1
        if (kind === 'conflict') state.workspaceConflict.value = true
        if (kind === 'dialog') state.trainParametersVisible.value = true
        const before = plain(draft.value), session = state.workspaceSession
        await state.refreshTabData()
        assert.deepEqual(draft.value, before, kind)
        assert.equal(state.workspaceSession, session, kind)
        assert.equal(state.workspaceReady.value, true, kind)
        assert.equal(state.tabRefreshDeferred, true, kind)
        assert.equal(state.schemes.value[0].name, 'renamed', kind)
        assert.equal(calls.includes('workspace'), false, kind)
    }
})

test('traction does not overwrite an edit made after the workspace GET starts', async () => {
    const { state, draft } = tractionFixture(), read = deferred(), started = deferred()
    state.loadTractionWorkspace = () => { started.resolve(); return read.promise }
    const pending = state.refreshTabData()
    await started.promise
    draft.value = { value: 'edited during request' }
    read.resolve({ value: 'server' })
    await pending
    assert.equal(draft.value.value, 'edited during request')
    assert.equal(state.calculation.value.result, 'old')
    assert.equal(state.workspaceReady.value, true)
})

test('traction ignores an earlier reentry response and preserves data on network failure', async () => {
    const { state } = tractionFixture(), old = deferred()
    state.gateway.getStationSchemes = () => old.promise
    const first = state.refreshTabData()
    state.gateway.getStationSchemes = async () => [{ id: 'S', name: 'latest' }]
    await state.refreshTabData()
    old.resolve([{ id: 'S', name: 'stale' }])
    await first
    assert.equal(state.schemes.value[0].name, 'latest')
    state.gateway.getStationSchemes = async () => { throw new Error('offline') }
    await state.refreshTabData()
    assert.equal(state.schemes.value[0].name, 'latest')
    assert.equal(state.workspaceReady.value, true)
})

test('traction invalidates a late initial/error-reload scheme read across reentry and manual refresh', async () => {
    for (const leaveTab of [false, true]) {
        const { state, calls, draft } = tractionFixture(), old = deferred()
        state.gateway.getStationSchemes = () => old.promise
        const initialRead = state.loadSchemes()
        if (leaveTab) {
            state.props.active = false
            state.workspaceLoading.value = true
            state.invalidateTractionReads()
            assert.equal(state.workspaceLoading.value, false)
            state.props.active = true
        }
        state.gateway.getStationSchemes = async () => [{ id: 'S', name: 'latest' }]
        draft.value = { value: 'unsaved during old read' }
        await state.refreshTabData()
        old.resolve([{ id: 'S', name: 'stale initializer' }])
        await initialRead
        assert.equal(state.schemes.value[0].name, 'latest')
        assert.equal(draft.value.value, 'unsaved during old read')
        assert.equal(calls.includes('initialize'), false)
        assert.equal(state.loadingSchemes.value, false)
        assert.equal(state.loadingData.value, false)
    }
})

test('traction never changes a missing shared station selection that may own another tab draft', async () => {
    for (const method of ['refreshTabData', 'loadSchemes']) {
        for (const list of [[], [{ id: 'S2' }]]) {
            const { state, calls } = tractionFixture()
            state.gateway.getStationSchemes = async () => list
            state.capacityStore.clearStationScheme = () => assert.fail('A refresh must not clear another tab selection')
            await state[method]()
            assert.equal(state.schemeId.value, 'S')
            assert.equal(state.schemes.value.length, list.length)
            assert.equal(calls.includes('initialize'), false)
            assert.equal(calls.includes('workspace'), false)
        }
    }
})

test('traction still selects the first station when the shared selection is initially empty', async () => {
    const { state } = tractionFixture()
    state.schemeId.value = ''
    state.workspaceSession = null
    await state.refreshTabData()
    assert.equal(state.schemeId.value, 'S')
})

function simulationFixture() {
    const calls = [], data = {
        '/StationLayout/GetStationSchemes': [{ id: 'S', name: 'new station' }, { id: 'S2' }],
        '/OperationPlan/GetOperationPlans': [{ operationPlanID: 'P', name: 'new plan' }, { operationPlanID: 'P2' }],
    }
    const bindings = {
        props: { selectedInstanceId: 'I' }, isDisposed: false, catalogRefreshVersion: 0, schemeDataLoadVersion: 0,
        stationSchemeLoadVersion: 0, operationPlanLoadVersion: 0, currentStationSchemeId: ref('S'), currentOperationPlanId: ref('P'),
        stationSchemesInstanceId: ref('I'), stationSchemeOptions: ref([{ id: 'S', name: 'old station' }]),
        operationPlanOptions: ref([{ operationPlanID: 'P', name: 'old plan' }]),
        loadingStationSchemes: ref(false), loadingOperationPlans: ref(false), refreshingSimulation: ref(false), hasScope: ref(true),
        defaultOperationPlanID: 'default', normalizeStationSchemeOption: value => value, normalizeOperationPlanOption: value => value,
        axios: { get: async url => { calls.push(url); return { data: data[url] } } },
        ElMessage: { error: message => calls.push(message) }, t: value => value,
        capacityStore: { clearStationScheme() {} },
        ...Object.fromEntries(['clearOperationPlans', 'clearStationRoutes', 'clearTrainPlan', 'clearGanttSubTableState', 'clearLayout', 'stopPlaybackForReload']
            .map(name => [name, () => calls.push(name)])),
        ...Object.fromEntries(['loadStationRoutes', 'loadTrainOperationPlan', 'loadLayout', 'loadStationRouteTimes', 'loadGanttSubTableSettings', 'loadSimulationTraction']
            .map(name => [name, async () => calls.push(name)])),
    }
    return { state: loaders('./OperationSimulation.vue', ['loadStationSchemes', 'loadOperationPlans', 'refreshSimulationData', 'loadSimulationData'], bindings), calls, data }
}

test('simulation reentry/manual refresh reloads both catalogs before current plan and geometry', async () => {
    const { state, calls } = simulationFixture()
    await state.refreshSimulationData()
    assert.deepEqual(calls, ['/StationLayout/GetStationSchemes', '/OperationPlan/GetOperationPlans', 'stopPlaybackForReload',
        'loadStationRoutes', 'loadTrainOperationPlan', 'loadLayout', 'loadStationRouteTimes', 'loadGanttSubTableSettings', 'loadSimulationTraction'])
    assert.equal(state.stationSchemeOptions.value[0].name, 'new station')
    assert.equal(state.operationPlanOptions.value[0].name, 'new plan')
    assert.equal(state.currentOperationPlanId.value, 'P')
    assert.equal(state.refreshingSimulation.value, false)
})

test('simulation replaces a deleted plan selection and loads its replacement', async () => {
    const { state, calls, data } = simulationFixture()
    data['/OperationPlan/GetOperationPlans'] = [{ operationPlanID: 'P2' }]
    await state.refreshSimulationData()
    assert.equal(state.currentOperationPlanId.value, 'P2')
    assert.equal(calls.includes('clearTrainPlan'), true)
    assert.equal(calls.includes('loadTrainOperationPlan'), true)
})

test('simulation does not reset a user-selected plan while a catalog request is pending', async () => {
    const { state, calls, data } = simulationFixture(), read = deferred(), started = deferred()
    state.axios.get = async url => {
        if (url.includes('OperationPlan')) { started.resolve(); return read.promise }
        return { data: data[url] }
    }
    const pending = state.refreshSimulationData()
    await started.promise
    state.currentOperationPlanId.value = 'P2'
    state.schemeDataLoadVersion++
    read.resolve({ data: data['/OperationPlan/GetOperationPlans'] })
    await pending
    assert.equal(state.currentOperationPlanId.value, 'P2')
    assert.deepEqual(calls, [])
})

test('simulation retains option lists when a refresh fails', async () => {
    const { state, calls } = simulationFixture()
    state.axios.get = async () => { throw new Error('offline') }
    await state.refreshSimulationData()
    assert.equal(state.stationSchemeOptions.value[0].name, 'old station')
    assert.equal(state.operationPlanOptions.value[0].name, 'old plan')
    assert.equal(calls.includes('clearTrainPlan'), false)
})

test('simulation leaves a missing shared station selected and stops dependent refreshes', async () => {
    for (const schemes of [[], [{ id: 'S2' }]]) {
        const { state, calls, data } = simulationFixture()
        data['/StationLayout/GetStationSchemes'] = schemes
        state.capacityStore.clearStationScheme = () => assert.fail('A refresh must not clear another tab selection')
        await state.refreshSimulationData()
        assert.equal(state.currentStationSchemeId.value, 'S')
        assert.deepEqual(calls, ['/StationLayout/GetStationSchemes'])
        assert.equal(state.operationPlanOptions.value[0].name, 'old plan')
    }
})

test('simulation still initializes an empty shared station selection', async () => {
    const { state } = simulationFixture()
    state.currentStationSchemeId.value = ''
    await state.refreshSimulationData()
    assert.equal(state.currentStationSchemeId.value, 'S')
})

test('simulation initial catalog readiness leaves loading to its scheme watcher', async () => {
    const { state, calls } = simulationFixture()
    state.stationSchemesInstanceId.value = ''
    await state.refreshSimulationData()
    assert.deepEqual(calls, ['/StationLayout/GetStationSchemes'])
    assert.equal(state.stationSchemesInstanceId.value, 'I')
})

test('simulation keeps a valid active Gantt subtable across reentry', () => {
    const state = loaders('./OperationSimulation.vue', ['applyGanttSubTableSettings'], {
        ganttSubTables: ref([]), ganttSubTableSequence: ref(0), ganttDefaultSubTableCount: 3,
        activeGanttSubTableId: ref('second'), ganttAvailableCells: ref([]),
        runWithoutGanttSubTableSave: action => action(), normalizeStoredGanttSubTableCellIds: value => value,
        syncGanttSubTables() {}, getGanttSubTableFallbackName: value => String(value),
    })
    state.applyGanttSubTableSettings([{ id: 'first', cellIds: [] }, { id: 'second', cellIds: [] }])
    assert.equal(state.activeGanttSubTableId.value, 'second')
    state.applyGanttSubTableSettings([{ id: 'first', cellIds: [] }])
    assert.equal(state.activeGanttSubTableId.value, 'first')
})

test('simulation retains edited Gantt settings when a late response arrives', async () => {
    const read = deferred(), applied = []
    const state = loaders('./OperationSimulation.vue', ['loadGanttSubTableSettings'], {
        props: { selectedInstanceId: 'I' }, currentStationSchemeId: ref('S'), currentOperationPlanId: ref('P'),
        ganttSubTableDialogVisible: ref(false), ganttSubTableSaveTimer: null, savingGanttSubTableSettings: ref(false),
        ganttSubTableSaveRevision: 0, ganttSubTableSavedRevision: 0, ganttSubTableLoadVersion: 0,
        loadingGanttSubTableSettings: ref(false), axios: { get: () => read.promise },
        normalizeGanttSubTableSetting: value => value, applyGanttSubTableSettings: value => applied.push(value),
        scheduleSaveGanttSubTableSettings: () => applied.push('save draft'),
    })
    const pending = state.loadGanttSubTableSettings()
    state.ganttSubTableSaveRevision++
    read.resolve({ data: [{ id: 'server' }] })
    await pending
    assert.deepEqual(applied, ['save draft'])
    state.axios.get = () => assert.fail('Dirty or open-dialog settings must not reload')
    await state.loadGanttSubTableSettings()
    state.ganttSubTableSaveRevision = 0
    state.ganttSubTableDialogVisible.value = true
    await state.loadGanttSubTableSettings()
})
