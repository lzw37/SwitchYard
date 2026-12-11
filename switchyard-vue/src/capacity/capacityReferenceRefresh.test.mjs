import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'
import * as routeTypes from './routeTypes.ts'
import * as routeTrainTypes from './routeTrainTypes.ts'
import * as routeColors from './routeColors.ts'
import * as chartRowKinds from './components/chartRowKinds.ts'
import * as operationOccupancy from './components/operationOccupancy.ts'
import * as ganttMetrics from '../../../SwitchYard.OperationPlan/frontend/src/components/trackOccupancyGantt.ts'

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
    const scheme = vue.ref(options.stationSchemeId ?? 'S'), parameterSet = vue.ref('P'), requests = [], mount = [], unmount = [], errors = [], warnings = []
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
        batchResult: { routeCount: 0, rowCount: 0 },
        searchRoutes: [{ nodeIDs: ['N', 'N2'], linkIDs: ['L'], cellIDs: ['C'] }],
    }
    const read = (url, config) => {
        if (url.endsWith('/GetStationSchemes')) return db.schemes
        if (url.endsWith('/GetJson')) return db.layout
        if (url.endsWith('/GetStationRoutes')) return db.routes
        if (url.endsWith('/ValidateStationRoutes')) return { routes: db.routes, ...db.validation }
        if (url.endsWith('/GetStationRouteEnds')) return db.ends
        if (url.endsWith('/GetStationRouteTimes')) return db.times
        if (url.endsWith('/SaveStationRouteTimes')) return {
            operationTimeS: config.data.operationTimeS,
            times: config.params.operationTimeOnly ? db.times.times : config.data.times.map(row => ({ ...row, routeID: config.data.routeID })),
        }
        if (url.endsWith('/BatchSetStationRouteTimes')) return db.batchResult
        if (url.endsWith('/SearchRoutes')) return { routes: db.searchRoutes }
        if (url.endsWith('/GenerateStationRouteDescription')) return { description: db.description }
        if (url.endsWith('/CreateStationRoute')) {
            const route = { ...config.data, ...db.correctedFields, id: 'new-id' }
            db.routes.push(route)
            return route
        }
        if (url.endsWith('/EditStationRoute')) {
            const route = db.routes.find(item => item.id === config.data.originalID)
            return Object.assign(route, config.data, db.correctedFields)
        }
        throw new Error(`Unexpected API ${url}`)
    }
    const request = (url, config) => {
        const review = /\/(Create|Edit)StationRoute$/.test(url) && db.saveReview
        const data = plain(review || read(url, config))
        let resolve, reject
        const promise = new Promise((yes, no) => {
            resolve = () => {
                if (url.endsWith('/SaveStationRouteTimes')) db.times = plain(data)
                yes({ data, status: review ? 422 : 200 })
            }
            reject = no
        })
        requests.push({ url, config, resolve, reject })
        if (!hold) resolve()
        return promise
    }
    const store = vue.reactive({ routeOccupancyUpdate: null,
        clearStationScheme() { scheme.value = '' },
    })
    const exports = {}
    runInNewContext(compile(name), {
        exports, console: { error() {} }, window: options.window ?? { addEventListener() {}, removeEventListener() {} },
        document: options.document, ResizeObserver: options.ResizeObserver,
        require(id) {
            if (id === 'vue') return { ...vue, onMounted(fn) { mount.push(fn) }, onBeforeUnmount(fn) { unmount.push(fn) } }
            if (id === 'vue-i18n') return { useI18n: () => ({ t: key => key }) }
            if (id === 'element-plus') return { ElMessage: { error: message => errors.push(message), warning: message => warnings.push(message), info() {}, success() {} }, ElMessageBox: {} }
            if (id === '@/utils/axios') return { default: { get: request, post: (url, data, config) => request(url, { ...config, data }), put: (url, data, config) => {
                if (url.endsWith('/BatchSetStationRouteTimes')) {
                    const setting = data.settings.find(setting => setting.type === db.routes[0].type && setting.routeIDs.includes(db.routes[0].id))
                    if (setting) {
                        if ('operationTimeS' in setting) db.times.operationTimeS = setting.operationTimeS
                        db.times.times = db.times.times.map(row => ({ ...row, startOccupationShift: setting.startOccupationShift, endOccupationShift: setting.endOccupationShift }))
                    }
                    db.batchResult = { routeCount: data.settings.reduce((sum, setting) => sum + setting.routeIDs.length, 0), rowCount: db.times.times.length }
                }
                return request(url, { ...config, data: plain(data) })
            } } }
            if (id === '@/stores/capacity') return { useCapacityStore: () => store }
            if (id === './useStationSchemeSelection') return { useStationSchemeSelection: () => scheme }
            if (id === './useCalculationParameterSetSelection') return { useCalculationParameterSetSelection: () => parameterSet }
            if (id === './routeTypes') return routeTypes
            if (id === './routeTrainTypes') return routeTrainTypes
            if (id === './routeColors') return routeColors
            if (id === './components/chartRowKinds') return chartRowKinds
            if (id === './operationOccupancy') return operationOccupancy
            if (id === './trackOccupancyGantt') return ganttMetrics
            if (id === '@/components/ui/useDraggablePopover') return { useDraggablePopover: () => ({
                style: vue.computed(() => ({})), dragging: vue.ref(false),
                startDrag() {}, moveDrag() {}, stopDrag() {}, resetPosition() {},
            }) }
            if (id === '@element-plus/icons-vue') return {}
            if (id.endsWith('.vue')) return { default: {} }
            throw new Error(`Unexpected import ${id}`)
        },
    })
    const scope = vue.effectScope()
    const props = vue.reactive({ selectedInstanceId: 'I', active: true, ...options.props })
    const state = scope.run(() => exports.default.setup(props, { expose() {}, emit: options.emit }))
    t.after(() => { unmount.forEach(fn => fn()); scope.stop() })
    return { state, props, scheme, parameterSet, store, db, requests, errors, warnings,
        mount() { mount.forEach(fn => fn()) },
        hold(value) { hold = value },
        async reenter() { props.active = false; props.active = true; await flush() },
    }
}

function renderComponentControl(name, f, matches, locals = {}) {
    const { descriptor } = parse(readFileSync(new URL(`./${name}.vue`, import.meta.url), 'utf8'))
    const find = node => matches(node) ? node : (node.children || []).map(find).find(Boolean)
    const control = find(descriptor.template.ast)
    assert.ok(control, `The requested ${name} control must exist`)
    const template = compileTemplate({ source: control.loc.source, filename: `${name}.vue`, id: `${name}-control` })
    assert.deepEqual(template.errors, [])
    const exports = {}
    runInNewContext(ts.transpileModule(template.code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
        { exports, require: () => ({ ...vue, resolveComponent: name => ({ name }) }) })
    return () => exports.render(vue.proxyRefs({ ...f.state, ...locals }), [])
}

function renderCalculationControl(f, matches, locals = {}) {
    return renderComponentControl('CalculationParameters', f, matches, locals)
}

test('dragging previews locally, commits once on release and cancels without saving', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    const chart = renderCalculationControl(f, node => node.tag === 'OccupationTimeGantt')
    const listeners = new Map()
    const gantt = fixture(t, 'components/OccupationTimeGantt', {
        props: { cells: f.state.ganttCells.value, times: f.state.routeTimes.value, operationTimeS: 10, scaleX: 1 },
        document: { body: { style: {} } },
        window: { addEventListener: (event, fn) => listeners.set(event, fn), removeEventListener: event => listeners.delete(event) },
        emit(event, value) { if (event === 'change') chart().props.onChange(value) },
    })
    const writes = () => f.requests.filter(r => r.url.endsWith('/SaveStationRouteTimes'))
    const begin = () => gantt.state.handleGanttDragStart({ mode: 'start', rowKey: 'C-0', event: { clientX: 100, preventDefault() {} } })
    begin()
    const pixel = gantt.state.basePixelsPerUnit.value
    listeners.get('pointermove')({ clientX: 100 + 2 * pixel })
    assert.equal(gantt.state.rows.value[0].start, -8)
    listeners.get('pointercancel')()
    assert.equal(gantt.state.rows.value[0].start, -10)
    begin()
    listeners.get('pointerup')({ clientX: 100 })
    begin()
    listeners.get('pointermove')({ clientX: 100 + 3 * pixel })
    listeners.get('pointermove')({ clientX: 100 + 4 * pixel })
    assert.equal(writes().length, 0)
    listeners.get('pointerup')({ clientX: 100 + 4 * pixel })
    await flush()
    assert.equal(writes().length, 1)
    assert.equal(writes()[0].config.data.times[0].startOccupationShift, -6)
    await f.state.loadRouteTimes()
    assert.equal(f.state.routeTimes.value[0].startOccupationShift, -6)
})

test('offset and duration edits autosave in order and Apply persists all uniform offsets', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.db.routes[0].cellList = 'C,C2'
    await f.state.loadStationRoutes()
    await flush()
    const row = f.state.routeTimes.value[0]
    const shift = renderCalculationControl(f, node => node.tag === 'el-input-number' && node.loc.source.includes('changeRouteTimeShift(row,'), { row })
    const duration = renderCalculationControl(f, node => node.tag === 'el-input-number' && node.loc.source.includes('changeOperationTime'))
    const apply = renderCalculationControl(f, node => node.tag === 'ActionButton' && node.loc.source.includes('@click="applyUniformRouteTimeShifts"'))
    const writes = () => f.requests.filter(r => r.url.endsWith('/SaveStationRouteTimes'))
    f.hold(true)
    const first = shift().props.onChange(-12)
    const second = duration().props.onChange(21.125)
    f.state.uniformStartOccupationShift.value = -15
    f.state.uniformEndOccupationShift.value = 3
    assert.equal(writes().length, 1)
    writes()[0].resolve()
    await first
    assert.equal(writes()[1].config.data.times[0].startOccupationShift, -12)
    assert.equal(writes()[1].config.data.operationTimeS, 21.125)
    writes()[1].resolve()
    await second
    assert.equal(f.state.hasParameterDraft.value, true, 'Awaiting Apply on the uniform controls')
    assert.equal(f.state.uniformEndOccupationShift.value, 3)
    f.hold(false)
    await apply().props.onClick()
    assert.equal(writes().length, 3)
    const { calculationParameterSetID, routeID, times } = writes().at(-1).config.data
    assert.equal(calculationParameterSetID, 'P')
    assert.equal(routeID, 'R')
    assert.deepEqual(plain(times), ['C', 'C2'].map(cellID => ({ cellID, startOccupationShift: -15, endOccupationShift: 3 })))
    await f.state.loadRouteTimes()
    assert.equal(f.state.routeOperationTimeS.value, 21.125)
    assert.equal(f.state.uniformStartOccupationShift.value, -15)
    assert.equal(f.state.uniformEndOccupationShift.value, 3)
    assert.equal(f.state.hasParameterDraft.value, false)
})

test('a duration can be saved before occupancy rows exist and a rejected edit remains retryable', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.db.times = { operationTimeS: null, times: [] }
    await f.state.loadRouteTimes()
    f.hold(true)
    const failed = f.state.changeOperationTime(0)
    assert.equal(f.requests.at(-1).config.params.operationTimeOnly, true)
    f.requests.at(-1).reject(new Error('offline'))
    await failed
    assert.equal(f.state.routeOperationTimeS.value, 0)
    assert.equal(f.db.times.operationTimeS, null)
    assert.equal(f.state.hasParameterDraft.value, true)
    assert.equal(f.errors.length, 1)
    f.hold(false)
    await f.state.saveRouteTimes()
    assert.equal(f.db.times.operationTimeS, 0)
    await f.state.changeOperationTime(null)
    await f.state.loadRouteTimes()
    assert.deepEqual(plain(f.state.routeTimes.value), [])
    assert.equal(f.state.routeOperationTimeS.value, null)
})

test('batch operation-time column edits selected routes and refreshes the saved duration', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.db.routes.push({ ...f.db.routes[0], id: 'R2' }, { ...f.db.routes[0], id: 'D', type: 'Departure' })
    await f.state.loadStationRoutes()
    f.state.openBatchSetDialog()
    const row = f.state.batchRouteTimeSettings.value.find(row => row.type === 'Arrival')
    assert.equal(row.operationTimeS, null, 'New batch settings keep existing durations by default')
    row.selected = true
    row.selectedRouteIds = ['R']
    row.startOccupationShift = -18
    row.endOccupationShift = 5
    f.state.batchRouteTimeSettings.value.find(row => row.type === 'Departure').selectedRouteIds = []

    const render = renderCalculationControl(f, node => node.tag === 'el-input-number' && node.loc.source.includes('row.operationTimeS'), { row })
    assert.equal(render().props['model-value'], undefined)
    assert.equal(render().props.min, 0)
    assert.equal(render().props.precision, 3)
    assert.equal(render().props.placeholder, 'calculationParameters.batchSet.keepOperationTime')
    render().props['onUpdate:modelValue'](42.125)
    assert.equal(row.operationTimeS, 42.125)
    f.state.batchSettingRouteTimes.value = true
    assert.equal(render().props.disabled, true)
    f.state.batchSettingRouteTimes.value = false
    f.state.batchSetDialogVisible.value = false
    f.state.openBatchSetDialog()
    assert.equal(f.state.batchRouteTimeSettings.value.find(row => row.type === 'Arrival').operationTimeS, 42.125)
    await f.state.applyBatchSetRouteTimes()
    const saved = f.requests.find(request => request.url.endsWith('/BatchSetStationRouteTimes')).config.data
    assert.deepEqual(saved, { instanceID: 'I', stationSchemeID: 'S', calculationParameterSetID: 'P', trainTypeID: '',
        settings: [{ type: 'Arrival', routeIDs: ['R'], operationTimeS: 42.125, startOccupationShift: -18, endOccupationShift: 5 }] })
    assert.equal(f.state.routeOperationTimeS.value, 42.125)
    assert.equal(f.state.routeTimes.value[0].startOccupationShift, -18)
    assert.equal(f.state.batchSetDialogVisible.value, false)
    assert.deepEqual(f.errors, [])
})

test('batch operation time accepts zero and leaves existing values unchanged when blank', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.state.openBatchSetDialog()
    f.state.batchRouteTimeSettings.value[0].selected = true
    await f.state.applyBatchSetRouteTimes()
    const calls = () => f.requests.filter(request => request.url.endsWith('/BatchSetStationRouteTimes'))
    assert.equal(Object.hasOwn(calls().at(-1).config.data.settings[0], 'operationTimeS'), false)
    assert.equal(f.state.routeOperationTimeS.value, 10)
    f.state.openBatchSetDialog()
    f.state.batchRouteTimeSettings.value[0].operationTimeS = 0
    await f.state.applyBatchSetRouteTimes()
    assert.equal(calls().at(-1).config.data.settings[0].operationTimeS, 0)
    assert.equal(f.state.routeOperationTimeS.value, 0)
    assert.deepEqual(f.errors, [])
})

test('invalid batch operation times are rejected before any route is submitted', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.state.openBatchSetDialog()
    f.state.batchRouteTimeSettings.value[0].selected = true
    const count = f.requests.length
    for (const invalid of [-1, NaN, Infinity]) {
        f.state.batchRouteTimeSettings.value[0].operationTimeS = invalid
        await f.state.applyBatchSetRouteTimes()
        assert.equal(f.requests.length, count)
        assert.equal(f.state.batchSetDialogVisible.value, true)
        assert.equal(f.warnings.at(-1), 'calculationParameters.batchSet.invalidOperationTime')
    }
    assert.equal(f.state.routeOperationTimeS.value, 10)
})

test('batch settings always show all six standard types and disable empty categories without submitting them', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.state.openBatchSetDialog()
    assert.deepEqual(plain(f.state.batchRouteTimeSettings.value.map(row => [row.type, row.routeCount])),
        routeTypes.stationRouteTypes.map(type => [type, type === 'Arrival' ? 1 : 0]))
    const locals = { row: vue.ref(f.state.batchRouteTimeSettings.value.find(row => row.type === 'Departure')) }
    const controls = [
        renderCalculationControl(f, node => node.tag === 'ActionButton' && node.loc.source.includes('openBatchRouteList(row.type)'), locals),
        renderCalculationControl(f, node => node.tag === 'el-input-number' && node.loc.source.includes('row.operationTimeS'), locals),
        ...['row.startOccupationShift', 'row.endOccupationShift'].map(field => renderCalculationControl(f,
            node => node.tag === 'el-input-number' && node.loc.source.includes('calc-batch-shift-input') && node.loc.source.includes(field), locals)),
    ]
    for (const render of controls) assert.equal(render().props.disabled, true, 'Empty categories cannot select routes or edit times')
    locals.row.value = f.state.batchRouteTimeSettings.value.find(row => row.type === 'Arrival')
    for (const render of controls) assert.equal(render().props.disabled, true, 'Populated categories remain disabled until checked')
    locals.row.value.selected = true
    for (const render of controls) assert.equal(render().props.disabled, false, 'Checked populated categories become editable')
    await f.state.applyBatchSetRouteTimes()
    const saved = f.requests.find(request => request.url.endsWith('/BatchSetStationRouteTimes')).config.data.settings
    assert.deepEqual(saved, [{ type: 'Arrival', routeIDs: ['R'], startOccupationShift: 0, endOccupationShift: 0 }])

    f.db.routes.push({ ...f.db.routes[0], id: 'D', type: 'Departure' })
    await f.state.loadStationRoutes()
    f.state.openBatchSetDialog()
    assert.deepEqual(plain(f.state.batchRouteTimeSettings.value.find(row => row.type === 'Departure').selectedRouteIds), ['D'],
        'A newly populated category selects its available route after being an empty category')
    assert.deepEqual(f.errors, [])
})

test('all standard and custom route types have selectable counts and submit their own time settings', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    const types = [...routeTypes.stationRouteTypes, 'Custom movement']
    const base = f.db.routes[0]
    f.db.routes = types.map((type, index) => ({ ...base, id: index === 0 ? 'R' : `T${index}`, type }))
    f.db.routes.push({ ...base, id: 'L2', type: 'Locomotive' })
    await f.state.loadStationRoutes()
    f.state.openBatchSetDialog()
    const rows = f.state.batchRouteTimeSettings.value
    assert.deepEqual(plain(rows.map(row => row.type)), types)
    assert.deepEqual(plain(rows.map(row => row.routeCount)), [1, 1, 1, 1, 2, 1, 1])
    rows.forEach((row, index) => {
        assert.equal(row.selectedRouteIds.length, row.routeCount)
        row.selected = true
        row.operationTimeS = index + 20.125
        row.startOccupationShift = -index - 1
        row.endOccupationShift = index + 2
    })
    const typeColumn = renderCalculationControl(f,
        node => node.tag === 'el-table-column' && node.loc.source.includes('calculationParameters.batchSet.routeType'))()
    const text = node => Array.isArray(node) ? node.map(text).join('') : typeof node.children === 'string' ? node.children : text(node.children || [])
    for (const row of rows) {
        assert.equal(text(typeColumn.children.default({ row })), row.type === 'Custom movement' ? row.type
            : `routeDesign.stationRoute.types.${row.type.toLowerCase()}`)
    }
    await f.state.applyBatchSetRouteTimes()
    const saved = f.requests.find(request => request.url.endsWith('/BatchSetStationRouteTimes')).config.data
    assert.equal(saved.calculationParameterSetID, 'P')
    assert.equal(saved.settings.length, types.length)
    for (let index = 0; index < types.length; index++) {
        assert.deepEqual(saved.settings[index], { type: types[index], routeIDs: plain(rows[index].selectedRouteIds),
            operationTimeS: index + 20.125, startOccupationShift: -index - 1, endOccupationShift: index + 2 })
    }
    assert.deepEqual(f.errors, [])
})

test('legacy aliases share standard categories while requests keep exact stored types and selected route IDs', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    const base = f.db.routes[0]
    const additions = [
        ['A1', 'arr'], ['A2', 'ARR'], ['A3', '接车进路'], ['A4', 'Ar_ri-val'], ['A5', 'arr'],
        ['D1', 'dep'], ['D2', '发车'], ['P1', 'pass'], ['P2', '通过进路'],
        ['S1', '调车进路'], ['L1', '机车走行'], ['W1', '停留进路'],
    ]
    f.db.routes.push(...additions.map(([id, type]) => ({ ...base, id, type })))
    await f.state.loadStationRoutes()
    f.state.openBatchSetDialog()
    const rows = f.state.batchRouteTimeSettings.value
    assert.deepEqual(plain(rows.map(row => [row.type, row.routeCount])), [
        ['Arrival', 6], ['Departure', 2], ['Through', 2], ['Shunting', 1], ['Locomotive', 1], ['Dwelling', 1],
    ])
    const excluded = new Set(['A2', 'A5', 'D2', 'P2'])
    for (const row of rows) {
        row.selected = true
        row.selectedRouteIds = row.selectedRouteIds.filter(id => !excluded.has(id))
        row.operationTimeS = 35.5
        row.startOccupationShift = -8
        row.endOccupationShift = 4
    }
    await f.state.applyBatchSetRouteTimes()
    const saved = f.requests.find(request => request.url.endsWith('/BatchSetStationRouteTimes')).config.data.settings
    const pairs = saved.flatMap(setting => setting.routeIDs.map(id => [id, setting.type])).sort((a, b) => a[0].localeCompare(b[0]))
    const expected = [['R', 'Arrival'], ...additions].filter(([id]) => !excluded.has(id)).sort((a, b) => a[0].localeCompare(b[0]))
    assert.deepEqual(pairs, expected)
    assert.ok(saved.every(setting => setting.operationTimeS === 35.5 && setting.startOccupationShift === -8 && setting.endOccupationShift === 4))
    assert.deepEqual(f.errors, [])
})

test('batch type checkboxes enable only checked rows and retain their route choices and time parameters', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.db.routes.push({ ...f.db.routes[0], id: 'D1', type: 'Departure' }, { ...f.db.routes[0], id: 'D2', type: 'Departure' })
    await f.state.loadStationRoutes()
    f.state.openBatchSetDialog()
    assert.ok(f.state.batchRouteTimeSettings.value.every(row => row.selected === false), 'Types start unchecked')
    const rows = f.state.batchRouteTimeSettings.value
    const departure = rows.find(row => row.type === 'Departure')
    departure.selectedRouteIds = ['D2']
    departure.operationTimeS = 26.125
    departure.startOccupationShift = -9
    departure.endOccupationShift = 4
    rows.find(row => row.type === 'Arrival').operationTimeS = NaN
    const select = renderCalculationControl(f, node => node.tag === 'el-checkbox' && node.loc.source.includes('row.selected'), { row: departure })
    const controls = [
        renderCalculationControl(f, node => node.tag === 'ActionButton' && node.loc.source.includes('openBatchRouteList(row.type)'), { row: departure }),
        renderCalculationControl(f, node => node.tag === 'el-input-number' && node.loc.source.includes('row.operationTimeS'), { row: departure }),
        ...['row.startOccupationShift', 'row.endOccupationShift'].map(field => renderCalculationControl(f,
            node => node.tag === 'el-input-number' && node.loc.source.includes('calc-batch-shift-input') && node.loc.source.includes(field), { row: departure })),
    ]
    const apply = renderCalculationControl(f, node => node.tag === 'ActionButton' && node.loc.source.includes('@click="applyBatchSetRouteTimes"'))
    assert.equal(select().props.modelValue, false)
    assert.equal(select().props.disabled, false, 'The type checkbox remains usable while its row is unchecked')
    for (const render of controls) assert.equal(render().props.disabled, true, 'Unchecked types disable their route list and all three time inputs')
    assert.equal(apply().props.disabled, true)
    const before = f.requests.length
    await f.state.applyBatchSetRouteTimes()
    assert.equal(f.requests.length, before, 'Unchecked types never send a batch request')
    select().props['onUpdate:modelValue'](true)
    assert.equal(departure.selected, true)
    assert.equal(apply().props.disabled, false)
    for (const render of controls) assert.equal(render().props.disabled, false, 'Checking a type enables every editable control in that row')
    f.state.batchSettingRouteTimes.value = true
    assert.equal(select().props.disabled, true)
    assert.equal(apply().props.disabled, true)
    for (const render of controls) assert.equal(render().props.disabled, true, 'Submitting disables the entire checked row')
    f.state.batchSettingRouteTimes.value = false
    select().props['onUpdate:modelValue'](false)
    for (const render of controls) assert.equal(render().props.disabled, true, 'Unchecking disables the row again')
    select().props['onUpdate:modelValue'](true)
    for (const render of controls) assert.equal(render().props.disabled, false)
    assert.deepEqual(plain(departure.selectedRouteIds), ['D2'])
    assert.equal(departure.operationTimeS, 26.125)
    assert.equal(departure.startOccupationShift, -9)
    assert.equal(departure.endOccupationShift, 4)
    await f.state.applyBatchSetRouteTimes()
    const saved = f.requests.find(request => request.url.endsWith('/BatchSetStationRouteTimes')).config.data
    assert.deepEqual(saved.settings, [{ type: 'Departure', routeIDs: ['D2'], operationTimeS: 26.125,
        startOccupationShift: -9, endOccupationShift: 4 }])
    assert.equal(f.state.routeOperationTimeS.value, 10, 'The unchecked arrival route retains its saved duration')
    assert.deepEqual(f.errors, [])
})

test('batch type header selects available types, shows partial selection and preserves route choices', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.db.routes.push({ ...f.db.routes[0], id: 'D1', type: 'Departure' }, { ...f.db.routes[0], id: 'D2', type: 'Departure' })
    await f.state.loadStationRoutes()
    f.state.openBatchSetDialog()
    const rows = f.state.batchRouteTimeSettings.value
    const arrival = rows.find(row => row.type === 'Arrival'), departure = rows.find(row => row.type === 'Departure')
    departure.selectedRouteIds = ['D2']
    const header = renderCalculationControl(f, node => node.tag === 'el-checkbox' && node.loc.source.includes('toggleAllBatchRouteTypes'))
    const locals = { row: vue.ref(arrival) }
    const select = renderCalculationControl(f, node => node.tag === 'el-checkbox' && node.loc.source.includes('row.selected'), locals)
    assert.equal(header().props['model-value'], false)
    assert.equal(header().props.indeterminate, false)
    select().props['onUpdate:modelValue'](true)
    assert.equal(header().props['model-value'], false)
    assert.equal(header().props.indeterminate, true)
    header().props.onChange(true)
    assert.equal(header().props['model-value'], true)
    assert.equal(header().props.indeterminate, false)
    assert.deepEqual(plain(rows.filter(row => row.selected).map(row => row.type)), ['Arrival', 'Departure'])
    locals.row.value = rows.find(row => row.type === 'Through')
    assert.equal(select().props.disabled, true, 'An empty category cannot be selected')
    assert.equal(select().props.modelValue, false)
    header().props.onChange(false)
    assert.ok(rows.every(row => !row.selected))
    assert.equal(header().props.indeterminate, false)
    assert.deepEqual(plain(departure.selectedRouteIds), ['D2'], 'Clearing types keeps the per-type route choices')
    f.state.batchSettingRouteTimes.value = true
    assert.equal(header().props.disabled, true)
})

test('reopening batch settings preserves type choices and cannot submit checked types without routes', async t => {
    const f = fixture(t, 'CalculationParameters')
    await flush()
    f.db.routes.push({ ...f.db.routes[0], id: 'D', type: 'Departure' })
    await f.state.loadStationRoutes()
    f.state.openBatchSetDialog()
    let departure = f.state.batchRouteTimeSettings.value.find(row => row.type === 'Departure')
    departure.selected = true
    departure.operationTimeS = 61.5
    f.state.batchSetDialogVisible.value = false
    f.state.openBatchSetDialog()
    departure = f.state.batchRouteTimeSettings.value.find(row => row.type === 'Departure')
    assert.equal(departure.selected, true)
    assert.equal(departure.operationTimeS, 61.5)
    assert.equal(f.state.batchRouteTimeSettings.value.find(row => row.type === 'Arrival').selected, false)
    departure.selectedRouteIds = []
    const apply = renderCalculationControl(f, node => node.tag === 'ActionButton' && node.loc.source.includes('@click="applyBatchSetRouteTimes"'))
    assert.equal(apply().props.disabled, true)
    const before = f.requests.length
    await f.state.applyBatchSetRouteTimes()
    assert.equal(f.requests.length, before)
    f.db.routes = f.db.routes.filter(row => row.type !== 'Departure')
    await f.state.loadStationRoutes()
    f.state.openBatchSetDialog()
    departure = f.state.batchRouteTimeSettings.value.find(row => row.type === 'Departure')
    assert.equal(departure.routeCount, 0)
    assert.equal(departure.selected, false, 'A type that lost its routes is no longer selected')
})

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
    await f.state.searchStationRoutesForForm()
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

const branchingSearchRoutes = () => [
    { nodeIDs: ['N', 'A', 'B', 'N2'], linkIDs: ['LA', 'LAB'], cellIDs: ['CA'] },
    { NodeIds: ['N', 'A', 'C', 'N2'], LinkIds: ['LB'], CellIds: ['CB'] },
    { nodeIds: ['N', 'D', 'B', 'N2'], linkIds: ['LC'], cellIds: ['CC'] },
]
const visibleCandidateIndexes = f => plain(f.state.filteredRouteSearchCandidates.value.map(candidate => candidate.index))
const pickSearchNode = (f, nodeId) => f.state.handleRouteNodePick({ target: 'routeSearchFilterNode', nodeId })

test('route design fits each opened layout to the visible split pane and preserves manual zoom while rematching', async t => {
    const observed = new Set(), fits = []
    let resize, loaded, preserveViewport
    const f = fixture(t, 'RouteDesign', { ResizeObserver: class {
        constructor(callback) { resize = callback }
        observe(el) { observed.add(el) }
        unobserve(el) { observed.delete(el) }
        disconnect() { observed.clear() }
    } })
    const viewport = vue.markRaw({ clientWidth: 0, clientHeight: 0 })
    f.state.layoutViewportRef.value = viewport
    f.state.splitContainerRef.value = { clientWidth: 1100 }
    f.state.stationLayoutEditorRef.value = {
        loadDataFromJson(layout, options) { loaded = layout.metadata.stationSchemeID; preserveViewport = options.preserveViewport },
        fitFullView(el, applyScale) {
            assert.equal(el, viewport)
            fits.push([loaded, el.clientWidth, el.clientHeight])
            applyScale(.63)
            return true
        },
    }
    f.mount()
    await flush()
    assert.equal(loaded, 'S')
    assert.ok(observed.has(viewport))
    assert.deepEqual(fits, [], 'A hidden tab has no usable fit dimensions')
    Object.assign(viewport, { clientWidth: 704, clientHeight: 500 })
    resize()
    await flush()
    assert.deepEqual(fits, [['S', 704, 500]])
    assert.equal(f.state.layoutScaleX.value, .63)
    assert.equal(f.state.layoutScaleY.value, .63)
    f.state.layoutScaleX.value = 2
    resize()
    await flush()
    await f.state.searchStationRoutesForForm('rematch')
    assert.equal(preserveViewport, true)
    assert.equal(fits.length, 1)
    assert.equal(f.state.layoutScaleX.value, 2)
    f.db.layout.metadata.stationSchemeID = 'Next'
    f.scheme.value = 'Next'
    await flush()
    assert.equal(preserveViewport, false)
    assert.deepEqual(fits.at(-1), ['Next', 704, 500])
    assert.equal(fits.length, 2)
    f.db.schemes.push({ id: 'Next', name: 'Next station' })
    await f.reenter()
    assert.equal(fits.length, 3, 'Opening the tab again fits the visible station')
})

test('validation previews server findings, highlights routes after dismissal and only repairs on confirmation', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.db.routes.push({ ...f.db.routes[0], id: 'manual' })
    f.state.routeForm.value.description = 'Unsaved note'
    f.state.routeFilterQuery.value = 'hidden by filter'
    const manual = { id: 'manual', blocker: 'ambiguous', differences: [] }
    f.db.validation = { issues: [{ id: 'R', blocker: null, differences: [] }, manual], corrected: 0, changed: false, confirmationToken: 'first' }
    const action = renderComponentControl('RouteDesign', f, node => node.tag === 'ActionButton' && node.loc.source.includes("validation.title"))
    await action().props.onClick()
    const calls = () => f.requests.filter(r => r.url.endsWith('/ValidateStationRoutes'))
    assert.deepEqual(plain(calls()[0].config.data), { instanceID: 'I', stationSchemeID: 'S', confirmationToken: null })
    assert.equal(f.state.validationDialogVisible.value, true)
    const routeClass = id => f.state.validationRowClass({ row: { id } })
    f.state.validationDialogVisible.value = false
    assert.equal(routeClass('R'), 'invalid-station-route')
    assert.equal(calls().length, 1)
    await f.state.validateStationRoutes()
    const confirm = renderComponentControl('RouteDesign', f, node => node.tag === 'el-button' && node.loc.source.includes('@click="validateStationRoutes(true)"'))
    f.db.validation = { ...f.db.validation, changed: true, confirmationToken: 'revised' }
    await confirm().props.onClick()
    assert.equal(calls().at(-1).config.data.confirmationToken, 'first')
    assert.equal(f.state.validationReport.value.changed, true)
    f.db.validation = { issues: [manual], corrected: 1, changed: false, confirmationToken: null }
    f.db.routes[0].cellList = '["new cell"]'
    await confirm().props.onClick()
    assert.equal(calls().at(-1).config.data.confirmationToken, 'revised')
    assert.equal(routeClass('R'), '')
    assert.equal(routeClass('manual'), 'invalid-station-route')
    assert.equal(f.state.routeForm.value.cellList, '["new cell"]')
    assert.equal(f.state.routeForm.value.description, 'Unsaved note')
    f.db.validation.issues = []
    await f.state.loadStationRoutes({ preserveDraft: true })
    assert.equal(routeClass('manual'), '')
    assert.deepEqual(f.errors, [])
})

for (const create of [true, false]) {
    test(`saving a ${create ? 'new' : 'modified'} draft shows differences before correction and saves after confirmation`, async t => {
        const f = fixture(t, 'RouteDesign')
        await flush()
        if (create) f.state.startCreateStationRoute()
        Object.assign(f.state.routeForm.value, { description: 'My draft', startNodeID: 'N', endNodeID: 'N2', cellList: 'old' })
        const issue = { id: create ? '' : 'R', differences: [{ field: 'cellList', actual: ['old'], expected: ['C'] }] }
        f.db.saveReview = { issue, changed: false, confirmationToken: 'first' }
        const button = click => renderComponentControl('RouteDesign', f, node =>
            node.tag === 'el-button' && node.loc.source.includes(`@click="${click}"`))
        const save = button('saveStationRoute()'), confirm = button('saveStationRoute(true)')
        const url = create ? '/CreateStationRoute' : '/EditStationRoute'
        const writes = () => f.requests.filter(r => r.url.endsWith(url))
        await save().props.onClick()
        assert.equal(writes().at(-1).config.validateStatus(422), true)
        assert.deepEqual(plain(f.state.displayedIssues.value), [issue])
        assert.equal(f.state.validationDialogVisible.value, true)
        assert.equal(f.db.routes[0].description, 'Original route')
        f.state.validationDialogVisible.value = false
        assert.equal(f.state.routeForm.value.description, 'My draft')
        assert.equal(f.state.routeForm.value.cellList, 'old')
        assert.equal(writes().length, 1)
        await save().props.onClick()
        f.db.saveReview = { ...f.db.saveReview, changed: true, confirmationToken: 'second' }
        await confirm().props.onClick()
        assert.equal(writes().at(-1).config.data.correctionToken, 'first')
        assert.equal(f.state.saveReview.value.changed, true)
        f.db.saveReview = null
        f.db.correctedFields = { cellList: 'C' }
        await confirm().props.onClick()
        const sent = writes().at(-1).config.data
        assert.equal(sent.correctionToken, 'second')
        assert.equal(sent.cellList, 'old')
        assert.equal(f.state.validationDialogVisible.value, false)
        assert.equal(f.state.selectedRouteId.value, create ? 'new-id' : 'R')
        assert.equal(f.state.routeForm.value.cellList, 'C')
        assert.equal(f.state.routeForm.value.description, 'My draft')
        assert.equal(f.db.routes.length, create ? 2 : 1)
        assert.deepEqual(f.errors, [])
    })
}

test('a draft with no definite correction stays editable and a late report cannot open in another scheme', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.state.startCreateStationRoute()
    f.db.saveReview = { issue: { id: '', blocker: 'missingEndpoint', differences: [] }, changed: false, confirmationToken: null }
    await f.state.saveStationRoute()
    assert.equal(f.state.displayedIssues.value[0].blocker, 'missingEndpoint')
    const confirm = renderComponentControl('RouteDesign', f, node => node.tag === 'el-button' && node.loc.source.includes('@click="saveStationRoute(true)"'))
    assert.equal(confirm().type, vue.Comment)
    f.state.validationDialogVisible.value = false
    assert.equal(f.db.routes.length, 1)
    f.hold(true)
    const pending = f.state.saveStationRoute()
    const obsolete = f.requests.at(-1)
    f.hold(false)
    f.scheme.value = 'Other'
    await flush()
    obsolete.resolve()
    await pending
    assert.equal(f.state.validationDialogVisible.value, false)
})

test('a validation response from a previous scheme cannot reopen the report or highlight matching route IDs', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.db.validation = { issues: [{ id: 'R', blocker: 'noPath', differences: [] }], confirmationToken: null, corrected: 0, changed: false }
    f.hold(true)
    const pending = f.state.validateStationRoutes()
    const obsolete = f.requests.at(-1)
    f.hold(false)
    f.scheme.value = 'Other'
    await flush()
    obsolete.resolve()
    await pending
    assert.equal(f.state.validationDialogVisible.value, false)
    assert.equal(f.state.validationRowClass({ row: { id: 'R' } }), '')
})

test('the route list exposes a multi-select type filter alongside search and combines it with other filters', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    const original = f.db.routes[0]
    f.db.routes.push({ ...original, id: 'R2', type: 'Departure', description: 'Express west', cellList: 'C2' },
        { ...original, id: 'R3', type: 'Custom', description: 'Express east', cellList: 'C3' })
    await f.state.loadStationRoutes()
    const toolbar = renderComponentControl('RouteDesign', f, node => node.tag === 'div' &&
        node.props.some(prop => prop.name === 'class' && prop.value?.content === 'station-route-list-search'))
    const control = key => toolbar().children.find(child => child.props?.['aria-label'] === key)
    const type = control('routeDesign.stationRoute.filter.type')
    const search = control('routeDesign.stationRoute.filter.nameOrId')
    const ids = () => plain(f.state.filteredStationRoutes.value.map(route => route.id))
    type.props['onUpdate:modelValue'](['Arrival', 'Custom'])
    assert.deepEqual(ids(), ['R', 'R3'])
    search.props['onUpdate:modelValue']('Express')
    assert.deepEqual(ids(), ['R3'])
    f.state.routeFilters.value.cellIds = ['C2']
    assert.deepEqual(ids(), [])
    type.props['onUpdate:modelValue']([])
    assert.deepEqual(ids(), ['R2'])
    f.state.clearRouteFilters()
    assert.deepEqual(ids(), ['R', 'R2', 'R3'])
})

test('route composition shows every selected switch, track circuit and signal in route order', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    for (const fieldName of ['switchList', 'cellList', 'signalList']) {
        const ids = ['D4', 'D2', 'D3', 'D1']
        f.state.routeForm.value[fieldName] = JSON.stringify(ids)
        const field = f.state.routeListFieldControls.find(control => control.field === fieldName)
        const select = renderComponentControl('RouteDesign', f,
            node => node.tag === 'el-select' && node.loc.source.includes('getRouteListValue(field.field)'), { field })()
        assert.equal(select.props['collapse-tags'], false, fieldName)
        assert.deepEqual(plain(select.props['model-value']), ids)
    }
})

test('rematch button updates every path field and the description using the selected endpoints, then saves the existing route', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    Object.assign(f.state.routeForm.value, {
        switchList: 'old-switch', signalList: 'old-signal', interruptCellList: 'manual-cell',
        allowanceTags: 'allowed', forbiddenTags: 'forbidden', trainTypes: ['FreightTrain'],
    })
    const before = plain(f.state.routeForm.value)
    f.db.layout.tracks[0].id = 'L-new'
    f.db.layout.tracks[0].name = 'Renamed track'
    f.db.searchRoutes = [{ nodeIds: ['N', 'A', 'N2'], linkIds: ['L-new', 'L2'], switchIds: [], cellIds: ['C2'], signalIds: ['S2'] }]
    f.db.description = 'New route description'
    const action = renderComponentControl('RouteDesign', f, node => node.tag === 'ActionButton' && node.loc.source.includes('actions.rematchComposition'),
        { group: { labelKey: 'routeDesign.sidebar.pathObjects' } })
    assert.equal(action().props.disabled, false)
    await action().props.onClick()
    assert.equal(f.state.routeObjectOptions.value.linkList[0].name, 'Renamed track')
    assert.deepEqual(plain(f.requests.find(r => r.url.endsWith('/SearchRoutes')).config.data),
        { instanceID: 'I', stationSchemeID: 'S', startNodeId: 'N', endNodeId: 'N2' })
    const expected = { ...before, nodeList: '["N","A","N2"]', linkList: '["L-new","L2"]',
        switchList: '[]', cellList: '["C2"]', signalList: '["S2"]', description: f.db.description }
    assert.deepEqual(plain(f.state.routeForm.value), expected)
    assert.equal(f.requests.find(r => r.url.endsWith('/GenerateStationRouteDescription')).config.data.linkList, expected.linkList)
    assert.equal(f.db.routes[0].description, before.description)
    await f.state.saveStationRoute()
    assert.equal(f.db.routes.length, 1)
    assert.deepEqual(plain(f.state.routeForm.value), expected)
    assert.deepEqual(f.errors, [])
})

test('rematch keeps the original branch when available and previews alternatives when it is gone', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.db.description = 'Rematched'
    f.db.searchRoutes = branchingSearchRoutes()
    f.state.routeForm.value.linkList = 'LA,LAB'
    f.db.searchRoutes.reverse()
    await f.state.searchStationRoutesForForm('rematch')
    assert.equal(f.state.routeForm.value.linkList, '["LA","LAB"]')
    assert.equal(f.state.routeSearchDialogVisible.value, false)
    f.db.searchRoutes.pop()
    const before = plain(f.state.routeForm.value)
    await f.state.searchStationRoutesForForm('rematch')
    assert.equal(f.state.routeSearchDialogVisible.value, true)
    f.state.closeRouteSearchDialog()
    assert.deepEqual(plain(f.state.routeForm.value), before)
    await f.state.searchStationRoutesForForm('rematch')
    await pickSearchNode(f, 'D')
    await f.state.applySelectedRouteCandidate()
    assert.equal(f.state.routeForm.value.linkList, '["LC"]')
    assert.equal(f.state.routeSearchDialogVisible.value, false)
    assert.deepEqual(f.errors, [])
})

test('unavailable paths, description failures and late responses leave the edited route intact', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    const before = plain(f.state.routeForm.value)
    f.db.searchRoutes = []
    await f.state.searchStationRoutesForForm('rematch')
    assert.ok(f.warnings.includes('routeDesign.stationRoute.messages.searchEmpty'))
    assert.deepEqual(plain(f.state.routeForm.value), before)
    f.db.searchRoutes = [branchingSearchRoutes()[0]]
    f.db.description = ''
    await f.state.searchStationRoutesForForm('rematch')
    assert.equal(f.errors.length, 1)
    assert.deepEqual(plain(f.state.routeForm.value), before)
    f.db.description = 'Late description'
    f.hold(true)
    const pending = f.state.searchStationRoutesForForm('rematch')
    for (const path of ['/GetJson', '/SearchRoutes']) {
        assert.ok(f.requests.at(-1).url.endsWith(path))
        f.requests.at(-1).resolve()
        await flush()
    }
    assert.ok(f.requests.at(-1).url.endsWith('/GenerateStationRouteDescription'))
    f.state.selectStationRoute({ ...before, id: 'other' })
    f.requests.at(-1).resolve()
    await pending
    assert.deepEqual(plain(f.state.routeForm.value), { ...before, id: 'other' })
})

test('dwelling rematches accept a named direct track or the saved legacy unnamed track', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    Object.assign(f.db.routes[0], { type: 'Dwelling', trainTypes: ['FreightCar'] })
    await f.state.loadStationRoutes()
    f.db.layout.tracks[0].name = ''
    f.db.searchRoutes = [
        { nodeIds: ['N', 'A', 'N2'], linkIds: ['L1', 'L2'] },
        { nodeIds: ['N', 'N2'], linkIds: ['L'] },
    ]
    f.db.description = 'Dwelling description'
    await f.state.searchStationRoutesForForm('rematch')
    assert.equal(f.state.routeForm.value.linkList, '["L"]')
    f.db.searchRoutes[1].linkIds = ['replacement']
    f.db.layout.tracks[0].id = 'replacement'
    await f.state.searchStationRoutesForForm('rematch')
    assert.equal(f.state.routeForm.value.linkList, '["L"]')
    f.db.layout.tracks[0].name = 'Track 2'
    await f.state.searchStationRoutesForForm('rematch')
    assert.equal(f.state.routeForm.value.linkList, '["replacement"]')
    assert.deepEqual(f.errors, [])
})

test('an untyped route uses the type inferred by the current search for its description', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.state.changeStationRouteType('')
    f.db.searchRoutes[0].Type = 'Arrival'
    f.db.description = 'Arrival description'
    await f.state.searchStationRoutesForForm('rematch')
    assert.equal(f.requests.find(r => r.url.endsWith('/GenerateStationRouteDescription')).config.data.type, 'Arrival')
    assert.equal(f.state.routeForm.value.description, f.db.description)
    assert.equal(f.state.routeForm.value.type, '')
})

test('route candidates must pass through every picked node and retain their original result indexes', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.db.searchRoutes = branchingSearchRoutes()
    await f.state.searchStationRoutesForForm()
    assert.equal(f.state.routeSearchPickingNodes.value, true)
    assert.equal(f.state.routePickTarget.value, 'routeSearchFilterNode')
    assert.deepEqual(visibleCandidateIndexes(f), [0, 1, 2])
    f.state.selectRouteSearchCandidate(f.state.routeSearchCandidates.value[1])
    assert.equal(f.state.selectedRouteCandidateIndex.value, 1)

    await pickSearchNode(f, ' B ')
    assert.deepEqual(visibleCandidateIndexes(f), [0, 2])
    assert.equal(f.state.selectedRouteCandidateIndex.value, 0, 'When the current result is filtered out, select the first visible result')
    await pickSearchNode(f, 'D')
    await pickSearchNode(f, ' D ')
    await pickSearchNode(f, '  ')
    assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), ['B', 'D'])
    assert.deepEqual(visibleCandidateIndexes(f), [2])
    assert.equal(f.state.selectedRouteCandidateIndex.value, 2)
    assert.equal(f.state.selectedRouteCandidate.value.index, 2)
    assert.deepEqual(plain(f.state.highlightedRouteLinkIds.value), ['LC'])
    assert.equal(f.state.routeSearchCandidates.value.length, 3, 'Filtering must retain the complete result set')

    f.state.removeRouteSearchFilterNode('D')
    await flush()
    assert.deepEqual(visibleCandidateIndexes(f), [0, 2])
    f.state.clearRouteSearchNodeFilters()
    await flush()
    assert.deepEqual(visibleCandidateIndexes(f), [0, 1, 2])
    assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), [])
})

test('route candidate filters include normalized endpoint fallbacks when a result omits node IDs', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.db.searchRoutes = [...branchingSearchRoutes(), { linkIDs: ['LFallback'] }]
    await f.state.searchStationRoutesForForm()
    await pickSearchNode(f, 'N')
    await pickSearchNode(f, 'N2')
    assert.deepEqual(visibleCandidateIndexes(f), [0, 1, 2, 3])
    await pickSearchNode(f, 'A')
    assert.deepEqual(visibleCandidateIndexes(f), [0, 1])
})

test('route filtering applies the remaining visible candidate and preserves existing route identity', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.db.searchRoutes = branchingSearchRoutes()
    await f.state.searchStationRoutesForForm()
    await pickSearchNode(f, 'D')
    f.state.applySelectedRouteCandidate()
    assert.equal(f.state.routeEditMode.value, 'edit')
    assert.equal(f.state.routeOriginalId.value, 'R')
    assert.equal(f.state.routeForm.value.id, 'R')
    assert.deepEqual(JSON.parse(f.state.routeForm.value.nodeList), ['N', 'D', 'B', 'N2'])
    assert.deepEqual(JSON.parse(f.state.routeForm.value.linkList), ['LC'])
    assert.equal(f.state.routeSearchDialogVisible.value, false)
    assert.equal(f.state.routeSearchPickingNodes.value, false)
})

test('no matching route leaves no applicable candidate or old route preview while retaining filter highlights', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.state.selectedRouteSelectionIds.value = ['R']
    f.db.searchRoutes = branchingSearchRoutes()
    await f.state.searchStationRoutesForForm()
    const originalForm = plain(f.state.routeForm.value)
    await pickSearchNode(f, 'A')
    await pickSearchNode(f, 'D')
    assert.deepEqual(visibleCandidateIndexes(f), [])
    assert.equal(f.state.selectedRouteCandidateIndex.value, -1)
    assert.equal(f.state.selectedRouteCandidate.value, null)
    assert.deepEqual(plain(f.state.highlightedRouteLinkIds.value), [])
    assert.deepEqual(plain(f.state.highlightedRouteArrowNodeIds.value), [])
    assert.deepEqual(plain(f.state.highlightedRoutes.value), [], 'Saved multi-selected routes must not leak into a filtered candidate preview')
    assert.ok(f.state.highlightedRouteNodeIds.value.includes('A'))
    assert.ok(f.state.highlightedRouteNodeIds.value.includes('D'))
    f.state.applySelectedRouteCandidate()
    assert.deepEqual(plain(f.state.routeForm.value), originalForm)
    assert.equal(f.state.routeSearchDialogVisible.value, true)
    assert.ok(f.warnings.includes('routeDesign.stationRoute.messages.selectCandidate'))

    f.state.removeRouteSearchFilterNode('A')
    await flush()
    assert.deepEqual(visibleCandidateIndexes(f), [2])
    assert.equal(f.state.selectedRouteCandidateIndex.value, 2)
})

test('route filter picking can pause, and closing or reentering preserves filters until a new search', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.db.searchRoutes = branchingSearchRoutes()
    await f.state.searchStationRoutesForForm()
    await pickSearchNode(f, 'B')
    f.state.toggleRouteSearchNodePicking()
    assert.equal(f.state.routeSearchPickingNodes.value, false)
    assert.equal(f.state.routePickTarget.value, '')
    await pickSearchNode(f, 'D')
    assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), ['B'], 'A stale pick event must not alter paused filters')
    f.state.toggleRouteSearchNodePicking()
    assert.equal(f.state.routePickTarget.value, 'routeSearchFilterNode')

    await f.reenter()
    assert.equal(f.state.routeSearchDialogVisible.value, true)
    assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), ['B'])
    assert.deepEqual(visibleCandidateIndexes(f), [0, 2])
    f.state.closeRouteSearchDialog()
    assert.equal(f.state.routeSearchPickingNodes.value, false)
    assert.equal(f.state.routePickTarget.value, '')
    await f.reenter()
    assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), ['B'])
    assert.equal(f.state.routeSearchCandidates.value.length, 3)

    await f.state.searchStationRoutesForForm()
    assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), [])
    assert.deepEqual(visibleCandidateIndexes(f), [0, 1, 2])
    assert.equal(f.state.routeSearchPickingNodes.value, true)
    f.db.searchRoutes = []
    await f.state.searchStationRoutesForForm()
    assert.equal(f.state.routeSearchPickingNodes.value, false)
    assert.equal(f.state.selectedRouteCandidate.value, null)
})

test('starting another route-node pick closes candidate filtering and activates only the requested picker', async t => {
    for (const [start, expectedTarget] of [
        [state => state.startStationRouteNodePick('start'), 'stationRouteStartNode'],
        [state => state.startRouteEndNodePick(), 'stationRouteEndBindingNode'],
        [state => state.startAutoRouteNodePick('start'), 'autoRouteStartNode'],
    ]) {
        const f = fixture(t, 'RouteDesign')
        await flush()
        await f.state.searchStationRoutesForForm()
        await pickSearchNode(f, 'N')
        start(f.state)
        await flush()
        assert.equal(f.state.routeSearchDialogVisible.value, false, expectedTarget)
        assert.equal(f.state.routeSearchPickingNodes.value, false, expectedTarget)
        assert.equal(f.state.routePickTarget.value, expectedTarget)
        assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), ['N'])
    }
})

test('auto-generation swaps both endpoint boxes and searches the exchanged pairs', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    const swap = renderComponentControl('RouteDesign', f, node => node.tag === 'ActionButton'
        && node.loc.source.includes('routeDesign.autoRoute.actions.swapEndpoints'), { Switch: { name: 'Switch' } })
    const { autoRouteStartNodeIds: starts, autoRouteEndNodeIds: ends } = f.state
    assert.equal(swap().props.disabled, true)

    starts.value = ['N2', 'N']
    assert.equal(swap().props.disabled, false)
    swap().props.onClick()
    assert.deepEqual(plain(starts.value), [])
    assert.deepEqual(plain(ends.value), ['N2', 'N'])

    starts.value = ['N3', 'N4']
    f.state.autoRouteGenerationLoading.value = true
    assert.equal(swap().props.disabled, true)
    swap().props.onClick()
    assert.deepEqual(plain(starts.value), ['N3', 'N4'])

    f.state.autoRouteGenerationLoading.value = false
    f.state.autoRouteGenerationStatus.value = 'Previous generation'
    swap().props.onClick()
    assert.deepEqual(plain(starts.value), ['N2', 'N'])
    assert.deepEqual(plain(ends.value), ['N3', 'N4'])
    assert.equal(f.state.autoRouteGenerationStatus.value, '')

    f.db.searchRoutes = []
    await f.state.autoGenerateStationRoutes()
    const searches = f.requests.filter(request => request.url.endsWith('/SearchRoutes'))
    assert.deepEqual(searches.map(({ config: { data } }) => [data.startNodeId, data.endNodeId]),
        [['N2', 'N3'], ['N2', 'N4'], ['N', 'N3'], ['N', 'N4']])
})

test('candidate node picking uses the same icon control and active state as start and end node picking', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    await f.state.searchStationRoutesForForm()
    const Aim = { name: 'Aim' }, endpointStage = vue.ref('start')
    const renderPick = renderComponentControl('RouteDesign', f,
        node => node.tag === 'ActionButton' && node.loc.source.includes('@click="toggleRouteSearchNodePicking"'), { Aim })
    const renderEndpoints = ['start', 'end'].map(stage => [stage, renderComponentControl('RouteDesign', f,
        node => node.tag === 'ActionButton' && node.loc.source.includes(`@click="startStationRouteNodePick('${stage}')"`),
        { Aim, routeNodePickStage: endpointStage })])
    const appearance = render => {
        const { icon, variant = 'icon', active, type } = render().props
        return { icon, variant, active, type }
    }
    assert.equal(renderPick().props.label, 'routeDesign.stationRoute.searchDialog.pickNodes')
    assert.equal(renderPick().props.disabled, false)
    assert.deepEqual(appearance(renderPick), { icon: Aim, variant: 'icon', active: true, type: 'primary' })
    for (const [stage, renderEndpoint] of renderEndpoints) {
        endpointStage.value = stage
        assert.deepEqual(appearance(renderPick), appearance(renderEndpoint))
    }

    renderPick().props.onClick()
    endpointStage.value = 'none'
    assert.equal(f.state.routeSearchPickingNodes.value, false)
    assert.equal(renderPick().props.label, 'routeDesign.stationRoute.searchDialog.pickNodes', 'The icon keeps a stable accessible label')
    for (const [, renderEndpoint] of renderEndpoints) assert.deepEqual(appearance(renderPick), appearance(renderEndpoint))
    renderPick().props.onClick()
    assert.equal(f.state.routeSearchPickingNodes.value, true)

    f.db.searchRoutes = []
    await f.state.searchStationRoutesForForm()
    assert.equal(renderPick().props.disabled, true)
    assert.equal(renderPick().props.active, false)
})

test('candidate node selection shows an empty field or removable tags and its clear icon keeps picking active', async t => {
    const f = fixture(t, 'RouteDesign')
    await flush()
    f.db.searchRoutes = branchingSearchRoutes()
    await f.state.searchStationRoutesForForm()
    const Aim = { name: 'Aim' }, Delete = { name: 'Delete' }
    const renderFilter = renderComponentControl('RouteDesign', f,
        node => node.tag === 'div' && node.props.some(prop => prop.name === 'class' && prop.value?.content === 'route-search-node-filter'),
        { Aim, Delete })
    const descendants = node => Array.isArray(node) ? node.flatMap(descendants)
        : node ? [node, ...(Array.isArray(node.children) ? node.children.flatMap(descendants) : [])] : []
    const nodes = () => descendants(renderFilter())
    const clearButton = () => nodes().find(node => node.type?.name === 'ActionButton'
        && node.props.label === 'routeDesign.stationRoute.searchDialog.clearNodes')
    const tags = () => nodes().filter(node => node.type?.name === 'el-tag')
    const placeholder = () => nodes().find(node => node.props?.class === 'route-search-node-placeholder')
    const group = nodes().find(node => node.props?.class === 'route-search-node-selection')
    assert.equal(group.props.role, 'group')
    assert.equal(group.props['aria-labelledby'], 'route-search-filter-label')
    assert.equal(nodes().find(node => node.type === 'label').children, 'routeDesign.stationRoute.searchDialog.filterNodes')
    assert.equal(nodes().find(node => node.type === 'p').children, 'routeDesign.stationRoute.searchDialog.filterHint')
    assert.equal(placeholder().children.trim(), 'routeDesign.stationRoute.searchDialog.emptyNodes')
    assert.equal(tags().length, 0)
    assert.equal(clearButton().props.icon, Delete)
    assert.equal(clearButton().props.variant ?? 'icon', 'icon')
    assert.equal(clearButton().props.disabled, true, 'The clear icon stays visible when there are no selected nodes')

    await pickSearchNode(f, 'B')
    await pickSearchNode(f, 'D')
    assert.equal(placeholder(), undefined)
    assert.deepEqual(tags().map(tag => tag.key), ['B', 'D'])
    assert.ok(tags().every(tag => tag.props.closable === ''))
    assert.equal(clearButton().props.disabled, false)
    tags()[0].props.onClose()
    assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), ['D'])
    assert.equal(f.state.routeSearchPickingNodes.value, true)
    clearButton().props.onClick()
    assert.deepEqual(plain(f.state.routeSearchFilterNodeIds.value), [])
    assert.equal(f.state.routeSearchPickingNodes.value, true, 'Clearing the field must keep continuous picking enabled')
    assert.equal(f.state.routePickTarget.value, 'routeSearchFilterNode')
    assert.equal(clearButton().props.disabled, true)
    assert.equal(tags().length, 0)
    assert.ok(placeholder())
})
