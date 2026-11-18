import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse, compileScript } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'
import * as windowGeometry from './stationRoutePreviewWindow.ts'
import * as routePreview from './stationRoutePreview.ts'
import * as routeColors from '../routeColors.ts'

const { constrainPreviewWindow: constrain, transformPreviewWindow: transform, previewWindowHandles } = windowGeometry
const screen = { width: 1600, height: 1000 }
const initial = { left: 500, top: 300, width: 700, height: 460 }
const plain = value => JSON.parse(JSON.stringify(value))

test('拖动标题栏只移动窗口；四个方向均保持标题栏和窗口边缘可见', () => {
    assert.deepEqual(transform(initial, 'move', -200, -100, screen), { ...initial, left: 300, top: 200 })
    assert.deepEqual(transform(initial, 'move', -10000, -10000, screen), { ...initial, left: 8, top: 8 })
    assert.deepEqual(transform(initial, 'move', 10000, 10000, screen), { ...initial, left: 892, top: 532 })
    assert.deepEqual(initial, { left: 500, top: 300, width: 700, height: 460 })
})

test('四边和四角调整大小时固定对边，移动上边和左边也同步改变窗口位置', () => {
    for (const handle of previewWindowHandles) {
        const result = transform(initial, handle, 50, 40, screen)
        assert.equal(result.left, initial.left + (handle.includes('w') ? 50 : 0))
        assert.equal(result.top, initial.top + (handle.includes('n') ? 40 : 0))
        assert.equal(result.left + result.width, initial.left + initial.width + (handle.includes('e') ? 50 : 0))
        assert.equal(result.top + result.height, initial.top + initial.height + (handle.includes('s') ? 40 : 0))
    }
})

test('调整大小有最小尺寸和屏幕边界；浏览器变小时窗口不会丢在屏幕外', () => {
    assert.equal(transform(initial, 'e', -10000, 0, screen).width, 360)
    assert.equal(transform(initial, 'w', 10000, 0, screen).width, 360)
    assert.equal(transform(initial, 'n', 0, 10000, screen).height, 260)
    assert.equal(transform(initial, 's', 0, -10000, screen).height, 260)
    for (const viewport of [screen, { width: 540, height: 800 }, { width: 280, height: 220 }]) {
        for (const handle of [...previewWindowHandles, 'move']) {
            for (const delta of [-10000, 10000]) {
                const rect = transform(initial, handle, delta, delta, viewport)
                assert(rect.left >= 8 && rect.top >= 8)
                assert(rect.left + rect.width <= viewport.width - 8)
                assert(rect.top + rect.height <= viewport.height - 8)
                assert(rect.width >= Math.min(360, viewport.width - 16))
                assert(rect.height >= Math.min(260, viewport.height - 16))
            }
        }
        const resized = constrain({ left: 1500, top: 900, width: 900, height: 700 }, viewport)
        assert(resized.left + resized.width <= viewport.width - 8 && resized.top + resized.height <= viewport.height - 8)
    }
})

function target() {
    const listeners = new Map(), captures = new Set()
    return {
        innerWidth: 1600, innerHeight: 1000,
        addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
        removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
        setPointerCapture(id) { captures.add(id) }, hasPointerCapture(id) { return captures.has(id) }, releasePointerCapture(id) { captures.delete(id) },
        closest() { return null },
        listenerCount() { return [...listeners.values()].reduce((sum, set) => sum + set.size, 0) },
    }
}

function componentFixture(t, overrides = {}) {
    const mounted = [], unmount = [], frames = new Map(), browser = target()
    let frameID = 0, resizeCallback, disconnected = false, requests = 0
    const emitted = [], loadedDocuments = []
    const { descriptor } = parse(readFileSync(new URL('./StationRoutePreview.vue', import.meta.url), 'utf8'))
    const compiled = compileScript(descriptor, { id: 'route-preview-window-test' })
    const code = ts.transpileModule(compiled.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const exports = {}
    runInNewContext(code, {
        exports, window: browser,
        requestAnimationFrame(fn) { frames.set(++frameID, fn); return frameID }, cancelAnimationFrame(id) { frames.delete(id) },
        ResizeObserver: class { constructor(fn) { resizeCallback = fn } observe() {} disconnect() { disconnected = true } },
        require(name) {
            if (name === 'vue') return { ...vue, onMounted(fn) { mounted.push(fn) }, onBeforeUnmount(fn) { unmount.push(fn) } }
            if (name === 'vue-i18n') return { useI18n: () => ({ t: value => value }) }
            if (name === '@/utils/axios') return { default: { post: () => { requests++; return new Promise(() => {}) } } }
            if (name === './stationRoutePreview') return routePreview
            if (name === '../routeColors') return routeColors
            if (name === './stationRoutePreviewWindow') return windowGeometry
            if (name === './stationPlanView') return { stationPlanTimeLabel: String }
            if (name === '@element-plus/icons-vue') return {}
            if (name.endsWith('.vue')) return { default: {} }
            throw Error(`Unexpected import ${name}`)
        },
    })
    const scope = vue.effectScope()
    const props = vue.reactive({ instanceId: 'demo', stationSchemeId: 'scheme', selectionMode: 'trains', selectedTrainIds: [], trains: [], movements: [], routes: [], cells: [], selectedRouteIds: [], layoutPending: false, layoutFailed: false, ...overrides })
    const state = scope.run(() => exports.default.setup(props, { expose() {}, emit(...args) { emitted.push(args) } }))
    state.panel.value = { getBoundingClientRect: () => initial }
    state.viewport.value = {}
    let fits = 0, zoomCallback
    state.editor.value = { freeZoomActive: false, loadDataFromJson(document) { loadedDocuments.push(document) }, fitFullView(viewport, apply) { fits++; this.freeZoomActive = false; apply(.5) },
        toggleFreeZoom(viewport, apply) { zoomCallback = apply; this.freeZoomActive = !this.freeZoomActive; return this.freeZoomActive } }
    mounted.forEach(fn => fn())
    const flush = () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn() } }
    const pointerTarget = target()
    const pointer = (x, y) => ({ button: 0, pointerId: 1, clientX: x, clientY: y, target: pointerTarget, currentTarget: pointerTarget, preventDefault() {}, stopPropagation() {} })
    t.after(() => {
        unmount.forEach(fn => fn()); scope.stop()
        assert.equal(browser.listenerCount(), 0)
        assert.equal(frames.size, 0)
        assert(disconnected)
    })
    return { state, props, browser, emitted, loadedDocuments, requests: () => requests, flush, pointer, resize: () => resizeCallback(), fits: () => fits,
        completeZoom() { zoomCallback(2, 3); state.editor.value.freeZoomActive = false } }
}

test('牵引计算浮窗复用工作区站场数据，刷新同步新图，重试交给工作区且不重复请求站场', async t => {
    const f = componentFixture(t, { selectionMode: 'routes', selectedRouteIds: ['R1'], routes: [{ id: 'R1', linkIDs: ['L1'] }], layoutDocument: { tracks: [{ id: 'L1' }] } })
    await new Promise(setImmediate)
    assert.equal(f.requests(), 0)
    assert.equal(f.loadedDocuments.length, 1)
    assert.equal(f.state.preview.value.highlights[0].key, 'route:R1')
    f.props.layoutDocument = { tracks: [{ id: 'new' }] }
    await new Promise(setImmediate)
    assert.equal(f.loadedDocuments.length, 2)
    assert.equal(f.loadedDocuments[1].tracks[0].id, 'new')
    assert.equal(f.requests(), 0)
    f.state.retryLayout()
    assert.deepEqual(plain(f.emitted), [['reload-layout']])
    f.props.layoutPending = true
    assert.equal(f.state.busy.value, true)
})

test('框选结束后图例或滚动条触发尺寸变化不会覆盖手动缩放，点击自适应才恢复自动适应', t => {
    const f = componentFixture(t)
    f.resize() // A pending fit also must not undo a newly armed box zoom.
    f.state.toggleFreeZoom(); f.completeZoom(); f.flush()
    f.resize(); f.flush()
    assert.deepEqual([f.state.scaleX.value, f.state.scaleY.value], [2, 3])
    assert.equal(f.fits(), 0)
    f.state.fitLayout()
    f.resize(); f.flush()
    assert.equal(f.fits(), 2)
    assert.deepEqual([f.state.scaleX.value, f.state.scaleY.value], [.5, .5])
})

test('窗口移动与缩放独立于站场图缩放；Esc/指针取消恢复操作前位置并清理捕获', t => {
    const f = componentFixture(t)
    f.state.toggleFreeZoom(); f.completeZoom()
    f.state.startWindowGesture(f.pointer(550, 330), 'move')
    f.state.moveWindowGesture(f.pointer(250, 130))
    assert.deepEqual(plain(f.state.windowRect.value), { ...initial, left: 200, top: 100 })
    f.state.handleWindowEscape({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    assert.deepEqual(plain(f.state.windowRect.value), initial)
    assert.equal(f.state.windowGesture.value, null)
    f.state.startWindowGesture(f.pointer(500, 300), 'nw')
    f.state.moveWindowGesture(f.pointer(450, 250))
    f.state.endWindowGesture(f.pointer(450, 250))
    assert.deepEqual(plain(f.state.windowRect.value), { left: 450, top: 250, width: 750, height: 510 })
    f.resize(); f.flush()
    assert.deepEqual([f.state.scaleX.value, f.state.scaleY.value], [2, 3])
    assert.equal(f.fits(), 0)
})

test('窗口按钮不会启动拖动，组件销毁会结束进行中的调整并清理监听和适应帧', t => {
    const f = componentFixture(t), event = f.pointer(500, 300)
    f.state.startWindowGesture({ ...event, target: { closest: () => ({}) } }, 'move')
    assert.equal(f.state.windowGesture.value, null)
    f.state.startWindowGesture(event, 'se')
    f.resize()
    assert(f.state.windowGesture.value)
    assert(f.browser.listenerCount() > 1)
})

test('共享站场图的手动缩放通知关闭自动适应，排队的尺寸适应不会覆盖双向绑定的新比例', t => {
    const f = componentFixture(t)
    f.resize()
    f.state.disableAutoFit()
    f.state.scaleX.value = 2
    f.state.scaleY.value = 3
    f.flush()
    assert.equal(f.fits(), 0)
    assert.deepEqual([f.state.scaleX.value, f.state.scaleY.value], [2, 3])
})
