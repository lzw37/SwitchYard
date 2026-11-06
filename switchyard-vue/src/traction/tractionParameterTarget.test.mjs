import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import { computed, effectScope, nextTick, reactive, ref, watch } from 'vue'
import ts from 'typescript'

function executeTargetLogic(file, functions, bindings, includeSelectionWatch = false) {
    const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
    const ast = ts.createSourceFile(file, descriptor.scriptSetup.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const statements = ast.statements.filter(node =>
        ts.isFunctionDeclaration(node) && functions.includes(node.name?.text)
        || ts.isVariableStatement(node) && node.declarationList.declarations.some(item => item.name.getText(ast) === 'hasSelectedParameterSet')
        || includeSelectionWatch && ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
            && node.expression.expression.getText(ast) === 'watch' && node.expression.arguments[0]?.getText(ast) === 'parameterSets')
    const source = statements.map(node => node.getText(ast)).join('\n') + '\nglobalThis.hasSelectedParameterSet = hasSelectedParameterSet'
    const context = { computed, watch, ...bindings }
    runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2022 }), context)
    return context
}

function targetFixture(t) {
    const calls = [], scope = effectScope()
    t.after(() => scope.stop())
    const updates = [{ routeID: 'R', startTimeS: 0, endTimeS: 2, skippedCellIDs: [], times: [{ cellID: 'C', startOccupationShift: 0, endOccupationShift: 2 }] }]
    const parameterSetId = ref('P'), parameterSets = ref([{ id: 'P', name: 'Original' }])
    const hiddenDraft = ref('unsaved calculation parameter edits')
    scope.run(() => watch(parameterSetId, () => { hiddenDraft.value = '' }))
    const state = scope.run(() => executeTargetLogic('./TractionMain.vue', ['transferRouteResults', 'updateCalculationParameters'], {
        props: { selectedInstanceId: 'I', active: true }, disposed: false,
        parameterSetId, parameterSets, schemeId: ref('S'), selectedSetId: ref('SET'),
        ...Object.fromEntries(['updatingOccupancy', 'batchBusy', 'calculationPending', 'loadingParameterSets', 'workspaceConflict', 'routeBusy']
            .map(name => [name, ref(false)])),
        parameterSetError: ref(''), workspaceReady: ref(true), resultMatchesInputs: ref(true),
        result: ref({}), routeProfile: ref({}), selectedRoute: ref({}), occupancyPreview: ref({ error: '', updates }),
        ui: (_zh, en) => en, ElMessage: { info() {}, error() {}, success() {} },
        capacityStore: { notifyRouteOccupancyUpdated() {} },
        prepareBatch: async () => { calls.push('prepare'); return { scope: { instanceID: 'I', stationSchemeID: 'S', calculationSetID: 'SET' } } },
        prepareTractionParameterTransfers: async () => updates,
        writeTractionParameterTransfers: async (_target, rows, isCurrent, notify) => {
            if (!isCurrent()) throw new Error('target changed')
            calls.push('batch-write'); rows.forEach(notify)
        },
        mergeTractionOccupancyTimes: (_existing, update) => update.times,
        axios: {
            get: async () => { calls.push('read'); return { data: [] } },
            put: async (_url, body) => { calls.push('single-write'); return { data: body } },
        },
    }, true))
    return { state, calls, hiddenDraft }
}

test('refreshing parameter sets preserves a missing shared target and hidden calculation edits', async t => {
    const { state, hiddenDraft } = targetFixture(t)
    state.parameterSets.value = [{ id: 'default', name: 'Default', isDefault: true }]
    await nextTick()
    assert.equal(state.parameterSetId.value, 'P')
    assert.equal(hiddenDraft.value, 'unsaved calculation parameter edits')
    assert.equal(state.hasSelectedParameterSet.value, false)
    state.parameterSets.value = []
    await nextTick()
    assert.equal(state.parameterSetId.value, 'P')
    assert.equal(hiddenDraft.value, 'unsaved calculation parameter edits')
})

test('an initially empty target still selects the default parameter set', async t => {
    const { state } = targetFixture(t)
    state.parameterSetId.value = ''
    state.parameterSets.value = [{ id: 'other' }, { id: 'default', isDefault: true }]
    await nextTick()
    assert.equal(state.parameterSetId.value, 'default')
    assert.equal(state.hasSelectedParameterSet.value, true)
})

test('single and batch backfill reject missing targets until a valid set is selected', async t => {
    const { state, calls } = targetFixture(t)
    state.parameterSets.value = [{ id: 'other' }]
    await nextTick()
    await state.updateCalculationParameters()
    await assert.rejects(state.transferRouteResults([]), /select a calculation parameter set/)
    assert.deepEqual(calls, [])
    state.parameterSetId.value = 'other'
    await nextTick()
    await state.updateCalculationParameters()
    const report = await state.transferRouteResults([])
    assert.deepEqual(calls, ['read', 'single-write', 'prepare', 'batch-write'])
    assert.equal(report.error, '')
})

test('a target removed while source data loads prevents both single and batch writes', async t => {
    for (const method of ['updateCalculationParameters', 'transferRouteResults']) {
        const { state, calls } = targetFixture(t)
        let release
        const pending = new Promise(resolve => { release = resolve })
        if (method === 'updateCalculationParameters') state.axios.get = () => pending
        else state.prepareTractionParameterTransfers = () => pending
        const operation = state[method]([])
        await Promise.resolve()
        state.parameterSets.value = []
        await nextTick()
        release(method === 'updateCalculationParameters' ? { data: [] } : [])
        await operation
        assert.equal(calls.some(call => call.endsWith('-write')), false, method)
    }
})

test('saved-results dialog does not transfer a missing, loading, or failed target', async () => {
    let transfers = 0
    const props = reactive({ parameterSetId: 'P', parameterSets: [{ id: 'other' }], modelValue: true,
        busy: false, parameterSetsLoading: false, parameterSetError: '', batchScopeKey: 'scope',
        transferResults: async () => { transfers++; return { error: '' } } })
    const state = executeTargetLogic('./TractionRouteResultsDialog.vue', ['transferSelectedResults'], {
        props, selectedResults: ref([{ id: 'result' }]), running: ref(false), transferring: ref(false),
        transferTargetName: ref(''), transferReport: ref(null), transferError: ref(''), tab: ref('results'),
        reset() {}, batchFailureMessage: error => error.message,
    })
    await state.transferSelectedResults(); assert.equal(transfers, 0)
    props.parameterSetId = 'other'; props.parameterSetsLoading = true
    await state.transferSelectedResults(); assert.equal(transfers, 0)
    props.parameterSetsLoading = false; props.parameterSetError = 'offline'
    await state.transferSelectedResults(); assert.equal(transfers, 0)
    props.parameterSetError = ''
    await state.transferSelectedResults(); assert.equal(transfers, 1)
})
