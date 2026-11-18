<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { capacity352Platforms, capacity352Switches, capacity352TrackLabels, capacity352TrackPath } from './capacityTopology352'
import LayoutAnalysisDiagram from './LayoutAnalysisDiagram.vue'

defineProps<{ kind: 'hump' | 'capacity' | 'sketchlayout' }>()
const { t } = useI18n()
</script>

<template>
    <svg class="home-diagram" viewBox="0 0 600 360" fill="none" aria-hidden="true">
        <g stroke="currentColor" stroke-width="1" opacity=".07">
            <path v-for="x in 15" :key="`x${x}`" :d="`M${x * 40} 0V360`" />
            <path v-for="y in 9" :key="`y${y}`" :d="`M0 ${y * 40}H600`" />
        </g>
        <template v-if="kind === 'hump'">
            <path d="M56 264H550M64 280V75" stroke="#b7b9ae" />
            <path d="M66 124H141L230 188L328 218L412 239H544V264H66Z" fill="#d5d9c7" opacity=".7" />
            <path d="M66 124H141L230 188L328 218L412 239H544" stroke="#535e49" stroke-width="3" stroke-linejoin="round" />
            <path d="M66 110H141L230 174L328 204L412 225H544" stroke="#8d9782" stroke-width="1.5" />
            <g stroke="#a0a88f" stroke-dasharray="4 5">
                <path d="M141 124V264M230 188V264M328 218V264M412 239V264" />
            </g>
            <g fill="#fff" stroke="#535e49" stroke-width="2">
                <circle cx="141" cy="124" r="4" /><circle cx="230" cy="188" r="4" /><circle cx="328" cy="218" r="4" /><circle cx="412" cy="239" r="4" />
            </g>
            <g transform="translate(88 83)">
                <rect width="43" height="22" rx="3" fill="#535e49" />
                <path d="M9 5V17M22 5V17M34 5V17" stroke="#adb59f" />
                <circle cx="9" cy="26" r="4" fill="#333d2c" /><circle cx="34" cy="26" r="4" fill="#333d2c" />
            </g>
            <path d="M78 243C152 241 172 207 234 213S350 246 425 251H544" stroke="#a68a62" stroke-width="2" stroke-dasharray="5 4" />
            <g fill="#7c8372" font-family="monospace" font-size="11">
                <text x="64" y="300">0</text><text x="222" y="300">100</text><text x="402" y="300">200</text><text x="520" y="300">L / m</text>
                <text x="66" y="57">H / m</text><text x="455" y="94">i₁ → i₂ → i₃</text>
            </g>
        </template>
        <template v-else-if="kind === 'capacity'">
            <g fill="#d7e0d9" stroke="#a7b8ad" stroke-width=".8">
                <rect v-for="platform in capacity352Platforms" :key="platform.label"
                    :x="platform.x" :y="platform.y" :width="platform.width" :height="platform.height" />
            </g>
            <path :d="capacity352TrackPath" stroke="#647d73" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            <g class="capacity-switch-marks" stroke="#536c60" stroke-width="1.2" stroke-linecap="round">
                <path v-for="turnout in capacity352Switches" :key="turnout.name" :d="`M${turnout.x} ${turnout.y - 3}v6`" />
            </g>
            <g fill="#536c60" font-family="monospace" font-size="10" text-anchor="middle">
                <text v-for="label in capacity352TrackLabels" :key="label.text" :x="label.x" :y="label.y">{{ label.text }}</text>
            </g>
            <g fill="#6d8174" font-size="9" text-anchor="middle">
                <text v-for="platform in capacity352Platforms" :key="platform.label"
                    :x="platform.x + platform.width / 2" :y="platform.y + platform.height / 2 + 3">{{ t(`homepage.tools.capacity.diagram.${platform.label}`) }}</text>
                <text x="62" y="78">{{ t('homepage.tools.capacity.diagram.privateSiding') }}</text>
                <text x="56" y="153">{{ t('homepage.tools.capacity.diagram.locomotiveDepot') }}</text>
                <text x="317" y="295">{{ t('homepage.tools.capacity.diagram.shuntingTrack') }}</text>
            </g>
            <g fill="#536c60" font-family="monospace" font-size="11" text-anchor="middle">
                <text x="36" y="127">A</text><text x="578" y="127">B</text><text x="578" y="145">C</text>
            </g>
            <text x="300" y="336" fill="#7c8c81" font-size="11" text-anchor="middle">{{ t('homepage.tools.capacity.diagram.caption') }}</text>
        </template>
        <LayoutAnalysisDiagram v-else />
    </svg>
</template>

<style scoped>
.home-diagram { display: block; width: 100%; height: 100%; color: #60695c; }
</style>
