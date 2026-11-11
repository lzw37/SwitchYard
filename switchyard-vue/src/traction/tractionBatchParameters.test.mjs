import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import { createDefaultTrainPresetCatalog } from './trainPresets.ts'
import { defaultRunOptions, defaultSignalParameters } from './tractionCalculation.ts'

const require = createRequire(import.meta.url)
const sourceRoot = fileURLToPath(new URL('../', import.meta.url))
const settle = async () => { for (let i = 0; i < 12; i++) { await Promise.resolve(); await vue.nextTick() } }
const transpile = source => ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
} }).outputText

// Mount real setup functions in Vue's renderer so defineModel and watchers keep their normal semantics.
// Presentation controls are inspected through their compiled template bindings, without a browser.
function componentFixture(t, filename, initialProps) {
    const modules = new Map()
    const mocks = { vue, 'vue-i18n': { useI18n: () => ({ locale: vue.ref('en') }) } }
    function load(file) {
        if (modules.has(file)) return modules.get(file).exports
        const mod = { exports: {} }; modules.set(file, mod)
        const source = fs.readFileSync(file, 'utf8')
        const script = file.endsWith('.vue') ? compileScript(parse(source, { filename: file }).descriptor, { id: 'batch-test' }).content : source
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
        new Function('require', 'module', 'exports', transpile(script))(localRequire, mod, mod.exports)
        return mod.exports
    }
    const component = load(fileURLToPath(new URL(filename, import.meta.url))).default
    let state, actualProps
    const mounted = { ...component, setup(props, context) {
        actualProps = props; state = component.setup(props, context)
        return () => vue.h('test-host')
    } }
    const renderer = vue.createRenderer({
        createElement: type => ({ type, children: [] }), createText: text => ({ text }), createComment: text => ({ text }),
        setText(node, text) { node.text = text }, setElementText(node, text) { node.text = text }, patchProp() {},
        insert(node, parent) { node.parent = parent; parent.children.push(node) },
        remove(node) { node.parent?.children.splice(node.parent.children.indexOf(node), 1) },
        parentNode: node => node.parent, nextSibling: () => null,
    })
    const props = vue.reactive(initialProps)
    const app = renderer.createApp({ render: () => vue.h(mounted, props) })
    app.mount({ children: [] }); t.after(() => app.unmount())
    function renderControl(matches) {
        const file = fileURLToPath(new URL(filename, import.meta.url))
        const descriptor = parse(fs.readFileSync(file, 'utf8'), { filename: file }).descriptor
        const find = node => matches(node) ? node : (node.children || []).map(find).find(Boolean)
        const control = find(descriptor.template.ast)
        assert.ok(control, 'The requested control must exist in the component template')
        const template = compileTemplate({ source: control.loc.source, filename: file, id: 'batch-control' })
        assert.deepEqual(template.errors, [])
        const mod = { exports: {} }
        new Function('require', 'module', 'exports', transpile(template.code))(
            () => ({ ...vue, resolveComponent: name => ({ name }) }), mod, mod.exports)
        return () => mod.exports.render(vue.proxyRefs({ ...actualProps, ...state }), [])
    }
    return { state, props, renderControl }
}

function workspace(mode = 'arrival', routeId = mode) {
    return { catalog: createDefaultTrainPresetCatalog(), settings: {
        selectedRouteId: routeId, continuationId: '', signal: defaultSignalParameters(), run: defaultRunOptions(mode),
        distanceMode: 'auto', metersPerUnit: 1, defaultLimit: 80,
    }, speedLimitPoints: [], overrides: [] }
}
function batchContext() {
    return { scope: { instanceID: 'I', stationSchemeID: 'S', calculationSetID: 'set' }, cases: [],
        routes: ['arrival', 'departure'].map((mode, index) => ({ id: mode, type: mode, description: mode,
            startNodeID: String(index), endNodeID: String(index + 1), nodeList: `${index},${index + 1}`,
            linkList: String(index), cellList: String(index) })),
        document: { nodes: [], tracks: [], cells: [], insulationJoints: [], switches: [], signals: [] },
        seed: workspace(),
    }
}
function children(node) {
    if (Array.isArray(node)) return node
    if (!node || typeof node !== 'object') return []
    if (Array.isArray(node.children)) return node.children
    if (typeof node.children?.default === 'function') return node.children.default()
    return []
}
function findVNode(node, matches) {
    return matches(node) ? node : children(node).map(child => findVNode(child, matches)).find(Boolean)
}
function textContent(node) {
    if (typeof node === 'string') return node
    if (typeof node?.children === 'string') return node.children
    return children(node).map(textContent).join('')
}
function field(form, label) {
    const node = findVNode(form, node => node?.type === 'label' && textContent(node).includes(label))
    return node && findVNode(node, item => item?.type?.name === 'el-input-number')
}
const formRenderer = fixture => fixture.renderControl(node => node.tag === 'el-form')
const commonButton = fixture => fixture.renderControl(node => node.tag === 'el-button' && node.loc.source.includes("'Set selected parameters'"))
const commonEditor = fixture => fixture.renderControl(node => node.tag === 'TractionBatchParameters' && node.props.some(prop => prop.name === 'common'))

test('opening common settings from an arrival workspace edits every departure parameter and applies the draft', async t => {
    const context = batchContext()
    const parent = componentFixture(t, './TractionRouteResultsDialog.vue', {
        modelValue: true, rows: [], routes: context.routes, selectedId: '', setName: 'Set', busy: false, error: '',
        prepareBatch: async () => context,
    })
    await parent.state.initialize()
    const departure = parent.state.candidates.value.find(candidate => candidate.routeId === 'departure')
    parent.state.selectCandidates([departure]); await settle()
    parent.state.commonFields.value = ['train', 'run', 'signal', 'line']
    const open = commonButton(parent)
    assert.equal(open().props.disabled, false)
    open().props.onClick()
    assert.equal(parent.state.commonVisible.value, true)
    assert.equal(parent.state.commonWorkspace.value.settings.run.mode, 'departure')
    const common = commonEditor(parent)()
    assert.deepEqual(common.props.modes, ['departure'])
    const editor = componentFixture(t, './TractionBatchParameters.vue', common.props)
    const render = formRenderer(editor), form = render()
    assert.equal(field(form, 'Desired entry speed').props.disabled, true)
    assert.equal(field(form, 'Desired exit speed').props.disabled, false)
    assert.equal(field(form, 'Braking distance'), undefined)
    assert.equal(field(form, 'Braking range max speed'), undefined)
    field(form, 'Desired exit speed').props.onChange(75)
    field(form, 'First departure length').props.onChange(850)
    field(form, 'First departure max speed').props['onUpdate:modelValue'](95)
    field(form, 'Position step').props.onChange(2)
    field(form, 'Maximum points').props.onChange(30001)
    field(form, 'Route setting').props.onChange(25)
    field(form, 'Reaction').props.onChange(6)
    field(form, 'Release delay').props.onChange(4)
    findVNode(form, node => node?.type?.name === 'el-radio-group').props['onUpdate:modelValue']('manual')
    assert.equal(field(render(), 'Metres / drawing unit').props.disabled, false)
    field(render(), 'Metres / drawing unit').props.onChange(2.5)
    field(form, 'Default speed limit').props.onChange(110)
    const trainId = context.seed.catalog.presets[1].id
    findVNode(form, node => node?.type?.name === 'el-select').props['onUpdate:modelValue'](trainId)
    assert.equal(parent.state.jobs[departure.key].workspace.settings.run.departureSectionLengthM, 0, 'Edits remain isolated until applied')
    const apply = parent.renderControl(node => node.tag === 'el-button' && node.loc.source.includes("'Apply to selected'"))
    apply().props.onClick()
    const saved = parent.state.jobs[departure.key].workspace
    assert.equal(parent.state.commonVisible.value, false)
    assert.deepEqual(saved.settings.run, { ...defaultRunOptions('departure'), initialSpeedKmh: 0, finalSpeedKmh: 75,
        departureSectionLengthM: 850, departureSectionMaxSpeedKmh: 95, stepM: 2, maxPointCount: 30001 })
    assert.deepEqual(saved.settings.signal, { routeSettingS: 25, reactionS: 6, clearanceS: 4 })
    assert.equal(saved.settings.distanceMode, 'manual')
    assert.equal(saved.settings.metersPerUnit, 2.5)
    assert.equal(saved.settings.defaultLimit, 110)
    assert.equal(saved.catalog.selectedId, trainId)
    assert.equal(context.seed.settings.run.mode, 'arrival')
    assert.equal(context.seed.settings.run.finalSpeedKmh, 0)
    const arrival = parent.state.candidates.value.find(candidate => candidate.routeId === 'arrival')
    parent.state.selectCandidates([arrival]); await settle(); open().props.onClick()
    assert.equal(parent.state.commonWorkspace.value.settings.run.mode, 'arrival', 'Reopening uses the new selection')
    assert.equal(parent.state.commonWorkspace.value.settings.run.finalSpeedKmh, 0)
})

test('common controls follow all selected movements while preserving per-route mode', t => {
    const editor = componentFixture(t, './TractionBatchParameters.vue', {
        context: batchContext(), modelValue: workspace(), common: true, fields: ['run'], modes: ['arrival', 'departure'],
    })
    const render = formRenderer(editor), form = render()
    assert.equal(field(form, 'Desired entry speed').props.disabled, false)
    assert.equal(field(form, 'Desired exit speed').props.disabled, false)
    assert.ok(field(form, 'Braking distance'))
    assert.ok(field(form, 'Braking range max speed'))
    assert.ok(field(form, 'First departure length'))
    assert.ok(field(form, 'First departure max speed'))
})

test('choosing an explicit common movement updates applicable controls immediately', async t => {
    const editor = componentFixture(t, './TractionBatchParameters.vue', {
        context: batchContext(), modelValue: workspace(), common: true, fields: ['mode', 'run'], modes: ['arrival', 'departure'],
    })
    const render = formRenderer(editor)
    const movement = () => findVNode(render(), node => node?.type?.name === 'el-select' && node.props?.['aria-label'] === 'Batch movement')
    for (const [mode, initialDisabled, finalDisabled, braking, departure] of [
        ['departure', true, false, false, true], ['arrival', false, true, true, false],
        ['through', false, false, true, true], ['shunting', false, false, false, false],
    ]) {
        movement().props['onUpdate:modelValue'](mode); await vue.nextTick()
        const form = render()
        assert.equal(field(form, 'Desired entry speed').props.disabled, initialDisabled, mode)
        assert.equal(field(form, 'Desired exit speed').props.disabled, finalDisabled, mode)
        assert.equal(!!field(form, 'Braking distance'), braking, mode)
        assert.equal(!!field(form, 'Braking range max speed'), braking, mode)
        assert.equal(!!field(form, 'First departure length'), departure, mode)
        assert.equal(!!field(form, 'First departure max speed'), departure, mode)
    }
    editor.props.fields = ['run']; await vue.nextTick()
    assert.ok(field(render(), 'Braking distance'), 'Clearing the movement group restores the selected routes applicability')
    assert.ok(field(render(), 'First departure length'))
})

test('individual route editing keeps its own movement rules and batch busy state', async t => {
    const editor = componentFixture(t, './TractionBatchParameters.vue', {
        context: batchContext(), modelValue: workspace('departure'), common: false, modes: ['arrival', 'departure'], disabled: false,
    })
    const render = formRenderer(editor)
    assert.equal(field(render(), 'Desired entry speed').props.disabled, true)
    assert.equal(field(render(), 'Desired exit speed').props.disabled, false)
    assert.ok(field(render(), 'First departure length'))
    assert.equal(field(render(), 'Braking distance'), undefined)
    editor.props.disabled = true; await vue.nextTick()
    assert.equal(render().props.disabled, true, 'The surrounding form disables all controls during a running batch')
    assert.equal(field(render(), 'Desired exit speed').props.disabled, true)
})
