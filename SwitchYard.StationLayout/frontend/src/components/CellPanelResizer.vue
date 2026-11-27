<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{
    panel: HTMLElement | null
    active: boolean
    label: string
    hint: string
}>()
const preferredWidth = defineModel<number | null>({ default: null })
const divider = ref<HTMLElement | null>(null)
const dragging = ref(false)
const workspaceWidth = ref(0)
const maxWidth = ref(880)
const minWidth = computed(() => Math.min(340, maxWidth.value))
const width = computed(() => Math.round(Math.min(maxWidth.value, Math.max(minWidth.value,
    preferredWidth.value ?? Math.min(880, Math.max(340, workspaceWidth.value * 0.45))))))
let resizeObserver: ResizeObserver | null = null
let mutationObserver: MutationObserver | null = null
let observedPanel: HTMLElement | null = null
let pointerTarget: HTMLElement | null = null
let pointerID: number | null = null
let startX = 0, startWidth = 0
let previousCursor = '', previousSelection = ''

function measure() {
    const panel = props.panel, workspace = panel?.parentElement
    if (!panel || !workspace || workspace.clientWidth <= 0) return
    workspaceWidth.value = workspace.clientWidth
    const otherPanelsWidth = Array.from(workspace.children)
        .filter(element => element !== panel && element.tagName === 'ASIDE')
        .reduce((total, element) => total + element.getBoundingClientRect().width, 0)
    const available = Math.max(0, workspace.clientWidth - otherPanelsWidth - (divider.value?.offsetWidth ?? 8))
    // Keep some drawing space even when several side panels are open.
    maxWidth.value = Math.floor(available - Math.min(240, available * 0.35))
}

function observeSizes() {
    const workspace = props.panel?.parentElement
    resizeObserver?.disconnect()
    if (!workspace) return
    resizeObserver?.observe(workspace)
    for (const child of workspace.children) resizeObserver?.observe(child)
    measure()
}

function disconnect() {
    resizeObserver?.disconnect()
    mutationObserver?.disconnect()
    window.removeEventListener('resize', measure)
    observedPanel?.style.removeProperty('--cell-panel-width')
    observedPanel = null
}

watch(() => props.panel, panel => {
    stopResize()
    disconnect()
    if (!panel?.parentElement) return
    observedPanel = panel
    resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    mutationObserver = new MutationObserver(observeSizes)
    mutationObserver.observe(panel.parentElement, { childList: true })
    window.addEventListener('resize', measure)
    observeSizes()
}, { immediate: true, flush: 'post' })

// Own only the sizing variable; the parent keeps its responsive layout styles.
watch([width, () => props.panel], ([value, panel]) => {
    panel?.style.setProperty('--cell-panel-width', `${value}px`)
}, { immediate: true, flush: 'post' })

function updateWidth(value: number) {
    preferredWidth.value = Math.round(Math.min(maxWidth.value, Math.max(minWidth.value, value)))
}

function startResize(event: PointerEvent) {
    if (event.button !== 0 || !props.active || dragging.value) return
    event.preventDefault()
    event.stopPropagation()
    measure()
    startX = event.clientX
    startWidth = width.value
    pointerTarget = event.currentTarget as HTMLElement
    pointerID = event.pointerId
    previousCursor = document.body.style.cursor
    previousSelection = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    dragging.value = true
    pointerTarget.setPointerCapture(event.pointerId)
    pointerTarget.focus({ preventScroll: true })
    window.addEventListener('blur', stopResize)
}

function moveResize(event: PointerEvent) {
    if (!dragging.value || event.pointerId !== pointerID) return
    updateWidth(startWidth + startX - event.clientX)
}

function stopResize() {
    if (!dragging.value) return
    dragging.value = false
    document.body.style.cursor = previousCursor
    document.body.style.userSelect = previousSelection
    window.removeEventListener('blur', stopResize)
    if (pointerTarget && pointerID !== null && pointerTarget.hasPointerCapture(pointerID)) {
        pointerTarget.releasePointerCapture(pointerID)
    }
    pointerTarget = null
    pointerID = null
}

function resetWidth() {
    if (props.active) preferredWidth.value = null
}

function keydown(event: KeyboardEvent) {
    if (!props.active || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    measure()
    if (event.key === 'Enter') resetWidth()
    else if (event.key === 'Home') updateWidth(minWidth.value)
    else if (event.key === 'End') updateWidth(maxWidth.value)
    else updateWidth(width.value + (event.key === 'ArrowLeft' ? 1 : -1) * (event.shiftKey ? 40 : 10))
}

watch(() => props.active, active => { if (!active) stopResize() })
onBeforeUnmount(() => { stopResize(); disconnect() })
</script>

<template>
    <div ref="divider" class="cell-panel-resizer" :class="{ 'is-dragging': dragging }"
        role="separator" tabindex="0" aria-orientation="vertical"
        :aria-label="label" :aria-valuenow="width" :aria-valuemin="minWidth" :aria-valuemax="maxWidth"
        :aria-disabled="!active" :title="hint"
        @pointerdown="startResize" @pointermove="moveResize" @pointerup="stopResize"
        @pointercancel="stopResize" @lostpointercapture="stopResize"
        @keydown="keydown" @dblclick="resetWidth" />
</template>

<style scoped>
.cell-panel-resizer {
    position: relative;
    flex: 0 0 8px;
    align-self: stretch;
    cursor: col-resize;
    touch-action: none;
    user-select: none;
    outline: none;
    background: var(--el-fill-color-light, #f5f7fa);
    z-index: 5;
}
.cell-panel-resizer::after {
    content: '';
    position: absolute;
    inset: 0 3px;
    border-radius: 2px;
    background: var(--el-border-color, #dcdfe6);
}
.cell-panel-resizer:hover::after,
.cell-panel-resizer:focus-visible::after,
.cell-panel-resizer.is-dragging::after {
    background: var(--el-color-primary, #409eff);
}
</style>
