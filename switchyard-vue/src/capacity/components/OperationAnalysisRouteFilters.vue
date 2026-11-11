<script setup lang="ts">
import { computed } from 'vue'
import { Close, Search } from '@element-plus/icons-vue'
import { useI18n } from 'vue-i18n'
import ActionButton from '@/components/ui/ActionButton.vue'
import OperationAnalysisRouteTypeTag from './OperationAnalysisRouteTypeTag.vue'
import { analysisRouteTypeLabelKey, createOperationAnalysisRouteFilters, hasOperationAnalysisRouteFilters, matchesOperationAnalysisRoute,
    type OperationAnalysisRouteFilters, type OperationAnalysisRouteRow } from '../operationAnalysisRoutes'

const filters = defineModel<OperationAnalysisRouteFilters>({ required: true })
const props = defineProps<{ routes: OperationAnalysisRouteRow[]; showSummaryHint?: boolean }>()
const { t } = useI18n()
const active = computed(() => hasOperationAnalysisRouteFilters(filters.value))
const selectFilters = computed(() => {
    const definitions = [
        { field: 'types', value: 'routeType', name: 'routeType', label: 'routeType' },
        { field: 'startNodeIDs', value: 'startNodeID', name: 'startNodeName', label: 'startNode' },
        { field: 'endNodeIDs', value: 'endNodeID', name: 'endNodeName', label: 'endNode' },
    ] as const
    return definitions.map(definition => {
        const options = new Map<string, string>()
        for (const route of props.routes) {
            const value = route[definition.value]
            if (!value) continue
            const key = definition.field === 'types' ? analysisRouteTypeLabelKey(value) : undefined
            options.set(value, key ? t(key) : route[definition.name])
        }
        return { ...definition, options: [...options].map(([value, label]) => ({ value, label }))
            .sort((a, b) => a.label.localeCompare(b.label)) }
    })
})
const filteredCount = computed(() => props.routes.filter(route => matchesOperationAnalysisRoute(route, filters.value)).length)
</script>

<template>
    <div class="operation-analysis-route-filters" role="group" :aria-label="t('operationPlan.analysisRouteFilters.label')">
        <slot name="summary" />
        <el-select v-for="filter in selectFilters" :key="filter.field" v-model="filters[filter.field]"
            size="small" multiple filterable clearable collapse-tags collapse-tags-tooltip
            class="operation-analysis-route-filters__select"
            :placeholder="t(`operationPlan.analysisRouteFilters.${filter.label}`)"
            :aria-label="t(`operationPlan.analysisRouteFilters.${filter.label}`)">
            <el-option v-for="option in filter.options" :key="option.value" :value="option.value" :label="option.label">
                <OperationAnalysisRouteTypeTag v-if="filter.field === 'types'" :type="option.value" />
                <span v-else>{{ option.label }}</span>
            </el-option>
        </el-select>
        <el-input v-model="filters.description" size="small" clearable :prefix-icon="Search"
            class="operation-analysis-route-filters__description"
            :placeholder="t('operationPlan.analysisRouteFilters.description')"
            :aria-label="t('operationPlan.analysisRouteFilters.description')" />
        <ActionButton :icon="Close" variant="icon-text" :disabled="!active" :label="t('operationPlan.analysisRouteFilters.clear')"
            @click="filters = createOperationAnalysisRouteFilters()" />
        <span class="operation-analysis-route-filters__count" aria-live="polite">{{ t('operationPlan.analysisRouteFilters.count', { filtered: filteredCount, total: routes.length }) }}</span>
        <span v-if="active && showSummaryHint" class="operation-analysis-route-filters__hint">{{ t('operationPlan.analysisRouteFilters.summaryHint') }}</span>
    </div>
</template>

<style scoped>
.operation-analysis-route-filters { display: flex; flex: 0 0 auto; align-items: center; flex-wrap: wrap; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--el-border-color-lighter); }
.operation-analysis-route-filters__select { flex: 0 1 180px; width: 180px; min-width: 140px; }
.operation-analysis-route-filters__description { flex: 1 1 220px; min-width: 180px; max-width: 360px; }
.operation-analysis-route-filters__count, .operation-analysis-route-filters__hint { color: var(--el-text-color-secondary); font-size: 12px; }
.operation-analysis-route-filters__hint { flex-basis: 100%; }
.operation-analysis-route-filters :deep(.sy-action-button.el-button) { height: 24px; min-width: 0; padding: 0 8px; font-size: 12px; }
</style>
