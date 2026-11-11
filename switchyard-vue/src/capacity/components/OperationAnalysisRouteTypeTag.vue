<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { analysisRouteTypeLabelKey, normalizeAnalysisRouteType } from '../operationAnalysisRoutes'

const props = defineProps<{ type: string }>()
const { t } = useI18n()
const styles: Record<string, { backgroundColor: string; color: string }> = {
    arrival: { backgroundColor: '#f5e7e7', color: '#8f4e4e' },
    departure: { backgroundColor: '#e8eef7', color: '#49658c' },
    through: { backgroundColor: '#ecfeff', color: '#0e7490' },
    locomotive: { backgroundColor: '#e6f0e9', color: '#4b7158' },
    shunting: { backgroundColor: '#f4efda', color: '#7b672f' },
    dwelling: { backgroundColor: '#f3e8ff', color: '#7e22ce' },
}
const style = computed(() => styles[normalizeAnalysisRouteType(props.type)] || { backgroundColor: '#f1f5f9', color: '#475569' })
const label = computed(() => {
    const key = analysisRouteTypeLabelKey(props.type)
    return key ? t(key) : props.type
})
</script>

<template>
    <el-tag v-if="type" size="small" :style="style" class="operation-analysis-route-type-tag">{{ label }}</el-tag>
    <span v-else>—</span>
</template>

<style scoped>
.operation-analysis-route-type-tag { border-color: transparent; font-weight: 500; }
</style>
