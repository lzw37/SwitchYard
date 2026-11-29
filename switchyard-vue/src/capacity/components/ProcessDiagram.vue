<template>
<svg ref="canvasRef" class="process-canvas" :class="{ 'process-is-busy': busy, 'process-is-connecting': connecting }" :width="canvasWidth * zoom" :height="canvasHeight * zoom" :viewBox="`0 ${canvasTop} ${canvasWidth} ${canvasHeight}`" role="group" :aria-label="ui('作业过程编排图，点击活动、事件、次序或锚以编辑属性', 'Operation process diagram. Select an activity, event, precedence or anchor to edit.')" @pointermove="emit('moveActivity', $event)" @pointerup="emit('endDrag')" @pointercancel="emit('endDrag')">
    <defs>
        <pattern :id="`${canvasID}-grid`" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#dce4ef" /></pattern>
        <marker :id="`${canvasID}-arrow`" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="auto" markerUnits="strokeWidth"><path d="M 0 0 L 9 4.5 L 0 9 z" fill="#8496af" /></marker>
        <marker :id="`${canvasID}-arrow-selected`" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="auto" markerUnits="strokeWidth"><path d="M 0 0 L 9 4.5 L 0 9 z" fill="#3265db" /></marker>
    </defs>
    <rect :y="canvasTop" :width="canvasWidth" :height="canvasHeight" fill="#fbfcfe" />
    <rect :y="canvasTop" :width="canvasWidth" :height="canvasHeight" :fill="`url(#${canvasID}-grid)`" @click="emit('selectObject', 'template', model.id)" />


    <g v-for="edge in graphEdges" :key="edge.item.id" class="process-edge" :class="{ selected: isSelected('precedence', edge.item.id) }" role="button" :tabindex="connecting ? -1 : 0" :aria-disabled="connecting" :aria-label="`${ui('编辑次序', 'Edit precedence')} ${eventName(edge.item.leadingEvent)} → ${eventName(edge.item.followingEvent)}`" @click.stop="emit('selectObject', 'precedence', edge.item.id)" @keydown.enter="emit('selectObject', 'precedence', edge.item.id)">
        <path :d="edge.path" class="process-edge-hit" />
        <path :d="edge.path" class="process-edge-line" :stroke-dasharray="intentPreview && edge.item.isExact == null ? '2 4' : edge.item.isExact ? undefined : '7 5'" :marker-end="`url(#${canvasID}-arrow${isSelected('precedence', edge.item.id) ? '-selected' : ''})`" />
        <rect :x="edge.labelX - 38" :y="edge.labelY - 11" width="76" height="22" rx="11" class="process-edge-label-bg" />
        <text :x="edge.labelX" :y="edge.labelY + 4" text-anchor="middle" class="process-edge-label">{{ edgeLabel(edge.item) }}</text>
    </g>

    <g v-for="(activity, index) in model.activities" :key="activity.id" class="process-activity" :class="{ selected: isSelected('activity', activity.id) }" :transform="`translate(${activity.x}, ${activity.y})`" role="button" :tabindex="connecting ? -1 : 0" :aria-disabled="connecting" :aria-label="`${ui('编辑活动', 'Edit activity')}: ${activity.name}`" @pointerdown="startActivityDrag($event, index)" @click.stop="emit('selectObject', 'activity', activity.id)" @keydown.enter="emit('selectObject', 'activity', activity.id)">
        <rect x="0" y="0" :width="CARD_WIDTH" :height="activityHeight(activity)" rx="14" class="process-card-shadow" />
        <rect x="0" y="0" :width="CARD_WIDTH" :height="activityHeight(activity)" rx="14" :fill="activityColors(activity.type).fill" :stroke="isSelected('activity', activity.id) ? '#3265db' : activityColors(activity.type).border" :stroke-width="isSelected('activity', activity.id) ? 2.5 : 1.3" />
        <rect x="15" y="15" width="5" height="17" rx="2.5" :fill="activityColors(activity.type).ink" />
        <text x="29" y="28" class="process-card-type" :fill="activityColors(activity.type).ink">{{ activityLabel(activity.type) }}</text>
        <text x="15" y="51" class="process-card-name">{{ shortText(activity.name || ui('名称未提供', 'Name not provided'), 12) }}</text>
        <text x="15" y="71" class="process-card-duration">{{ durationLabel(activity) }}</text>
        <text class="process-card-candidates"><tspan v-for="(line, index) in activityCardLabels.get(activity.id)?.lines" :key="index" x="15" :y="91 + index * CANDIDATE_LINE_HEIGHT">{{ line }}</tspan></text>
        <title>{{ activity.name }} · {{ activityLabel(activity.type) }} · {{ durationLabel(activity) }} · {{ activityCardLabels.get(activity.id)?.text }}</title>
    </g>

    <path v-if="precedencePreview" :d="precedencePreview.path" class="process-precedence-preview" :marker-end="`url(#${canvasID}-arrow-selected)`" :aria-label="ui('次序虚线预览', 'Precedence preview')" />

    <g v-for="{ event, x, y, top, bottom, key, activityID, side } in renderedEvents" :key="key" class="process-event" :class="{ 'process-precedence-candidate': isPrecedenceCandidate(activityID, side), 'process-end-source': connecting && side === 'end' && precedenceSource?.eventID === event.id }" role="button" :tabindex="connecting && !isPrecedenceCandidate(activityID, side) ? -1 : 0" :aria-disabled="connecting && !isPrecedenceCandidate(activityID, side)" :aria-label="`${isPrecedenceCandidate(activityID, side) ? (precedenceSource ? ui('选择后序开始事件', 'Select the following start event') : ui('选择前序结束事件', 'Select the preceding end event')) : ui('编辑事件', 'Edit event')}：${event.name}`" @click.stop="emit('activateEvent', event.id, activityID, side)" @keydown.enter.prevent="emit('activateEvent', event.id, activityID, side)" @keydown.space.prevent="emit('activateEvent', event.id, activityID, side)" @pointerenter="emit('previewPrecedence', event.id, activityID, side)" @pointerleave="emit('clearPrecedencePreview', activityID)" @focus="emit('previewPrecedence', event.id, activityID, side)" @blur="emit('clearPrecedencePreview', activityID)">
        <circle v-if="isPrecedenceCandidate(activityID, side)" :cx="x" :cy="y" r="15" class="process-precedence-halo" />
        <circle :cx="x" :cy="y" :r="isSelected('event', event.id) ? 10 : 7" :class="['process-event-dot', { selected: isSelected('event', event.id) }]" />
        <circle :cx="x" :cy="y" r="17" fill="transparent" />
        <text :x="x" :y="bottom + 19" text-anchor="middle" class="process-event-label">{{ shortText(event.name, 9) }}</text>
        <text v-if="event.time !== null" :x="x" :y="bottom + 36" text-anchor="middle" class="process-event-time">{{ formatTime(event.time) }}</text>
        <g v-for="(anchorID, index) in event.anchorList" :key="anchorID" class="process-anchor-badge" :transform="`translate(${x}, ${top - 34 - (event.anchorList.length - 1 - index) * ANCHOR_ROW_HEIGHT})`" role="button" :tabindex="connecting ? -1 : 0" :aria-disabled="connecting" :aria-label="`${ui('备选锚', 'Candidate anchor')}：${anchorName(anchorID)}`" @click.stop="emit('selectObject', 'anchor', anchorID)" @keydown.enter.stop.prevent="emit('selectObject', 'anchor', anchorID)" @keydown.space.stop.prevent="emit('selectObject', 'anchor', anchorID)">
            <rect x="-47" y="0" width="94" height="23" rx="6" :class="{ selected: isSelected('anchor', anchorID) }" />
            <text x="0" y="15" text-anchor="middle">{{ shortText(anchorName(anchorID), 6) }}</text>
            <title>{{ ui('备选锚', 'Candidate anchor') }}：{{ anchorName(anchorID) }}</title>
        </g>
        <title>{{ [event.name, formatTime(event.time), eventNodeSummary(event.id), eventAnchorSummary(event.anchorList)].filter(Boolean).join(' · ') }}</title>
    </g>
</svg>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { activityLabels, deriveEventNodeLists, makeID, type ActivityType, type PrecedenceEndpoint, type ProcessActivity, type ProcessCatalog, type ProcessPrecedence } from '../operationProcess'
import type { ProcessDiagramModel, ProcessIntentActivity, ProcessIntentDiagram } from '../processAgentDiagram'
import { CARD_WIDTH, CANDIDATE_LINE_HEIGHT, createProcessDiagram, processTypeColors as typeColors, type ProcessEventSide, type ProcessObjectKind, type ProcessSelection } from './processDiagram'
import { cloneSvgWithStyles, serializeReportSvg, stripReportInteractionMetadata } from '../report/svgSnapshot'
import { reportAnchorName, reportObjectName } from '../report/reportNames'
import type { ReportFigure } from '../report/wordReport'

const props = withDefaults(defineProps<{
    model: ProcessDiagramModel
    catalog: ProcessCatalog
    zoom?: number
    canvasID?: string
    selection?: ProcessSelection | null
    busy?: boolean
    connecting?: boolean
    precedenceSource?: PrecedenceEndpoint | null
    precedenceTarget?: PrecedenceEndpoint | null
    candidateActivities?: Set<string>
}>(), { zoom: 1, canvasID: () => makeID('process-canvas'), selection: null, busy: false, connecting: false, precedenceSource: null, precedenceTarget: null, candidateActivities: () => new Set<string>() })
const emit = defineEmits<{
    selectObject: [kind: ProcessObjectKind | 'template', id: string]
    startDrag: [event: PointerEvent, activity: ProcessActivity]
    moveActivity: [event: PointerEvent]
    endDrag: []
    activateEvent: [eventID: string, activityID: string | null, side: ProcessEventSide]
    previewPrecedence: [eventID: string, activityID: string | null, side: ProcessEventSide]
    clearPrecedencePreview: [activityID: string | null]
}>()
const { locale } = useI18n()
const canvasRef = ref<SVGSVGElement | null>(null)
const ANCHOR_ROW_HEIGHT = 27
const diagram = computed(() => createProcessDiagram(props.model, props.catalog, locale.value.startsWith('en')))
const canvasWidth = computed(() => diagram.value.canvasWidth)
// Keep every candidate visible when stacked badges extend above the first activity row.
const canvasTop = computed(() => Math.min(0, ...diagram.value.renderedEvents
    .filter(({ event }) => event.anchorList.length)
    .map(({ event, top }) => top - 42 - (event.anchorList.length - 1) * ANCHOR_ROW_HEIGHT)))
const canvasHeight = computed(() => diagram.value.canvasHeight - canvasTop.value)
const activityCardLabels = computed(() => diagram.value.activityCardLabels)
const renderedEvents = computed(() => diagram.value.renderedEvents)
const graphEdges = computed(() => diagram.value.graphEdges)
const precedencePreview = computed(() => props.connecting ? diagram.value.precedencePreview(props.precedenceSource, props.precedenceTarget) : null)
const eventNodeLists = computed(() => deriveEventNodeLists(props.model, props.catalog))
function ui(zh: string, en: string) { return locale.value.startsWith('en') ? en : zh }
const intentPreview = computed(() => 'kind' in props.model)
const neutralColors = { fill: '#f5f6f8', border: '#c7cdd5', ink: '#657383' }
function knownType(type: string | null | undefined): type is ActivityType { return !!type && Object.prototype.hasOwnProperty.call(typeColors, type) }
function activityColors(type: string | null | undefined) { return knownType(type) ? typeColors[type] : neutralColors }
function activityLabel(type: string | null | undefined) {
    return knownType(type) ? ui(activityLabels[type], type) : type || ui('类型未提供', 'Type not provided')
}
function durationLabel(item: ProcessIntentActivity) {
    const missing = ui('未提供', 'Not provided')
    if (item.minDuration == null && item.maxDuration == null) return ui('时长未提供', 'Duration not provided')
    return `${item.minDuration ?? missing}–${item.maxDuration ?? missing} ${ui('分钟', 'min')}`
}
function edgeLabel(link: ProcessPrecedence | ProcessIntentDiagram['precedences'][number]) {
    const relation = link.isExact == null && intentPreview.value ? '?' : link.isExact ? '=' : '≥'
    return `${relation} ${link.interval ?? '?'} ${ui('分钟', 'min')}`
}
function startActivityDrag(event: PointerEvent, index: number) {
    const activity = 'kind' in props.model ? undefined : props.model.activities[index]
    if (activity) emit('startDrag', event, activity)
}
function activityHeight(activity: ProcessIntentActivity) { return diagram.value.activityHeight(activity) }
function shortText(text: string, length: number) { return text.length > length ? `${text.slice(0, length)}…` : text }
function eventName(id: string | null) { return props.model.events.find(item => item.id === id)?.name || ui('未选择事件', 'No event selected') }
function anchorName(id: string | null) { return props.model.anchors.find(item => item.id === id)?.name || ui('未选择锚', 'No anchor selected') }
function nodeName(id: string | null) { return props.catalog.nodes.find(item => item.id === id)?.name || (id ? ui('节点不可用', 'Node unavailable') : ui('地点待定', 'Location pending')) }
function formatTime(time: number | null) { return time === null ? '' : `T${time >= 0 ? '+' : ''}${time} ${ui('分钟', 'min')}` }
function eventNodeSummary(eventID: string) { return `${ui('备选节点', 'Candidate nodes')}: ${(eventNodeLists.value.get(eventID) || []).map(nodeName).join('、') || ui('暂无', 'None')}` }
function eventAnchorSummary(anchorIDs: string[]) { return `${ui('备选锚', 'Candidate anchors')}: ${anchorIDs.map(anchorName).join('、') || ui('未设置', 'Not set')}` }
function isSelected(kind: ProcessObjectKind, id: string) { return props.selection?.kind === kind && props.selection.id === id }
function isPrecedenceCandidate(activityID: string | null, side: ProcessEventSide) { return props.connecting && side === (props.precedenceSource ? 'start' : 'end') && !!activityID && props.candidateActivities.has(activityID) }
function exportReportFigure(caption: string, namesOnly = false): ReportFigure | null {
    if (!canvasRef.value) return null
    const svg = cloneSvgWithStyles(canvasRef.value) as SVGSVGElement
    if (namesOnly) {
        const catalog: ProcessCatalog = {
            nodes: props.catalog.nodes.map(item => ({ ...item, name: reportObjectName(item.name, item.id, ui('节点名称未提供', 'Unnamed node')) })),
            routes: props.catalog.routes.map(item => ({ ...item, name: reportObjectName(item.name, item.id, ui('进路名称未提供', 'Unnamed route')) })),
        }
        const labels = createProcessDiagram(props.model, catalog, locale.value.startsWith('en')).activityCardLabels
        Array.from(svg.querySelectorAll('.process-activity')).forEach((group, index) => {
            const activity = props.model.activities[index]
            if (!activity) return
            const name = group.querySelector('.process-card-name')
            if (name) name.textContent = shortText(reportObjectName(activity.name, activity.id, ui('未命名活动', 'Unnamed activity')), 12)
            const spans = Array.from(group.querySelectorAll('.process-card-candidates tspan'))
            const lines = labels.get(activity.id)?.lines || []
            spans.forEach((span, line) => {
                // Reuse the original text slots so deleting IDs cannot move cards or connectors.
                span.textContent = line === spans.length - 1 && lines.length > spans.length
                    ? `${(lines[line] || '').slice(0, 12)}…` : lines[line] || ''
            })
        })
        Array.from(svg.querySelectorAll('.process-event')).forEach((group, index) => {
            const event = renderedEvents.value[index]?.event
            if (!event) return
            const name = group.querySelector('.process-event-label')
            if (name) name.textContent = shortText(reportObjectName(event.name, event.id, ui('未命名事件', 'Unnamed event')), 9)
            group.querySelectorAll('.process-anchor-badge text').forEach((anchor, index) => {
                anchor.textContent = shortText(reportAnchorName(props.model.anchors.find(item => item.id === event.anchorList[index]), catalog), 6)
            })
        })
        caption = reportObjectName(caption, props.model.id, '未命名作业过程')
        stripReportInteractionMetadata(svg)
    }
    return serializeReportSvg(svg, caption, canvasWidth.value * props.zoom, canvasHeight.value * props.zoom)
}
defineExpose({
    exportReportFigure,
    setPointerCapture: (pointerID: number) => canvasRef.value?.setPointerCapture(pointerID),
    hasPointerCapture: (pointerID: number) => canvasRef.value?.hasPointerCapture(pointerID) || false,
    releasePointerCapture: (pointerID: number) => canvasRef.value?.releasePointerCapture(pointerID),
})
</script>

<style scoped>
.process-canvas { display: block; touch-action: none; background: #fbfcfe; }
.process-canvas-caption { fill: #96a3b5; font-size: 11px; pointer-events: none; }
.process-activity { cursor: grab; outline: none; }
.process-activity:active { cursor: grabbing; }
.process-activity:focus-visible > rect:last-of-type { stroke: #3265db; stroke-width: 3; }
.process-card-shadow { fill: #cfdae8; transform: translateY(3px); opacity: .22; }
.process-card-type { font-size: 11px; font-weight: 650; pointer-events: none; }
.process-card-name { fill: #34465e; font-size: 13px; font-weight: 600; pointer-events: none; }
.process-card-duration { fill: #8492a5; font-size: 11px; pointer-events: none; }
.process-card-candidates { fill: #526e88; font-size: 11px; white-space: pre; pointer-events: none; }
.process-event { cursor: pointer; outline: none; }
.process-event-dot { fill: #fff; stroke: #8096b2; stroke-width: 2; transition: r .12s; }
.process-event:hover .process-event-dot, .process-event:focus-visible .process-event-dot, .process-event-dot.selected { stroke: #3265db; fill: #e9efff; stroke-width: 2.5; }
.process-event-label { fill: #77889e; font-size: 10px; }
.process-event-time { fill: #a0aabc; font-size: 10px; }
.process-is-connecting .process-activity, .process-is-connecting .process-edge, .process-is-connecting .process-canvas-caption { opacity: .16; pointer-events: none; }
.process-is-connecting .process-event { opacity: .18; pointer-events: none; }
.process-is-connecting .process-event.process-end-source { opacity: 1; }
.process-is-connecting .process-event.process-end-source .process-event-dot { fill: #3265db; stroke: #3265db; stroke-width: 2.5; }
.process-is-connecting .process-event.process-precedence-candidate { opacity: 1; pointer-events: auto; cursor: crosshair; }
.process-is-connecting .process-precedence-candidate .process-event-dot { fill: #fff; stroke: #397bf0; stroke-width: 2.5; filter: drop-shadow(0 0 5px #397bf0aa); }
.process-is-connecting .process-precedence-candidate .process-event-label { fill: #3265db; font-weight: 650; }
.process-is-connecting .process-anchor-badge { opacity: .16; pointer-events: none; }
.process-precedence-halo { fill: #397bf029; stroke: #397bf066; stroke-width: 1; pointer-events: none; }
.process-precedence-preview { fill: none; stroke: #3265db; stroke-width: 2.3; stroke-dasharray: 8 6; stroke-linejoin: round; pointer-events: none; }
.process-anchor-badge rect { fill: #fff; stroke: #d6e1ef; }
.process-anchor-badge { outline: none; }
.process-anchor-badge:focus-visible rect { stroke: #3265db; stroke-width: 2; }
.process-anchor-badge rect.selected { fill: #e9efff; stroke: #3265db; stroke-width: 2; }
.process-anchor-badge text { fill: #7b8ca4; font-size: 10px; }
.process-edge { cursor: pointer; outline: none; }
.process-edge-hit { fill: none; stroke: transparent; stroke-width: 20; }
.process-edge-line { fill: none; stroke: #8496af; stroke-width: 1.6; stroke-linejoin: round; pointer-events: none; }
.process-edge.selected .process-edge-line, .process-edge:hover .process-edge-line, .process-edge:focus-visible .process-edge-line { stroke: #3265db; stroke-width: 2.4; }
.process-edge-label-bg { fill: #fbfcfe; stroke: #e2e8f1; }
.process-edge-label { fill: #8290a5; font-size: 10px; }
.process-edge.selected .process-edge-label { fill: #3265db; }
.process-is-busy .process-activity { cursor: default; }
</style>
