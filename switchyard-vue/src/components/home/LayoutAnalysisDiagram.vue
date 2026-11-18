<script setup lang="ts">
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const diagramId = useId()
const routes = [
    { key: 'passenger', color: '#c79574' },
    { key: 'freight', color: '#6983a2' },
    { key: 'locomotive', color: '#7c9368' },
    { key: 'shunting', color: '#b5884e' },
] as const
const facilities = [
    { key: 'passengerTracks', kind: 'passenger', x: 197, y: 35, width: 195, height: 20 },
    { key: 'passengerTracks', kind: 'passenger', x: 197, y: 97, width: 195, height: 26 },
    { key: 'depot', kind: 'locomotive', x: 17, y: 128, width: 79, height: 26 },
    { key: 'leftLead', kind: 'shunting', x: 17, y: 167, width: 79, height: 27 },
    { key: 'rightLead', kind: 'shunting', x: 512, y: 165, width: 79, height: 27 },
    { key: 'freightYard1', kind: 'freight', x: 197, y: 145, width: 195, height: 27 },
    { key: 'runningLine', kind: 'locomotive', x: 197, y: 181, width: 195, height: 20 },
    { key: 'waitingLine', kind: 'locomotive', x: 409, y: 164, width: 37, height: 16 },
    { key: 'freightYard2', kind: 'freight', x: 197, y: 209, width: 195, height: 23 },
    { key: 'reclassificationTracks', kind: 'freight', x: 197, y: 232, width: 195, height: 14 },
    { key: 'shuntingYard', kind: 'shunting', x: 197, y: 269, width: 195, height: 37 },
] as const
const crossings = [
    { x: 110.6, y: 89 },
    { x: 486.6, y: 89 },
    { x: 127.2, y: 141 },
    { x: 162.8, y: 167 },
    { x: 152.7, y: 173.1 },
]
const arrow = (kind: string) => `url(#${diagramId}-${kind})`
</script>

<template>
    <g class="layout-analysis-diagram">
        <defs>
            <marker v-for="route in routes" :id="`${diagramId}-${route.key}`" :key="route.key"
                viewBox="0 0 6 6" refX="5.8" refY="3" markerWidth="6" markerHeight="6"
                markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                <path d="M0 0L6 3L0 6Z" :fill="route.color" />
            </marker>
        </defs>

        <!-- Facility positions and route crossings follow the supplied layout. -->
        <g stroke="#65675f" stroke-width="2" stroke-linejoin="round">
            <path d="M61 62H531M61 83H531M94 62L116 83M468 83L489 62" />
        </g>
        <text x="294.5" y="77" fill="#6c6c61" font-size="11" text-anchor="middle">{{ t('homepage.tools.sketchlayout.diagram.mainLine') }}</text>

        <g :stroke="routes[0].color" stroke-width="2" stroke-linejoin="round">
            <path d="M61 58H185L197 47" :marker-end="arrow('passenger')" />
            <path d="M392 47L404 57H531" :marker-end="arrow('passenger')" />
            <path d="M531 89H444L426 110H392" :marker-end="arrow('passenger')" />
            <path d="M197 110H165L147 89H61" :marker-end="arrow('passenger')" />
        </g>
        <g :stroke="routes[1].color" stroke-width="2.2" stroke-linejoin="round">
            <path d="M61 67H92L169 158H197" :marker-end="arrow('freight')" />
            <path d="M392 158H435L503 67H531" :marker-end="arrow('freight')" />
            <path d="M531 96H505L422 220H392" :marker-end="arrow('freight')" />
            <path d="M197 220H189L92 96H61" :marker-end="arrow('freight')" />
        </g>
        <g :stroke="routes[2].color" stroke-width="2.2" stroke-linejoin="round">
            <path d="M96 141H139L181 187H197" :marker-start="arrow('locomotive')" :marker-end="arrow('locomotive')" />
            <path d="M392 168H409" :marker-start="arrow('locomotive')" :marker-end="arrow('locomotive')" />
            <path d="M392 190H414L426 180" :marker-start="arrow('locomotive')" :marker-end="arrow('locomotive')" />
        </g>
        <g :stroke="routes[3].color" stroke-width="2.2" stroke-linejoin="round">
            <path d="M96 176H149L169 163H197" :marker-start="arrow('shunting')" :marker-end="arrow('shunting')" />
            <path d="M96 182H141L176 237H197" :marker-start="arrow('shunting')" :marker-end="arrow('shunting')" />
            <path d="M110 182L182 286H197" :marker-end="arrow('shunting')" />
            <path d="M392 237H441L481 175H512" :marker-start="arrow('shunting')" :marker-end="arrow('shunting')" />
            <path d="M392 287H432L502 185H512" :marker-start="arrow('shunting')" :marker-end="arrow('shunting')" />
        </g>

        <g v-for="facility in facilities" :key="`${facility.key}-${facility.y}`" :class="`facility-${facility.kind}`">
            <rect :x="facility.x" :y="facility.y" :width="facility.width" :height="facility.height" rx="3" stroke-width=".8" />
            <text :x="facility.x + facility.width / 2" :y="facility.y + facility.height / 2"
                :font-size="facility.key === 'waitingLine' ? 8 : facility.height <= 16 ? 9 : 12" dominant-baseline="central" text-anchor="middle">{{ t(`homepage.tools.sketchlayout.diagram.${facility.key}`) }}</text>
        </g>
        <g fill="#536e8d" font-size="13" dominant-baseline="central">
            <text x="368" y="158.5">→</text><text x="368" y="220.5">←</text>
        </g>
        <g fill="none" stroke="#ae6652" stroke-width="1.6">
            <circle v-for="(crossing, index) in crossings" :key="index" :cx="crossing.x" :cy="crossing.y" r="5.2" />
        </g>

        <g font-size="10" fill="#7d7b6e">
            <g v-for="(route, index) in routes" :key="route.key" :transform="`translate(${66 + index * 96} 336)`">
                <path d="M0 0H18" :stroke="route.color" stroke-width="2.2" />
                <text x="24" y="3.5">{{ t(`homepage.tools.sketchlayout.diagram.${route.key}`) }}</text>
            </g>
            <circle cx="460" cy="336" r="4" fill="none" stroke="#ae6652" stroke-width="1.4" />
            <text x="470" y="339.5">{{ t('homepage.tools.sketchlayout.diagram.crossing') }}</text>
        </g>
    </g>
</template>

<style scoped>
.facility-passenger rect { fill: #ead2c1; stroke: #c8a38c; }
.facility-passenger text { fill: #85624b; }
.facility-freight rect { fill: #ced8e2; stroke: #9aadc0; }
.facility-freight text { fill: #536e8d; }
.facility-locomotive rect { fill: #d6dfc9; stroke: #a8b895; }
.facility-locomotive text { fill: #627653; }
.facility-shunting rect { fill: #e5d8b6; stroke: #c6b483; }
.facility-shunting text { fill: #877144; }
</style>
