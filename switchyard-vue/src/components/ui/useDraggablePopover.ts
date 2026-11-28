import { computed, onScopeDispose, ref, watch, type CSSProperties, type Ref } from 'vue'

const interactiveSelector = 'button, a, input, select, textarea, label, [role="button"], [role="link"], [tabindex], [contenteditable]:not([contenteditable="false"]), [data-no-drag]'

/** Keep a floating panel inside its positioned parent, preserving its CSS default until dragged. */
export function useDraggablePopover(panelRef: Ref<HTMLElement | null>) {
    const position = ref<{ left: number; top: number } | null>(null)
    const dragging = ref(false)
    let pointerId: number | null = null
    let handle: HTMLElement | null = null
    let dragWindow: Window | null = null
    let pointerOffset = { x: 0, y: 0 }
    let observer: ResizeObserver | null = null

    const style = computed<CSSProperties>(() => position.value ? {
        left: `${position.value.left}px`, top: `${position.value.top}px`, bottom: 'auto',
    } : {})

    function geometry() {
        const panel = panelRef.value
        const parent = panel?.parentElement
        if (!panel || !parent) return null
        const panelRect = panel.getBoundingClientRect()
        const parentRect = parent.getBoundingClientRect()
        // Hidden tabs report zero sizes. Retain the last useful position until visible again.
        if (panelRect.width <= 0 || panelRect.height <= 0 || parentRect.width <= 0 || parentRect.height <= 0 ||
            parent.clientWidth <= 0 || parent.clientHeight <= 0) return null
        return {
            panelRect,
            originX: parentRect.left + parent.clientLeft - parent.scrollLeft,
            originY: parentRect.top + parent.clientTop - parent.scrollTop,
            minLeft: parent.scrollLeft,
            minTop: parent.scrollTop,
            maxLeft: parent.scrollLeft + Math.max(0, parent.clientWidth - panelRect.width),
            maxTop: parent.scrollTop + Math.max(0, parent.clientHeight - panelRect.height),
        }
    }

    function setPosition(left: number, top: number, bounds: NonNullable<ReturnType<typeof geometry>>) {
        const next = {
            left: Math.max(bounds.minLeft, Math.min(bounds.maxLeft, left)),
            top: Math.max(bounds.minTop, Math.min(bounds.maxTop, top)),
        }
        if (position.value?.left !== next.left || position.value?.top !== next.top) position.value = next
    }

    function clampPosition() {
        if (!position.value) return
        const bounds = geometry()
        if (bounds) setPosition(position.value.left, position.value.top, bounds)
    }

    const onBlur = () => stopDrag()

    function stopDrag(event?: PointerEvent) {
        if (event && event.pointerId !== pointerId) return
        const capturedHandle = handle
        const capturedPointer = pointerId
        handle = null
        pointerId = null
        dragging.value = false
        dragWindow?.removeEventListener('blur', onBlur)
        dragWindow?.removeEventListener('pointerup', stopDrag)
        dragWindow?.removeEventListener('pointercancel', stopDrag)
        dragWindow = null
        // Clear state before releasing: lostpointercapture can synchronously call stopDrag again.
        if (capturedHandle && capturedPointer !== null) {
            try {
                if (capturedHandle.hasPointerCapture(capturedPointer)) capturedHandle.releasePointerCapture(capturedPointer)
            } catch { /* The header may already have been detached. */ }
        }
    }

    function startDrag(event: PointerEvent) {
        if (event.button !== 0 || event.isPrimary === false || dragging.value) return
        const nextHandle = event.currentTarget as HTMLElement | null
        const target = event.target as Element | null
        const interactive = target?.closest?.(interactiveSelector)
        if (!nextHandle || (interactive && interactive !== nextHandle)) return
        const bounds = geometry()
        if (!bounds) return
        event.preventDefault()
        event.stopPropagation()
        pointerOffset = { x: event.clientX - bounds.panelRect.left, y: event.clientY - bounds.panelRect.top }
        setPosition(bounds.panelRect.left - bounds.originX, bounds.panelRect.top - bounds.originY, bounds)
        pointerId = event.pointerId
        handle = nextHandle
        dragging.value = true
        dragWindow = nextHandle.ownerDocument.defaultView
        dragWindow?.addEventListener('blur', onBlur)
        dragWindow?.addEventListener('pointerup', stopDrag)
        dragWindow?.addEventListener('pointercancel', stopDrag)
        try { nextHandle.setPointerCapture(event.pointerId) } catch { stopDrag() }
    }

    function moveDrag(event: PointerEvent) {
        if (!dragging.value || event.pointerId !== pointerId) return
        if ((event.buttons & 1) === 0) {
            stopDrag(event)
            return
        }
        const bounds = geometry()
        if (!bounds) return
        event.preventDefault()
        event.stopPropagation()
        setPosition(event.clientX - bounds.originX - pointerOffset.x,
            event.clientY - bounds.originY - pointerOffset.y, bounds)
    }

    function resetPosition() {
        stopDrag()
        position.value = null
    }

    const stopWatching = watch(panelRef, panel => {
        stopDrag()
        observer?.disconnect()
        observer = null
        if (!panel) return
        clampPosition()
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(clampPosition)
            observer.observe(panel)
            if (panel.parentElement) observer.observe(panel.parentElement)
        }
    }, { immediate: true, flush: 'post' })

    onScopeDispose(() => {
        stopWatching()
        stopDrag()
        observer?.disconnect()
        observer = null
    })

    return { style, dragging, startDrag, moveDrag, stopDrag, resetPosition }
}
