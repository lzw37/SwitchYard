import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import { baseParse, compile } from '@vue/compiler-dom'
import * as Vue from 'vue'
import axios from 'axios'
import { commitSignalTime } from './signalParameters.ts'
import { defaultRunOptions, defaultSignalParameters, defaultTrainParameters } from './tractionCalculation.ts'
import { createDefaultTrainPresetCatalog } from './trainPresets.ts'
import { TractionWorkspaceSession } from './tractionWorkspace.ts'
import { buildTractionApiRequest } from './tractionApi.ts'

// Compile the real input bindings, so restoring v-model's transient null updates
// in either editor reproduces the original invalid workspace request.
function signalInputs(component) {
    const template = parse(readFileSync(new URL(component, import.meta.url), 'utf8')).descriptor.template.content
    const inputs = []
    function visit(node) {
        if (node.tag === 'el-input-number' && node.props.some(prop => /signal\.(routeSettingS|reactionS|clearanceS)$/.test(prop.exp?.content ?? ''))) {
            const field = node.loc.source.match(/signal\.(routeSettingS|reactionS|clearanceS)/)[1]
            const { code } = compile(node.loc.source, { mode: 'function', prefixIdentifiers: true })
            const render = new Function('Vue', code)({ ...Vue, resolveComponent: () => 'el-input-number' })
            inputs.push({ field, render: context => render(context, {}).props })
        }
        for (const child of node.children ?? []) visit(child)
    }
    visit(baseParse(template))
    assert.deepEqual(inputs.map(input => input.field).sort(), ['clearanceS', 'reactionS', 'routeSettingS'])
    return inputs
}

for (const component of ['TractionMain.vue', 'TractionBatchParameters.vue']) {
    test(`${component}: incomplete time edits never reach workspace JSON; confirmed decimals and zero persist`, async t => {
        const workspace = { catalog: createDefaultTrainPresetCatalog(), settings: {
            selectedRouteId: 'R', continuationId: '', signal: defaultSignalParameters(), run: defaultRunOptions(),
            distanceMode: 'auto', metersPerUnit: 1, defaultLimit: 80,
        }, overrides: [], speedLimitPoints: [] }
        const session = new TractionWorkspaceSession({ instanceID: 'I', stationSchemeID: 'S' }, { revision: 1, ...workspace })
        const context = { signal: workspace.settings.signal, settings: workspace.settings, commitSignalTime }
        const writes = []
        const originalAdapter = axios.defaults.adapter
        t.after(() => { axios.defaults.adapter = originalAdapter })
        axios.defaults.adapter = async config => {
            const body = JSON.parse(config.data)
            assert.ok(Object.values(body.workspace.settings.signal).every(value => typeof value === 'number' && Number.isFinite(value)))
            writes.push(body.workspace.settings.signal)
            return { config, status: 200, statusText: 'OK', headers: {}, data: { ...body.workspace, revision: body.workspace.revision + 1 } }
        }
        for (const { field, render } of signalInputs(component)) {
            const before = workspace.settings.signal[field], previousWrites = writes.length
            // InputNumber emits these while clearing/retyping, before blur/Enter.
            for (const value of [null, undefined, NaN, 2, 25.5]) {
                render(context)['onUpdate:modelValue']?.(value)
                await session.save(workspace)
                assert.equal(workspace.settings.signal[field], before)
                assert.equal(writes.length, previousWrites)
            }
            assert.equal(render(context)['value-on-clear'], before, 'clearing and leaving restores the last valid value')
            for (const value of [null, undefined, NaN, Infinity, -1, 86401, '', '25.5']) {
                render(context).onChange(value)
                await session.save(workspace)
                assert.equal(writes.length, previousWrites)
            }
            for (const value of [25.5, 0]) {
                render(context).onChange(value)
                await session.save(workspace)
                assert.equal(writes.at(-1)[field], value)
                assert.equal(render(context)['model-value'], value)
                assert.equal(render(context)['value-on-clear'], value)
                const request = buildTractionApiRequest({ lengthM: 100, segments: [], joints: [] }, defaultTrainParameters(), workspace.settings.signal, defaultRunOptions())
                assert.equal(JSON.parse(JSON.stringify(request)).signal[field], value)
            }
        }
    })
}
