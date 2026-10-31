import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import { baseParse, compile } from '@vue/compiler-dom'
import * as Vue from 'vue'
import axios from 'axios'
import ts from 'typescript'
import { commitNumber } from './numberInput.ts'
import { defaultRunOptions, defaultSignalParameters } from '../traction/tractionCalculation.ts'
import { createDefaultTrainPresetCatalog } from '../traction/trainPresets.ts'
import { TractionWorkspaceSession } from '../traction/tractionWorkspace.ts'

const files = {
    '../traction/TractionMain.vue': 8,
    '../traction/TractionBatchParameters.vue': 9,
    '../traction/LineParametersDialog.vue': 4,
    '../capacity/components/OperationProcessEditor.vue': 3,
    '../capacity/components/SolverParametersForm.vue': 4,
    '../capacity/OperationPlan.vue': 5,
    '../hump/HumpHeadwayCheck.vue': 2,
    '../hump/HumpSlopeDesigner.vue': 4,
    '../hump/HumpSlopeCtrl.vue': 2,
    '../hump/Wagon.vue': 6,
    '../hump/HumpCalculationCondition.vue': 6,
    '../hump/HumpLayout.vue': 1,
    '../sketchlayout/SketchLayoutMain.vue': 4,
    '../../../SwitchYard.StationLayout/frontend/src/StationLayout.vue': 24,
}

// Exercise actual Vue bindings, including table row callbacks, without mounting
// the unrelated chart/table components. Reintroducing v-model fails these tests.
function inputs(file) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    const nodes = []
    function visit(node) {
        if (node.tag === 'el-input-number') {
            const binding = node.props.find(p => p.name === 'model' || p.arg?.content === 'model-value')
            const props = node.props.filter(p => p.name === 'model' || ['model-value', 'value-on-clear', 'change', 'update:model-value'].includes(p.arg?.content))
            const { code } = compile(`<el-input-number ${props.map(p => p.loc.source).join(' ')} />`, { mode: 'function', prefixIdentifiers: true, expressionPlugins: ['typescript'] })
            const render = new Function('Vue', code)({ ...Vue, resolveComponent: () => 'el-input-number' })
            nodes.push({ expression: binding?.exp?.content, props, render: context => render(context, {}).props })
        }
        for (const child of node.children ?? []) visit(child)
    }
    visit(baseParse(parse(source).descriptor.template.content))
    return nodes
}
function seed(context, expression, value) {
    const parts = expression.replace('[row.key]', '.track').split('.')
    let target = context
    for (const key of parts.slice(0, -1)) target = target[key] ??= {}
    target[parts.at(-1)] = value
    context.row ??= {}
    context.row.key = 'track'
}
function guardedInputs(file) {
    return inputs(file).filter(input => input.props.some(p => p.exp?.content.includes('commitNumber(') || p.exp?.content === 'updateDefault'))
}

test('optional operation times, offsets and actual coordinates still accept clearing', () => {
    for (const file of ['../capacity/OperationPlan.vue', '../capacity/CalculationParameters.vue']) {
        for (const control of inputs(file)) {
            if (!control.props.some(p => p.name === 'model')) continue
            const context = {}
            seed(context, control.expression, 15)
            control.render(context)['onUpdate:modelValue'](null)
            assert.equal(control.render(context).modelValue, null)
        }
    }
    let actualX = 10
    const coordinate = inputs('../../../SwitchYard.StationLayout/frontend/src/StationLayout.vue').find(input => input.expression === 'row.actualX ?? null')
    coordinate.render({ row: { id: 'N', actualX }, updateNodeActualX: (_id, value) => { actualX = value } }).onChange(null)
    assert.equal(actualX, null)
})

test('retarder integer parameters reject nonnumeric, partial and fractional strings before saving', () => {
    const source = parse(readFileSync(new URL('../hump/HumpLayout.vue', import.meta.url), 'utf8')).descriptor.scriptSetup.content
    const ast = ts.createSourceFile('HumpLayout.ts', source, ts.ScriptTarget.Latest, true)
    const body = ast.statements.find(node => node.name?.text === 'addRetarderParam').getText(ast)
    let warnings = 0
    const add = new Function('ElMessage', 't', ts.transpile(body, { target: ts.ScriptTarget.ESNext }) + '; return addRetarderParam')({ warning: () => warnings++ }, key => key)
    const row = { numberArray: [1, 2], _newRetarderParam: '', _showNewRetarderInput: true }
    for (const value of ['abc', '12abc', '1.5', 'Infinity', '2147483648']) {
        row._newRetarderParam = value
        add(row)
        assert.deepEqual(row.numberArray, [1, 2])
        assert.equal(row._newRetarderParam, value)
    }
    assert.equal(warnings, 5)
    row._newRetarderParam = '3'
    add(row)
    assert.deepEqual(JSON.parse(JSON.stringify(row.numberArray)), [1, 2, 3])
    row._newRetarderParam = ''
    add(row)
    assert.deepEqual(row.numberArray, [1, 2, 3])
})

test('clearing the resistance detail position disables queries instead of querying position zero', () => {
    const source = parse(readFileSync(new URL('../hump/HumpSlopeDesigner.vue', import.meta.url), 'utf8')).descriptor.scriptSetup.content
    const ast = ts.createSourceFile('HumpSlopeDesigner.ts', source, ts.ScriptTarget.Latest, true)
    const declaration = ast.statements.flatMap(node => node.declarationList?.declarations ?? []).find(node => node.name.getText(ast) === 'isResistanceDetailXValid')
    const input = Vue.ref(12.5)
    const valid = new Function('computed', 'resistanceDetailXInput', `return ${declaration.initializer.getText(ast)}`)(Vue.computed, input)
    for (const value of [null, undefined, NaN, Infinity, '', '12.5', -1]) {
        input.value = value
        assert.equal(valid.value, false)
    }
    for (const value of [0, 12.5]) {
        input.value = value
        assert.equal(valid.value, true)
    }
})
for (const [file, expected] of Object.entries(files)) {
    test(`${file}: empty or partial required numbers never mutate data or run save callbacks`, () => {
        const controls = guardedInputs(file)
        assert.equal(controls.length, expected)
        for (const control of controls) {
            let effects = 0
            const context = { commitNumber, record: () => effects++, onPositionXChange: () => effects++, updateSelectedAnnotation: () => effects++, updateSelectedAnnotationPosition: () => effects++ }
            // The library is independently packaged; exercise its own guard.
            if (file.includes('StationLayout')) {
                const source = readFileSync(new URL(file, import.meta.url), 'utf8')
                context.commitNumber = new Function(source.match(/function commitNumber\(value, apply\) \{[\s\S]*?\n\}/)[0] + '; return commitNumber')()
            }
            seed(context, control.expression, 15)
            const set = value => { seed(context, control.expression, value); effects++ }
            context.update = (_key, value) => set(value)
            context.emit = (...args) => set(args.at(-1))
            context.updateDefault = value => commitNumber(value, set)
            const fingerprint = () => JSON.stringify(context)
            const before = fingerprint()
            for (const value of [null, undefined, NaN, Infinity, -Infinity, 2, 25.5]) {
                control.render(context)['onUpdate:modelValue']?.(value)
                assert.equal(fingerprint(), before, control.expression)
            }
            assert.equal(control.render(context)['value-on-clear'], 15)
            for (const value of [null, undefined, NaN, Infinity, -Infinity, '', '25.5']) {
                control.render(context).onChange(value)
                assert.equal(fingerprint(), before, control.expression)
                assert.equal(effects, 0)
            }
            // Bounds belong to InputNumber; negative coordinates/gradients and
            // decimal/zero values must not be rejected by the shared guard.
            for (const value of [25.5, 0, -12.25]) {
                control.render(context).onChange(value)
                assert.equal(control.render(context)['model-value'], value)
                assert.equal(control.render(context)['value-on-clear'], value)
            }
        }
    })
}

for (const file of ['../traction/TractionMain.vue', '../traction/TractionBatchParameters.vue']) {
    test(`${file}: workspace autosave keeps required values and saves confirmed edits`, async t => {
        const run = { ...defaultRunOptions('through'), stops: [{ positionM: 100, dwellS: 30 }] }
        const workspace = { catalog: createDefaultTrainPresetCatalog(), settings: { selectedRouteId: 'R', continuationId: '', signal: defaultSignalParameters(), run, distanceMode: 'manual', metersPerUnit: 1, defaultLimit: 80 }, overrides: [], speedLimitPoints: [] }
        const session = new TractionWorkspaceSession({ instanceID: 'I', stationSchemeID: 'S' }, { revision: 1, ...workspace })
        const context = { commitNumber, run, stop: run.stops[0], settings: workspace.settings }
        Object.defineProperty(context, 'metersPerUnit', { get: () => workspace.settings.metersPerUnit, set: value => { workspace.settings.metersPerUnit = value } })
        const writes = []
        const originalAdapter = axios.defaults.adapter
        t.after(() => { axios.defaults.adapter = originalAdapter })
        axios.defaults.adapter = async config => {
            const body = JSON.parse(config.data)
            const { settings } = body.workspace
            for (const value of [settings.metersPerUnit, settings.defaultLimit, settings.run.initialSpeedKmh, settings.run.finalSpeedKmh, settings.run.departureSectionLengthM, settings.run.stepM, settings.run.maxPointCount, ...settings.run.stops.flatMap(stop => [stop.positionM, stop.dwellS])]) assert.equal(typeof value, 'number')
            writes.push(body.workspace)
            return { config, status: 200, statusText: 'OK', headers: {}, data: { ...body.workspace, revision: body.workspace.revision + 1 } }
        }
        for (const control of guardedInputs(file)) {
            const previous = control.render(context)['model-value']
            const previousWrites = writes.length
            for (const value of [null, undefined, NaN, 2]) {
                control.render(context)['onUpdate:modelValue']?.(value)
                await session.save(workspace)
                assert.equal(writes.length, previousWrites)
                assert.equal(control.render(context)['model-value'], previous)
            }
            control.render(context).onChange(previous + 1)
            await session.save(workspace)
            assert.equal(writes.length, previousWrites + 1)
        }
        for (const field of ['brakingDistanceM', 'brakingMaxSpeedKmh', 'departureSectionMaxSpeedKmh']) {
            const control = inputs(file).find(input => input.expression === `run.${field}`)
            control.render(context)['onUpdate:modelValue'](40)
            await session.save(workspace)
            control.render(context)['onUpdate:modelValue'](null)
            await session.save(workspace)
            assert.equal(writes.at(-1).settings.run[field], null, 'automatic values must remain clearable')
        }
    })
}
