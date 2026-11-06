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
    runInNewContext(source, { exports, console: { error() {} }, AbortController, localStorage: { setItem() {} }, require(name) {
        if (name === 'vue') return { ...vue, onMounted() {}, onBeforeUnmount(fn) { unmount.push(fn) } }
        if (name === 'vue-i18n') return { useI18n: () => ({ t: key => key, locale: vue.ref('zh') }) }
        if (name === 'vue-router') return { useRouter: () => ({}) }
        if (name === '@/stores/auth') return { useAuthStore: () => ({ hydrateFromStorage() {}, username: '', role: '' }) }
        if (name === '@/utils/axios') return { default: api }
        if (name === 'element-plus') return { ElMessage: { error() {} } }
        if (name === '@element-plus/icons-vue') return {}
        if (name in extras) return extras[name]
        if (name.endsWith('.vue') || name.endsWith('/actionIcons') || name === './planNavigation') return {}
        throw new Error(`Unexpected import ${name}`)
    } })
    const scope = vue.effectScope()
    const reactiveProps = vue.reactive(props)
    const state = scope.run(() => exports.default.setup(reactiveProps, { expose() {}, emit: (...args) => events.push(args) }))
    t.after(() => { unmount.forEach(fn => fn()); scope.stop() })
    return { state, props: reactiveProps, events }
}

test('switching tabs refreshes instance names without discarding a draft when its instance disappears', async t => {
    let rows = [{ id: 'i', name: 'Before', isActive: 1 }]
    const f = fixture(t, './CapacityMain.vue', {}, { get: async () => ({ data: rows }) })
    await f.state.loadInstances()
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
    const failed = f.state.loadInstances({ preserveSelection: true })
    requests[2].reject(new Error('offline'))
    await failed
    assert.equal(f.state.selectedInstance.value, 'new')
    assert.equal(f.state.instances.value[0].name, 'Latest')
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
