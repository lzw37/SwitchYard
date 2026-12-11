import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'
import * as THREE from 'three'
import * as bufferStopStyles from '../../../SwitchYard.StationLayout/frontend/src/assets/stationLayoutBufferStopStyles.js'
import * as arcBounds from '../../../SwitchYard.StationLayout/frontend/src/arcBounds.js'
import { createTrackOccupancyTimeline, createTrackOccupancyHighlights } from './trackOccupancy.ts'
import { createTrackOccupancyOverlay } from './three/trackOccupancyOverlay.ts'
import { mapTrackOccupancyPaths } from './three/trackOccupancyPaths.ts'

const cells = [
    { id: 'C1', linkIDList: '["L1", "branch"]' },
    { id: 'C2', linkIDList: 'L2' },
    { id: 'C3', linkIDList: 'L3' },
]
const intervals = [
    { cellID: 'C1', startSeconds: 5, endSeconds: 20, color: '#ff0000', linkIds: ['L1', 'L2', 'L3'] },
    { cellID: 'C2', startSeconds: 15, endSeconds: 30, color: '#ff0000' },
    { cellID: 'C3', startSeconds: 25, endSeconds: 40, color: '#ff0000' },
]
const keys = map => [...map.keys()]

test('circuits on one route light and release independently at exact half-open boundaries', () => {
    const timeline = createTrackOccupancyTimeline(intervals, cells)
    for (const [time, expected] of [[4.999, []], [5, ['L1']], [15, ['L1', 'L2']],
        [20, ['L2']], [25, ['L2', 'L3']], [30, ['L3']], [40, []], [10, ['L1']]]) {
        assert.deepEqual(keys(timeline.sample(time)), expected)
    }
    assert.equal(timeline.sample(10), timeline.sample(14.999), 'Reuse state between events')
})

test('short fractional occupancies are not widened to display minimums or clamped to train time', () => {
    const timeline = createTrackOccupancyTimeline([
        { cellID: 'C2', startSeconds: -3.25, endSeconds: -3.2, color: '#00ff00' },
        { cellID: 'C3', startSeconds: 99, endSeconds: 99, color: '#00ff00' },
    ], cells)
    assert.deepEqual(keys(timeline.sample(-3.251)), [])
    assert.deepEqual(keys(timeline.sample(-3.25)), ['L2'])
    assert.deepEqual(keys(timeline.sample(-3.201)), ['L2'])
    assert.deepEqual(keys(timeline.sample(-3.2)), [])
    assert.deepEqual(keys(timeline.sample(99)), [])
})

test('concurrent routes preserve separate colors on shared links and stable 2D props', () => {
    const timeline = createTrackOccupancyTimeline([
        ...intervals,
        { cellID: 'C2', startSeconds: 18, endSeconds: 35, color: '#00ff00' },
    ], cells)
    assert.deepEqual(timeline.sample(19).get('L2'), ['#00ff00', '#ff0000'])
    const highlights = createTrackOccupancyHighlights(timeline.sample(19))
    assert.equal(createTrackOccupancyHighlights(timeline.sample(19.5), highlights), highlights)
    assert.deepEqual(highlights.map(value => [value.color, value.linkIds]), [
        ['#00ff00', ['L2']], ['#ff0000', ['L1', 'L2']],
    ])
    for (const highlight of highlights) {
        assert.equal(highlight.occupancy, true)
        assert.equal(highlight.arrowVisible, false)
        assert.deepEqual(highlight.nodeIds, [])
        assert.deepEqual(highlight.arrowNodeIds, [])
    }
    assert.deepEqual(createTrackOccupancyHighlights(timeline.sample(40), highlights), [])
})

test('3D turnout ribbons split circuit ownership and update each half independently', () => {
    const points = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 0), new THREE.Vector3(20, 0, 0)]
    const paths = mapTrackOccupancyPaths([{ id: 'curve', points }], new Map([
        ['curve', { linkIds: ['L1', 'L2'], points }],
    ]))
    assert.deepEqual(paths.map(path => path.linkId), ['L1', 'L2'])
    assert.equal(paths[0].points.at(-1).x, paths[1].points[0].x)
    const overlay = createTrackOccupancyOverlay(paths, 1)
    const timeline = createTrackOccupancyTimeline(intervals, cells)
    for (const [time, visible] of [[5, ['L1']], [15, ['L1', 'L2']], [20, ['L2']], [30, []], [10, ['L1']]]) {
        overlay.update(timeline.sample(time))
        assert.deepEqual(overlay.group.children.filter(mesh => mesh.visible).map(mesh => mesh.userData.linkId), visible)
    }
    const materials = new Set()
    for (const mesh of overlay.group.children) { mesh.geometry.dispose(); materials.add(mesh.material) }
    for (const material of materials) material.dispose()
})

test('route-specific 3D turnout halves never borrow another same-color route occupation', () => {
    const first = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 0), new THREE.Vector3(20, 0, 0)]
    const branch = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 10), new THREE.Vector3(20, 0, 20)]
    const paths = mapTrackOccupancyPaths([{ id: 'turn', points: first }, { id: 'branchTurn', points: branch }], new Map([
        ['turn', { linkIds: ['L1', 'L2'], points: first }],
        ['branchTurn', { linkIds: ['L1', 'branch'], points: branch }],
    ]))
    const overlay = createTrackOccupancyOverlay(paths, 1)
    const timeline = createTrackOccupancyTimeline([
        { cellID: 'C1', startSeconds: 0, endSeconds: 10, color: '#ff0000', linkIds: ['L1', 'L2'] },
        { cellID: 'C2', startSeconds: 10, endSeconds: 30, color: '#ff0000', linkIds: ['L1', 'L2'] },
        { cellID: 'C1', startSeconds: 10, endSeconds: 30, color: '#ff0000', linkIds: ['L1', 'branch'] },
        { cellID: 'C1', startSeconds: 20, endSeconds: 30, color: '#ff0000', linkIds: ['L1', 'L2'] },
    ], cells.map(cell => cell.id === 'C1' ? { ...cell, linkIDList: 'L1' } : cell))
    const visible = time => {
        overlay.update(timeline.sample(time), timeline.sampleHighlights(time))
        return overlay.group.children.filter(mesh => mesh.visible).map(mesh => `${mesh.userData.pathId}:${mesh.userData.linkId}`).sort()
    }
    assert.deepEqual(visible(5), ['turn:L1'], 'Only the planned turn may receive the shared first Link light')
    assert.deepEqual(visible(15), ['branchTurn:L1', 'turn:L2'], 'L1 occupation on the branch route cannot light the main turn')
    assert.deepEqual(visible(25), ['branchTurn:L1', 'turn:L1', 'turn:L2'])
    assert.equal(timeline.sampleHighlights(25), timeline.sampleHighlights(26))
    assert.deepEqual(visible(30), [])
    const materials = new Set()
    for (const mesh of overlay.group.children) { mesh.geometry.dispose(); materials.add(mesh.material) }
    for (const material of materials) material.dispose()
})

test('3D animation samples train positions and circuit lights from the same frame clock', () => {
    const source = parse(readFileSync(new URL('./StationLayout3D.vue', import.meta.url), 'utf8')).descriptor.scriptSetup.content
    const ast = ts.createSourceFile('StationLayout3D.ts', source, ts.ScriptTarget.Latest, true)
    const code = ast.statements.filter(node => ts.isFunctionDeclaration(node)
        && ['rafTick', 'updateTrackOccupancy'].includes(node.name?.text)).map(node => node.getText(ast)).join('\n')
    let clock = 5
    const trains = [], lights = []
    const bindings = {
        rafId: null, isDisposed: false, renderer: {}, isPlaying: { value: true },
        props: { getPlaybackSeconds: () => clock },
        // The reactive UI clock intentionally lags behind the animation frame.
        playheadSeconds: { value: 0 }, showTrackOccupancy: { value: true },
        trackOccupancyTimeline: { value: createTrackOccupancyTimeline(intervals, cells) },
        trackOccupancyOverlay: { group: {}, update: state => lights.push(keys(state)) },
        lastTrackOccupancyState: null,
        updateTrainObjects: seconds => trains.push(seconds), renderOnce() {}, ensureRafLoop() {},
    }
    const tick = new Function(...Object.keys(bindings),
        ts.transpile(code, { target: ts.ScriptTarget.ESNext }) + '; return rafTick')(...Object.values(bindings))
    for (clock of [5, 15, 20, 40]) tick()
    assert.deepEqual(trains, [5, 15, 20, 40])
    assert.deepEqual(lights, [['L1'], ['L1', 'L2'], ['L2'], []])
})

// Exercise the real shared editor's computed geometry and compiled SVG template.
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
function evaluate(source, require = () => { throw new Error('Unexpected import') }) {
    const exports = {}
    runInNewContext(ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText, {
        exports, require, console,
        window: { addEventListener() {}, removeEventListener() {} },
        document: { createElement: () => ({ getContext: () => ({ measureText: text => ({ width: text.length * 8 }) }) }) },
    })
    return exports
}
const shared = '../../../SwitchYard.StationLayout/frontend/src/'
const layoutRotation = evaluate(read(shared + 'layoutRotation.ts'), name => {
    assert.equal(name, './arcBounds.js')
    return arcBounds
})
const messages = evaluate(read(shared + 'messages.ts'))
const layoutJson = evaluate(read(shared + 'layoutJson.ts'))
const signalStyles = evaluate(read(shared + 'assets/stationLayoutSignalStyles.js')
    .replace(/import\.meta\.glob\([\s\S]*?\}\)/g, '({})'))
const { descriptor } = parse(read(shared + 'components/StationLayoutEditor.vue'))
const compiled = compileScript(descriptor, { id: 'occupancy-highlights' })
const component = evaluate(compiled.content, name => {
    if (name === 'vue') return { ...vue, onMounted() {}, onBeforeUnmount() {} }
    if (name === '../messages') return messages
    if (name === '../layoutJson') return layoutJson
    if (name === '../arcBounds') return arcBounds
    if (name === '../layoutRotation') return layoutRotation
    if (name === '../layoutClipboard') return evaluate(read(shared + 'layoutClipboard.ts'), dependency => {
        if (dependency === './layoutRotation') return layoutRotation
        if (dependency === './arcBounds.js') return arcBounds
        if (dependency === './layoutJson') return layoutJson
        throw new Error(`Unexpected clipboard import: ${dependency}`)
    })
    if (name === '../assets/stationLayoutSignalStyles') return signalStyles
    if (name === '../assets/stationLayoutBufferStopStyles') return bufferStopStyles
    throw new Error(`Unexpected import: ${name}`)
}).default
const template = compileTemplate({ source: descriptor.template.content, filename: 'StationLayoutEditor.vue',
    id: 'occupancy-highlights', compilerOptions: { bindingMetadata: compiled.bindings } })
assert.deepEqual(template.errors, [])
const render = evaluate(template.code, () => vue).render
function nodesWithClass(node, className) {
    if (!node || typeof node !== 'object') return []
    return [
        ...(String(node.props?.class || '').split(' ').includes(className) ? [node] : []),
        ...(Array.isArray(node.children) ? node.children.flatMap(child => nodesWithClass(child, className)) : []),
    ]
}

test('2D editor draws only occupied links and turnout halves without nodes or whole-route arrows', t => {
    const defaults = Object.fromEntries(Object.entries(component.props).map(([key, spec]) => [
        key, typeof spec.default === 'function' && spec.type !== Function ? spec.default() : spec.default,
    ]))
    const props = vue.reactive({ ...defaults, readonly: true })
    const scope = vue.effectScope()
    t.after(() => scope.stop())
    const state = scope.run(() => component.setup(props, { expose() {}, emit() {} }))
    state.loadDataFromJson({
        tracks: [
            { id: 'L1', x1: 0, y1: 0, x2: 100, y2: 0, fromNodeID: 'A', toNodeID: 'B' },
            { id: 'L2', x1: 100, y1: 0, x2: 100, y2: 100, fromNodeID: 'B', toNodeID: 'C' },
            { id: 'L3', x1: 300, y1: 0, x2: 400, y2: 0, fromNodeID: 'D', toNodeID: 'E' },
            { id: 'branch', x1: 100, y1: 0, x2: 100, y2: -100, fromNodeID: 'B', toNodeID: 'F' },
        ],
        nodes: [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 100, y: 0 }, { id: 'C', x: 100, y: 100 },
            { id: 'D', x: 300, y: 0 }, { id: 'E', x: 400, y: 0 }, { id: 'F', x: 100, y: -100 }],
        curves: [{ id: 'turn', nodeID: 'B', tangentLinkID1: 'L1', tangentLinkID2: 'L2', radius: 20,
            start: { x: 80, y: 0 }, end: { x: 100, y: 20 }, center: { x: 80, y: 20 }, sweepFlag: 1, largeArcFlag: 0 },
            { id: 'branchTurn', nodeID: 'B', tangentLinkID1: 'L1', tangentLinkID2: 'branch', radius: 20,
                start: { x: 80, y: 0 }, end: { x: 100, y: -20 }, center: { x: 80, y: -20 }, sweepFlag: 0, largeArcFlag: 0 }],
        cells: [], annotations: [],
    })
    for (const [linkIds, expectedHalves] of [[['L1'], ['start']], [['L2'], ['end']],
        [['L1', 'L2'], [null]], [['L1', 'L3'], ['start']], [[], []]]) {
        props.highlightedRoutes = createTrackOccupancyHighlights(new Map(linkIds.map(id => [id, ['#ff0000']])), [], ['L1', 'L2', 'L3'])
        const views = state.highlightedRouteViews.value
        assert.deepEqual(Array.from(views.flatMap(view => view.curves.map(curve => curve.occupancyHalf))), expectedHalves)
        assert.ok(views.flatMap(view => view.curves).every(curve => curve.id === 'turn'), 'Unplanned turnout branches must remain dark')
        assert.deepEqual(Array.from(views.flatMap(view => view.segments.map(segment => segment.line.id))).sort(), linkIds)
        const tree = render({}, [], props, vue.proxyRefs(state), {}, {})
        const curves = nodesWithClass(tree, 'route-highlight-curve')
        assert.equal(curves.length, expectedHalves.length)
        curves.forEach((curve, index) => {
            assert.equal(curve.props.pathLength, expectedHalves[index] ? 2 : undefined)
            assert.equal(curve.props['stroke-dasharray'], expectedHalves[index] ? '1 1' : undefined)
            assert.equal(curve.props['stroke-dashoffset'], expectedHalves[index] === 'end' ? -1 : undefined)
        })
        assert.equal(nodesWithClass(tree, 'route-highlight-node').length, 0)
        assert.equal(nodesWithClass(tree, 'route-highlight-arrow').length, 0)
    }

    const simultaneous = createTrackOccupancyTimeline([
        { cellID: 'C2', startSeconds: 0, endSeconds: 20, color: '#ff0000', linkIds: ['L1', 'L2'] },
        { cellID: 'C1', startSeconds: 0, endSeconds: 20, color: '#ff0000', linkIds: ['L1', 'branch'] },
        { cellID: 'C1', startSeconds: 10, endSeconds: 20, color: '#ff0000', linkIds: ['L1', 'L2'] },
    ], cells.map(cell => cell.id === 'C1' ? { ...cell, linkIDList: 'L1' } : cell))
    props.highlightedRoutes = simultaneous.sampleHighlights(5)
    assert.deepEqual(Array.from(state.highlightedRouteViews.value.flatMap(view => view.curves.map(curve => `${curve.id}:${curve.occupancyHalf}`))).sort(),
        ['branchTurn:start', 'turn:end'], 'Concurrent same-color routes retain their own active circuit halves')
    props.highlightedRoutes = simultaneous.sampleHighlights(15)
    assert.deepEqual(Array.from(state.highlightedRouteViews.value.flatMap(view => view.curves.map(curve => `${curve.id}:${curve.occupancyHalf}`))).sort(),
        ['branchTurn:start', 'turn:null'])

    props.highlightedRoutes = [{ key: 'normal-route', color: '#00ff00', nodeIds: ['A', 'B', 'C'],
        linkIds: ['L1', 'L2'], arrowNodeIds: ['A', 'B', 'C'], arrowVisible: true }]
    const normal = render({}, [], props, vue.proxyRefs(state), {}, {})
    assert.equal(nodesWithClass(normal, 'route-highlight-curve').length, 1)
    assert.equal(nodesWithClass(normal, 'route-highlight-curve')[0].props['stroke-dasharray'], undefined)
    assert.equal(nodesWithClass(normal, 'route-highlight-node').length, 3)
    assert.equal(nodesWithClass(normal, 'route-highlight-arrow').length, 1)
})

test('switch markers use exact equipment IDs and only appear when the caller enables the layer', t => {
    const defaults = Object.fromEntries(Object.entries(component.props).map(([key, spec]) => [
        key, typeof spec.default === 'function' && spec.type !== Function ? spec.default() : spec.default,
    ]))
    const props = vue.reactive({ ...defaults, readonly: true })
    const scope = vue.effectScope()
    t.after(() => scope.stop())
    const state = scope.run(() => component.setup(props, { expose() {}, emit() {} }))
    state.loadDataFromJson({ switches: [
        { id: 'S1', position: { x: 10, y: 12 }, branchVectorList: [] },
        { id: 'S2', position: { x: 80, y: 35 }, branchVectorList: [] },
    ] })
    const draw = () => nodesWithClass(render({}, [], props, vue.proxyRefs(state), {}, {}), 'switch-marker')
    assert.equal(draw().length, 0)
    props.switchMarkers = new Map([['S2', { color: '#f25b4f', label: 'S2 · 100%', selected: true }]])
    const [marker] = draw()
    assert.equal(draw().length, 1)
    assert.equal(marker.props.fill, '#f25b4f')
    assert.equal(marker.children[0].children, 'S2 · 100%')
    assert.equal(marker.props.r, 7)
    props.switchMarkers = null
    assert.equal(draw().length, 0)
})
