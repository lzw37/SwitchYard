import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, shallowRef } from 'vue'
import { useDraggablePopover } from './useDraggablePopover.ts'

function fixture(t) {
    const observers = []
    const originalObserver = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
        constructor(callback) { this.callback = callback; this.targets = []; this.disconnected = false; observers.push(this) }
        observe(target) { this.targets.push(target) }
        disconnect() { this.disconnected = true }
        fire() { this.callback() }
    }
    t.after(() => {
        if (originalObserver === undefined) delete globalThis.ResizeObserver
        else globalThis.ResizeObserver = originalObserver
    })
    const listeners = new Map()
    const window = {
        addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
        removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
        fire(type, event) { for (const fn of [...listeners.get(type) || []]) fn(event) },
    }
    const parent = {
        clientLeft: 2, clientTop: 3, clientWidth: 800, clientHeight: 600, scrollLeft: 0, scrollTop: 0,
        rect: { left: 100, top: 50, width: 804, height: 606 },
        getBoundingClientRect() { return this.rect },
    }
    const panel = {
        parentElement: parent, width: 200, height: 150, defaultLeft: 14, defaultTop: 436,
        getBoundingClientRect() {
            return { width: this.width, height: this.height,
                left: parent.rect.left + parent.clientLeft - parent.scrollLeft + Number.parseFloat(api.style.value.left ?? this.defaultLeft),
                top: parent.rect.top + parent.clientTop - parent.scrollTop + Number.parseFloat(api.style.value.top ?? this.defaultTop) }
        },
    }
    const captures = new Set(), releases = []
    const header = {
        ownerDocument: { defaultView: window },
        setPointerCapture(id) { captures.add(id) },
        hasPointerCapture(id) { return captures.has(id) },
        releasePointerCapture(id) { captures.delete(id); releases.push(id) },
    }
    const panelRef = shallowRef(null), scope = effectScope()
    const api = scope.run(() => useDraggablePopover(panelRef))
    t.after(() => scope.stop())
    panelRef.value = panel
    const event = (overrides = {}) => ({
        pointerId: 1, button: 0, buttons: 1, isPrimary: true, clientX: 126, clientY: 499,
        currentTarget: header, target: { closest: () => null },
        preventDefault() {}, stopPropagation() {}, ...overrides,
    })
    return { api, parent, panel, panelRef, scope, header, event, observers, captures, releases, window, listeners }
}

test('preserves the CSS default, drags without a jump, and clamps against the parent inner edges', async t => {
    const f = fixture(t); await nextTick()
    assert.deepEqual(f.api.style.value, {})
    assert.deepEqual(f.observers[0].targets, [f.panel, f.parent])
    f.api.startDrag(f.event())
    assert.deepEqual(f.api.style.value, { left: '14px', top: '436px', bottom: 'auto' })
    assert.equal(f.api.dragging.value, true)
    assert.deepEqual([...f.captures], [1])
    f.api.moveDrag(f.event({ clientX: 226, clientY: 399 }))
    assert.deepEqual(f.api.style.value, { left: '114px', top: '336px', bottom: 'auto' })
    f.api.moveDrag(f.event({ clientX: 5000, clientY: 5000 }))
    assert.deepEqual(f.api.style.value, { left: '600px', top: '450px', bottom: 'auto' })
    f.api.moveDrag(f.event({ clientX: -100, clientY: -100 }))
    assert.deepEqual(f.api.style.value, { left: '0px', top: '0px', bottom: 'auto' })
    f.api.stopDrag(f.event())
    assert.equal(f.api.dragging.value, false)
    assert.deepEqual(f.releases, [1])
    assert.deepEqual(f.api.style.value, { left: '0px', top: '0px', bottom: 'auto' })
})

test('ignores interactive descendants, non-left buttons, and another pointer', async t => {
    const f = fixture(t); await nextTick()
    f.api.startDrag(f.event({ target: { closest: () => ({ tagName: 'BUTTON' }) } }))
    f.api.startDrag(f.event({ button: 2 }))
    f.api.startDrag(f.event({ isPrimary: false }))
    assert.deepEqual(f.api.style.value, {})
    assert.equal(f.api.dragging.value, false)
    f.api.startDrag(f.event())
    f.api.moveDrag(f.event({ pointerId: 2, clientX: 800 }))
    f.api.stopDrag(f.event({ pointerId: 2 }))
    assert.equal(f.api.dragging.value, true)
    assert.equal(f.api.style.value.left, '14px')
    f.api.moveDrag(f.event({ buttons: 0 }))
    assert.equal(f.api.dragging.value, false)
    assert.deepEqual(f.releases, [1])
})

test('resizes clamp a saved position, hidden zero sizes retain it, and oversize panels keep the header reachable', async t => {
    const f = fixture(t); await nextTick()
    f.api.startDrag(f.event())
    f.api.moveDrag(f.event({ clientX: 5000, clientY: 5000 }))
    f.api.stopDrag()
    f.parent.clientWidth = 500; f.parent.clientHeight = 400
    f.observers[0].fire()
    assert.deepEqual(f.api.style.value, { left: '300px', top: '250px', bottom: 'auto' })
    f.panel.width = 0; f.panel.height = 0
    f.parent.clientWidth = 0; f.parent.clientHeight = 0
    f.observers[0].fire()
    assert.deepEqual(f.api.style.value, { left: '300px', top: '250px', bottom: 'auto' })
    f.panel.width = 200; f.panel.height = 150
    f.parent.clientWidth = 120; f.parent.clientHeight = 100
    f.observers[0].fire()
    assert.deepEqual(f.api.style.value, { left: '0px', top: '0px', bottom: 'auto' })
})

test('scroll offsets use the visible parent bounds and panel growth reclamps position', async t => {
    const f = fixture(t); await nextTick()
    f.parent.scrollLeft = 30; f.parent.scrollTop = 40
    f.panel.defaultLeft = 50; f.panel.defaultTop = 100
    f.api.startDrag(f.event({ clientX: 132, clientY: 123 }))
    f.api.moveDrag(f.event({ clientX: 5000, clientY: 5000 }))
    assert.deepEqual(f.api.style.value, { left: '630px', top: '490px', bottom: 'auto' })
    f.panel.width = 400; f.panel.height = 300
    f.observers[0].fire()
    assert.deepEqual(f.api.style.value, { left: '430px', top: '340px', bottom: 'auto' })
    f.api.moveDrag(f.event({ clientX: -100, clientY: -100 }))
    assert.deepEqual(f.api.style.value, { left: '30px', top: '40px', bottom: 'auto' })
})

test('blur and cancellation release pointer capture and all temporary window listeners', async t => {
    const f = fixture(t); await nextTick()
    for (const cause of ['blur', 'pointercancel', 'pointerup']) {
        f.api.startDrag(f.event())
        f.window.fire(cause, f.event())
        assert.equal(f.api.dragging.value, false, cause)
        assert.equal(f.captures.size, 0, cause)
        assert.equal([...f.listeners.values()].every(handlers => handlers.size === 0), true, cause)
    }
    assert.deepEqual(f.releases, [1, 1, 1])
})

test('closing and remounting release resources, preserve and reclamp position, and scope disposal cleans up', async t => {
    const f = fixture(t); await nextTick()
    f.api.startDrag(f.event())
    f.api.moveDrag(f.event({ clientX: 5000, clientY: 5000 }))
    f.panelRef.value = null; await nextTick()
    assert.equal(f.observers[0].disconnected, true)
    assert.equal(f.captures.size, 0)
    assert.equal(f.api.dragging.value, false)
    f.parent.clientWidth = 450; f.parent.clientHeight = 300
    f.panelRef.value = f.panel; await nextTick()
    assert.deepEqual(f.api.style.value, { left: '250px', top: '150px', bottom: 'auto' })
    assert.equal(f.observers.length, 2)
    assert.deepEqual(f.observers[1].targets, [f.panel, f.parent])
    f.api.startDrag(f.event())
    f.scope.stop()
    assert.equal(f.observers[1].disconnected, true)
    assert.equal(f.captures.size, 0)
    assert.equal([...f.listeners.values()].every(handlers => handlers.size === 0), true)
})

test('reset restores the CSS default and pointer capture failure never leaves a drag active', async t => {
    const f = fixture(t); await nextTick()
    f.api.startDrag(f.event())
    f.api.resetPosition()
    assert.deepEqual(f.api.style.value, {})
    assert.equal(f.api.dragging.value, false)
    f.observers[0].fire()
    assert.deepEqual(f.api.style.value, {})
    f.header.setPointerCapture = () => { throw new Error('detached') }
    f.api.startDrag(f.event())
    assert.equal(f.api.dragging.value, false)
    assert.equal([...f.listeners.values()].every(handlers => handlers.size === 0), true)
})
