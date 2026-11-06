import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse, compileScript } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'
import * as routeTypes from './routeTypes.ts'
import * as routeTrainTypes from './routeTrainTypes.ts'
import * as routeColors from './routeColors.ts'
import * as chartRowKinds from './components/chartRowKinds.ts'

const plain = value => JSON.parse(JSON.stringify(value))
const flush = () => new Promise(setImmediate)
const compiled = new Map()
function compile(name) {
    if (!compiled.has(name)) {
        const { descriptor } = parse(readFileSync(new URL(`./${name}.vue`, import.meta.url), 'utf8'))
        const source = compileScript(descriptor, { id: `refresh-${name}` }).content
        compiled.set(name, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)
    }
    return compiled.get(name)
}

function fixture(t, name, options = {}) {
    const scheme = vue.ref(options.stationSchemeId ?? 'S'), parameterSet = vue.ref('P'), requests = [], unmount = [], errors = []
    let hold = false
    const db = {
        schemes: [{ id: 'S', name: 'Original station' }],
        layout: { metadata: { stationSchemeID: 'S' }, nodes: [{ id: 'N', name: 'Original node', x: 0, y: 0 }],
            tracks: [{ id: 'L', name: 'Track', arrowType: 'PF', fromNodeID: 'N', toNodeID: 'N2', x1: 0, y1: 0, x2: 100, y2: 0 }],
            cells: [{ id: 'C', name: 'Original circuit', linkIDList: 'L' }], signals: [], switches: [] },
        routes: [{ instanceID: 'I', stationSchemeID: 'S', id: 'R', type: 'Arrival', description: 'Original route',
            trainTypes: ['PassengerTrain', 'FreightTrain'], nodeList: 'N,N2', linkList: 'L', cellList: 'C', startNodeID: 'N', endNodeID: 'N2' }],
        ends: [{ instanceID: 'I', stationSchemeID: 'S', id: 'E', bindingNodeID: 'N', type: 'StationEntrance', segmentTag: 'Original end', sidingTag: '' }],
        times: { operationTimeS: 10, times: [{ instanceID: 'I', stationSchemeID: 'S', routeID: 'R', trainTypeID: '', cellID: 'C', startOccupationShift: -10, endOccupationShift: 10 }] },
    }
    const read = url => {
        if (url.endsWith('/GetStationSchemes')) return db.schemes
        if (url.endsWith('/GetJson')) return db.layout
        if (url.endsWith('/GetStationRoutes')) return db.routes
        if (url.endsWith('/GetStationRouteEnds')) return db.ends
        if (url.endsWith('/GetStationRouteTimes')) return db.times
        if (url.endsWith('/SaveStationRouteTimes')) return db.times
        if (url.endsWith('/SearchRoutes')) return { routes: [{ nodeIDs: ['N', 'N2'], linkIDs: ['L'], cellIDs: ['C'] }] }
        throw new Error(`Unexpected API ${url}`)
    }
    const request = (url, config) => {
        const data = plain(read(url))
        let resolve, reject
        const promise = new Promise((yes, no) => { resolve = () => yes({ data }); reject = no })
        requests.push({ url, config, resolve, reject })
        if (!hold) resolve()
        return promise
    }
    const store = vue.reactive({ routeOccupancyUpdate: null,
        clearStationScheme() { scheme.value = '' },
    })
    const exports = {}
    runInNewContext(compile(name), {
        exports, console: { error() {} }, window: { addEventListener() {}, removeEventListener() {} },
        require(id) {
            if (id === 'vue') return { ...vue, onMounted() {}, onBeforeUnmount(fn) { unmount.push(fn) } }
            if (id === 'vue-i18n') return { useI18n: () => ({ t: key => key }) }
            if (id === 'element-plus') return { ElMessage: { error: message => errors.push(message), warning() {}, info() {}, success() {} }, ElMessageBox: {} }
            if (id === '@/utils/axios') return { default: { get: request, post: (url, _data, config) => request(url, config), put: (url, data, config) => {
                db.times = { operationTimeS: data.operationTimeS, times: data.times.map(row => ({ ...row, routeID: data.routeID })) }
                return request(url, config)
            } } }
            if (id === '@/stores/capacity') return { useCapacityStore: () => store }
            if (id === './useStationSchemeSelection') return { useStationSchemeSelection: () => scheme }
            if (id === './useCalculationParameterSetSelection') return { useCalculationParameterSetSelection: () => parameterSet }
            if (id === './routeTypes') return routeTypes
            if (id === './routeTrainTypes') return routeTrainTypes
            if (id === './routeColors') return routeColors
            if (id === './components/chartRowKinds') return chartRowKinds
            if (id === '@element-plus/icons-vue') return {}
            if (id.endsWith('.vue')) return { default: {} }
            throw new Error(`Unexpected import ${id}`)
        },
    })
    const scope = vue.effectScope()
    const props = vue.reactive({ selectedInstanceId: 'I', active: true })
    const state = scope.run(() => exports.default.setup(props, { expose() {} }))
    t.after(() => { unmount.forEach(fn => fn()); scope.stop() })
    return { state, props, scheme, parameterSet, store, db, requests, errors,
        hold(value) { hold = value },
        async reenter() { props.active = false; props.active = true; await flush() },
    }
}

for (const page of ['RouteDesign', 'CalculationParameters']) {
    test(`${page}: background deletion keeps the shared station selection even when this editor is clean`, async t => {
        const f = fixture(t, page)
        await flush()
        f.db.schemes = [{ id: 'Other', name: 'Another station' }]
        await f.reenter()
        assert.equal(f.scheme.value, 'S', 'hidden tabs may still own drafts in the missing station')
        if (page === 'RouteDesign') {
            assert.equal(f.state.stationSchemeOptions.value.find(item => item.id === 'S').unavailable, true)
        } else assert.equal(f.state.stationSchemeOptions.value.some(item => item.id === 'S'), false)
        f.db.schemes = []
        await f.reenter()
        assert.equal(f.scheme.value, 'S', 'an empty list must not clear the shared selection either')
    })

    test(`${page}: an initially empty station selection still chooses the first available scheme`, async t => {
        const f = fixture(t, page, { stationSchemeId: '' })
        await flush()
        assert.equal(f.scheme.value, 'S')
        assert.equal(f.state.stationRoutes.value[0].id, 'R')
    })

    test(`${page}: returning to the same station reloads reference data and clean editors`, async t => {
        const f = fixture(t, page)
        await flush()
        f.db.schemes[0].name = 'Renamed station'
        f.db.layout.nodes[0].name = 'Renamed node'
        f.db.layout.cells[0].name = 'Renamed circuit'
        f.db.routes[0].description = 'Server route'
        f.db.ends[0].segmentTag = 'Server end'
        f.db.times.operationTimeS = 55
        f.db.times.times[0].endOccupationShift = 77
        await f.reenter()
        assert.equal(f.state.stationSchemeOptions.value[0].name, 'Renamed station')
        assert.equal(f.state.routeObjectOptions.value.nodeList[0].name, 'Renamed node')
        assert.equal(f.state.stationRoutes.value[0].description, 'Server route')
        if (page === 'RouteDesign') {
            assert.equal(f.state.routeForm.value.description, 'Server route')
            assert.equal(f.state.routeEndForm.value.segmentTag, 'Server end')
        } else {
            assert.equal(f.state.stationRouteEndOptions.value[0].segmentTag, 'Server end')
            assert.equal(f.state.routeOperationTimeS.value, 55)
            assert.equal(f.state.routeTimes.value[0].endOccupationShift, 77)
        }
    })

    test(`${page}: responses from a previous tab visit cannot replace newer data`, async t => {
        const f = fixture(t, page)
        await flush()
        f.hold(true)
        await f.reenter()
        const obsolete = f.requests.at(-1)
        f.db.schemes[0].name = 'Newest station'
        f.hold(false)
        await f.reenter()
        obsolete.resolve()
        await flush()
        assert.equal(f.state.stationSchemeOptions.value[0].name, 'Newest station')
        assert.equal(f.state.loadingStationSchemes.value, false)
        assert.deepEqual(f.errors, [])
    })

    test(`${page}: late layout and list failures after leaving the tab are ignored`, async t => {
        const f = fixture(t, page)
        await flush()
        f.hold(true)
        await f.reenter()
        f.requests.at(-1).resolve()
        await flush()
        const obsolete = f.requests.slice(-3)
        f.db.layout.nodes[0].name = 'Latest node'
        f.db.routes[0].description = 'Latest route'
        f.hold(false)
        await f.reenter()
        obsolete.forEach(request => request.reject(new Error('obsolete request')))
        await flush()
        assert.equal(f.state.routeObjectOptions.value.nodeList[0].name, 'Latest node')
        assert.equal(f.state.stationRoutes.value[0].description, 'Latest route')
        assert.equal(f.state.loadingData.value, false)
        assert.equal(f.state.loadingRoutes.value, false)
        assert.deepEqual(f.errors, [])
    })
}

test('route refresh keeps unsaved route, endpoint, train types and auto-generation drafts', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.state.routeForm.value.description = 'Route draft'
    f.state.routeForm.value.trainTypes = ['PassengerTrain']
    f.state.routeEndForm.value.segmentTag = 'Endpoint draft'
    f.state.autoRouteStartNodeIds.value = ['N']
    f.db.layout.tracks[0].arrowType = 'F'
    f.db.routes[0].description = 'Server route'
    f.db.ends[0].segmentTag = 'Server end'
    await f.reenter()
    assert.equal(f.state.stationRoutes.value[0].description, 'Server route')
    assert.equal(f.state.routeForm.value.description, 'Route draft')
    assert.deepEqual(plain(f.state.routeForm.value.trainTypes), ['PassengerTrain'])
    assert.equal(f.state.routeEndForm.value.segmentTag, 'Endpoint draft')
    assert.deepEqual(plain(f.state.autoRouteStartNodeIds.value), ['N'])
    await f.reenter()
    assert.equal(f.state.routeForm.value.description, 'Route draft', 'repeated returns keep the original saved baseline')
})

test('route and endpoint edits made during a pending refresh survive its response', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.hold(true)
    await f.reenter()
    f.requests.at(-1).resolve()
    await flush()
    const pending = f.requests.slice(-3)
    f.state.routeForm.value.description = 'Typed while loading'
    f.state.routeEndForm.value.segmentTag = 'Edited while loading'
    pending.forEach(request => request.resolve())
    await flush()
    assert.equal(f.state.routeForm.value.description, 'Typed while loading')
    assert.equal(f.state.routeEndForm.value.segmentTag, 'Edited while loading')
})

test('calculation refresh preserves occupancy, operation time, uniform and batch drafts', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.state.routeTimes.value[0].endOccupationShift = 123
    f.state.routeOperationTimeS.value = 456
    f.state.uniformStartOccupationShift.value = -789
    f.state.openBatchSetDialog()
    f.state.batchRouteTimeSettings.value[0].endOccupationShift = 999
    const batch = plain(f.state.batchRouteTimeSettings.value)
    f.db.routes[0].description = 'Updated route reference'
    await f.reenter()
    assert.equal(f.state.stationRoutes.value[0].description, 'Updated route reference')
    assert.equal(f.state.routeTimes.value[0].endOccupationShift, 123)
    assert.equal(f.state.routeOperationTimeS.value, 456)
    assert.equal(f.state.uniformStartOccupationShift.value, -789)
    assert.deepEqual(plain(f.state.batchRouteTimeSettings.value), batch)
    f.store.routeOccupancyUpdate = { instanceID: 'I', stationSchemeID: 'S', calculationParameterSetID: 'P', routeIDs: ['R'], revision: 1 }
    await flush()
    assert.equal(f.state.routeTimes.value[0].endOccupationShift, 123, 'traction notifications also retain unsaved edits')
})

test('calculation edits made while parameter rows are loading survive the late response', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.hold(true)
    await f.reenter()
    f.requests.at(-1).resolve()
    await flush()
    f.requests.slice(-3).forEach(request => request.resolve())
    await flush()
    const times = f.requests.at(-1)
    assert(times.url.endsWith('/GetStationRouteTimes'))
    f.state.routeOperationTimeS.value = 88
    f.state.routeTimes.value[0].startOccupationShift = -42
    times.resolve()
    await flush()
    assert.equal(f.state.routeOperationTimeS.value, 88)
    assert.equal(f.state.routeTimes.value[0].startOccupationShift, -42)
})

test('new route and endpoint drafts survive reentry without selecting a saved row', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.state.startCreateStationRoute()
    f.state.routeForm.value.description = 'New route draft'
    f.state.routeEndEditMode.value = 'create'
    f.state.routeEndForm.value = { id: '', bindingNodeID: 'N', segmentTag: 'New endpoint' }
    await f.reenter()
    assert.equal(f.state.routeEditMode.value, 'create')
    assert.equal(f.state.selectedRouteId.value, '')
    assert.equal(f.state.routeForm.value.description, 'New route draft')
    assert.equal(f.state.routeEndEditMode.value, 'create')
    assert.equal(f.state.routeEndForm.value.segmentTag, 'New endpoint')
})

test('calculation refresh chooses another saved route when a clean selected route was deleted', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.db.routes[0].id = 'Replacement'
    f.db.times.times[0].routeID = 'Replacement'
    f.db.times.operationTimeS = 66
    await f.reenter()
    assert.equal(f.state.selectedRouteId.value, 'Replacement')
    assert.equal(f.state.routeOperationTimeS.value, 66)
    assert.equal(f.state.routeTimes.value[0].routeID, 'Replacement')
})

test('deleted routes do not discard unsaved parameter values on reentry', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.state.routeOperationTimeS.value = 91
    f.db.routes = []
    await f.reenter()
    assert.equal(f.state.stationRoutes.value.length, 0)
    assert.equal(f.state.selectedRouteId.value, 'R')
    assert.equal(f.state.routeOperationTimeS.value, 91)
})

test('a pending parameter save still acknowledges its saved draft after leaving the tab', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.state.routeOperationTimeS.value = 135
    f.hold(true)
    const saving = f.state.saveRouteTimes()
    const pendingSave = f.requests.at(-1)
    f.props.active = false
    pendingSave.resolve()
    await saving
    assert.equal(f.state.hasParameterDraft.value, false)
    f.hold(false)
    f.props.active = true
    await flush()
    assert.equal(f.state.routeOperationTimeS.value, 135)
})

test('route candidate searches and point-picking survive reentry before form values change', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    await f.state.searchStationRoutesForCreate()
    const candidates = plain(f.state.routeSearchCandidates.value)
    assert.equal(candidates.length, 1)
    await f.reenter()
    assert.equal(f.state.routeSearchDialogVisible.value, true)
    assert.deepEqual(plain(f.state.routeSearchCandidates.value), candidates)
    f.state.closeRouteSearchDialog()
    await f.reenter()
    assert.deepEqual(plain(f.state.routeSearchCandidates.value), candidates, 'closing the candidate dialog does not discard its results')

    f.state.clearRouteSearchCandidates()
    f.state.startStationRouteNodePick('end')
    await f.reenter()
    assert.equal(f.state.routeNodePickStage.value, 'end')
    f.state.startRouteEndNodePick()
    await f.reenter()
    assert.equal(f.state.routeEndPickingNode.value, true)
})
