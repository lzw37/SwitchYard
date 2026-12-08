<template>
    <section class="calc-params-page" v-loading="loadingData">
        <StationLayoutViewToolbar
            v-model:density="viewToolbarDensity"
            v-model:show-grid="showLayoutGrid"
            v-model:show-nodes="showLayoutNodes"
            v-model:show-curve-arc="showLayoutCurveArc"
            v-model:show-cell-names="showLayoutCellNames"
            v-model:scale-x="layoutScaleX"
            v-model:scale-y="layoutScaleY"
            @fit="fitFullLayout"
            :free-zoom-active="!!stationLayoutEditorRef?.freeZoomActive"
            @free-zoom="toggleLayoutFreeZoom"
        >
            <template #context>
                <div class="calc-scheme-control">
                <span class="calc-control-label">{{ t('stationLayout.menu.stationScheme') }}</span>
                <el-select
                    v-model="currentStationSchemeId"
                    size="small"
                    filterable
                    class="calc-scheme-select"
                    :loading="loadingStationSchemes"
                    :disabled="!selectedInstanceId || loadingStationSchemes || loadingData"
                    :placeholder="t('stationLayout.placeholders.selectStationScheme')"
                >
                    <el-option v-for="option in stationSchemeOptions" :key="option.id" :label="option.name" :value="option.id" />
                    <el-option v-if="currentStationSchemeId && !stationSchemeOptions.some(option => option.id === currentStationSchemeId)"
                        :value="currentStationSchemeId" :label="`${currentStationSchemeId} · ${t('stationLayout.placeholders.missingStationScheme')}`" disabled />
                </el-select>
                </div>
            </template>
            <template #primary>
                <ActionButton
                    :icon="SetUp"
                    type="primary"
                    :disabled="!canBatchSetRouteTimes"
                    @click="openBatchSetDialog" :label="t('calculationParameters.batchSet.button')" />
                <ActionButton
                    :icon="DataAnalysis"
                    type="success"
                    :disabled="!canOpenTractionCalculation"
                    @click="openTractionCalculationDialog" :label="t('calculationParameters.traction.button')" />
            </template>
        </StationLayoutViewToolbar>

        <CalculationParameterSetManager v-model="selectedParameterSetID"
            :instance-i-d="selectedInstanceId" :station-scheme-i-d="currentStationSchemeId"
            :active="props.active" :preserve-selection="hasParameterDraft"
            :disabled="loadingData || creatingRouteTimes || savingRouteTimes || batchSettingRouteTimes"
            @change="changeParameterSet" />

        <div ref="bodyRef" class="calc-params-body" :style="calcBodyStyle">
            <aside class="calc-route-pane" v-loading="loadingRoutes">
                <header class="calc-pane-header">
                    <div>
                        <h2>{{ t('calculationParameters.routes.title') }}</h2>
                        <span>{{ stationRouteListSummary }}</span>
                    </div>
                    <div class="calc-header-actions">
                        <ActionButton :icon="Refresh" :disabled="!canLoadRoutes" @click="refreshRouteList" :label="t('routeDesign.stationRoute.actions.refresh')" />
                        <el-popover placement="bottom-start" trigger="click" width="360" popper-class="station-route-filter-popover">
                            <template #reference>
                                <ActionButton :icon="Filter" :type="routeFiltersActive ? 'primary' : 'default'" :label="t('routeDesign.stationRoute.actions.filter')" />
                            </template>
                            <div class="calc-filter-panel">
                                <el-select v-model="routeFilters.types" multiple filterable clearable collapse-tags size="small" :placeholder="t('routeDesign.stationRoute.filter.type')">
                                    <el-option v-for="option in routeFilterTypeOptions" :key="option.id" :label="option.name" :value="option.id" />
                                </el-select>
                                <el-select
                                    v-for="filter in routeFilterFieldControls"
                                    :key="filter.field"
                                    v-model="routeFilters[filter.field]"
                                    multiple
                                    filterable
                                    clearable
                                    collapse-tags
                                    size="small"
                                    :placeholder="t(filter.placeholderKey)"
                                >
                                    <el-option v-for="option in getRouteFilterSelectOptions(filter)" :key="option.id" :label="option.name" :value="option.id" />
                                </el-select>
                                <ActionButton variant="text" :icon="Close" :disabled="!routeFiltersActive" @click="clearRouteFilters" :label="t('routeDesign.stationRoute.actions.clearFilters')" />
                            </div>
                        </el-popover>
                    </div>
                </header>

                <div class="calc-route-quick-filters">
                    <div class="calc-route-filter-row">
                        <span class="calc-route-filter-label">{{ t('calculationParameters.routes.quickFilters.type') }}</span>
                        <div class="calc-route-type-toggle-wrap">
                            <el-radio-group v-model="routeQuickTypeFilter" class="calc-route-type-toggle" size="small">
                                <el-radio-button value="">
                                    {{ t('calculationParameters.routes.quickFilters.allTypes') }}
                                </el-radio-button>
                                <el-radio-button v-for="option in routeQuickTypeOptions" :key="option.id" :value="option.id">
                                    {{ option.name }}
                                </el-radio-button>
                            </el-radio-group>
                        </div>
                    </div>
                    <div class="calc-route-filter-row calc-route-end-row">
                        <span class="calc-route-filter-label">{{ t('calculationParameters.routes.quickFilters.routeEnd') }}</span>
                        <div class="calc-route-end-selects">
                            <el-select
                                v-model="routeQuickStartRouteEndIds"
                                multiple
                                filterable
                                clearable
                                collapse-tags
                                collapse-tags-tooltip
                                size="small"
                                class="calc-route-end-filter"
                                :loading="loadingRouteEnds"
                                :placeholder="t('calculationParameters.routes.quickFilters.startRouteEnd')"
                            >
                                <el-option v-for="option in routeEndFilterOptions" :key="`start-${option.id}`" :label="option.name" :value="option.id" />
                            </el-select>
                            <el-select
                                v-model="routeQuickEndRouteEndIds"
                                multiple
                                filterable
                                clearable
                                collapse-tags
                                collapse-tags-tooltip
                                size="small"
                                class="calc-route-end-filter"
                                :loading="loadingRouteEnds"
                                :placeholder="t('calculationParameters.routes.quickFilters.endRouteEnd')"
                            >
                                <el-option v-for="option in routeEndFilterOptions" :key="`end-${option.id}`" :label="option.name" :value="option.id" />
                            </el-select>
                        </div>
                    </div>
                </div>

                <el-table
                    :data="filteredStationRoutes"
                    size="small"
                    height="100%"
                    class="calc-route-table"
                    row-key="id"
                    highlight-current-row
                    :current-row-key="selectedRouteId"
                    :empty-text="stationRouteTableEmptyText"
                    @row-click="selectStationRoute"
                >
                    <el-table-column width="34" align="center" class-name="calc-route-status-column">
                        <template #default="{ row }">
                            <span
                                :class="['calc-route-status-dot', { 'is-configured': routeHasOccupancyTime(row) }]"
                                role="img"
                                :aria-label="routeHasOccupancyTime(row) ? t('calculationParameters.routes.occupancyConfigured') : t('calculationParameters.routes.occupancyNotConfigured')"
                                :title="routeHasOccupancyTime(row) ? t('calculationParameters.routes.occupancyConfigured') : t('calculationParameters.routes.occupancyNotConfigured')"
                            />
                        </template>
                    </el-table-column>
                    <el-table-column prop="id" :label="t('routeDesign.stationRoute.fields.id')" width="106" show-overflow-tooltip />
                    <el-table-column prop="type" :label="t('routeDesign.stationRoute.fields.type')" width="96" show-overflow-tooltip>
                        <template #default="{ row }">
                            {{ getStationRouteTypeLabel(row.type) }}
                        </template>
                    </el-table-column>
                    <el-table-column prop="description" :label="t('routeDesign.stationRoute.fields.description')" min-width="150" show-overflow-tooltip />
                </el-table>
            </aside>
            <PaneDivider v-model="routePaneWidth" :min="240" :max="Math.max(240, (bodyRef?.clientWidth || 1440) - paramPaneWidth - 376)" :label="t('calculationParameters.routes.title')" @dblclick="resetRoutePaneWidth" />

            <main ref="centerPaneRef" class="calc-center-pane" :style="calcCenterStyle">
                <section class="calc-layout-pane">
                    <div v-if="currentStationSchemeId" ref="layoutViewportRef" class="calc-layout-scroll">
                        <StationLayoutEditor
                            ref="stationLayoutEditorRef"
                            readonly
                            v-model:display-scale-x="layoutScaleX"
                            v-model:display-scale-y="layoutScaleY"
                            :zoom-viewport="layoutViewportRef"
                            :display-styles="layoutDisplayStyles"
                            :show-grid="showLayoutGrid"
                            :show-nodes="showLayoutNodes"
                            :show-curve-arc="showLayoutCurveArc"
                            :grid-spacing="layoutGridSpacing"
                            :cells="layoutCells"
                            :show-cell-names="showLayoutCellNames"
                            :highlighted-route-node-ids="highlightedRouteNodeIds"
                            :highlighted-route-link-ids="highlightedRouteLinkIds"
                            :highlighted-route-arrow-node-ids="highlightedRouteArrowNodeIds"
                            :highlighted-route-color="highlightedRouteColor"
                            :highlighted-route-arrow-visible="highlightedRouteArrowVisible"
                        />
                    </div>
                    <el-empty v-else class="calc-layout-empty" :description="t('stationLayout.placeholders.createStationScheme')" />
                </section>
                <PaneDivider :model-value="layoutPaneHeight || Math.round((centerPaneRef?.clientHeight || 600) * 2 / 3)" direction="vertical" :min="180" :max="Math.max(180, (centerPaneRef?.clientHeight || 600) - 158)" :label="t('calculationParameters.occupancy.title')" @update:model-value="layoutPaneHeight = $event" @dblclick="resetLayoutPaneHeight" />
                <section class="calc-occupancy-pane">
                    <header class="calc-occupancy-header">
                        <h2>{{ t('calculationParameters.occupancy.title') }}</h2>
                    </header>
                    <OccupationTimeGantt
                        :key="JSON.stringify([selectedInstanceId, currentStationSchemeId, selectedParameterSetID, selectedRouteId])"
                        ref="occupancyGanttRef"
                        class="calc-occupation-gantt"
                        v-model:scale-x="occupancyGanttScaleX"
                        v-model:auto-fit="occupancyGanttAutoFit"
                        :cells="ganttCells"
                        :times="routeTimes"
                        :operation-time-s="routeOperationTimeS"
                        :disabled="!props.active || operationTimeDisabled"
                        :refresh-disabled="!selectedRouteId || savingRouteTimes"
                        :empty-text="occupancyGanttEmptyText"
                        :cell-axis-label="t('calculationParameters.manager.fields.cellID')"
                        :time-axis-label="t('calculationParameters.occupancy.timeAxis')"
                        :start-handle-label="t('calculationParameters.occupancy.startHandle')"
                        :end-handle-label="t('calculationParameters.occupancy.endHandle')"
                        @change="handleGanttTimeChange"
                        @refresh="loadRouteTimes"
                    />
                </section>
            </main>
            <PaneDivider v-model="paramPaneWidth" reverse :min="240" :max="Math.max(240, (bodyRef?.clientWidth || 1440) - routePaneWidth - 376)" :label="t('calculationParameters.manager.title')" @dblclick="resetParamPaneWidth" />

            <aside class="calc-param-pane">
                <header class="calc-param-header">
                    <div>
                        <h2>{{ t('calculationParameters.manager.title') }}</h2>
                        <span>{{ selectedRouteId || t('calculationParameters.manager.noRoute') }}</span>
                    </div>
                    <div class="calc-param-actions">
                        <ActionButton
                            :icon="Plus"
                            type="primary"
                            :disabled="!canCreateRouteTimes"
                            :loading="creatingRouteTimes"
                            @click="createRouteTimes" :label="t('calculationParameters.manager.createOccupancyTime')" />
                        <ActionButton
                            :icon="Check"
                            type="success"
                            :disabled="!canSaveRouteTimes"
                            :loading="savingRouteTimes"
                            @click="saveRouteTimes(true)" :label="t('calculationParameters.manager.saveOccupancyTime')" />
                    </div>
                </header>
                <label class="calc-operation-time">
                    <span :title="t('calculationParameters.manager.operationTimeHint')">{{ t('calculationParameters.manager.operationTime') }}</span>
                    <el-input-number :key="String(operationTimeDisabled)" :model-value="routeOperationTimeS === null ? undefined : Number(routeOperationTimeS.toFixed(3))"
                        :min="0" :step="1" :precision="3" size="small" controls-position="right"
                        :aria-label="t('calculationParameters.manager.operationTime')" :placeholder="t('calculationParameters.manager.operationTimeUnset')"
                        :disabled="operationTimeDisabled"
                        @change="changeOperationTime" />
                </label>
                <div class="calc-uniform-shift-panel">
                    <span class="calc-uniform-shift-title">{{ t('calculationParameters.manager.uniformShift.title') }}</span>
                    <label class="calc-uniform-shift-field">
                        <span>{{ t('calculationParameters.manager.fields.startShift') }}</span>
                        <el-input-number
                            v-model="uniformStartOccupationShift"
                            size="small"
                            :precision="0"
                            :step="1"
                            controls-position="right"
                            :disabled="operationTimeDisabled"
                        />
                    </label>
                    <label class="calc-uniform-shift-field">
                        <span>{{ t('calculationParameters.manager.fields.endShift') }}</span>
                        <el-input-number
                            v-model="uniformEndOccupationShift"
                            size="small"
                            :precision="0"
                            :step="1"
                            controls-position="right"
                            :disabled="operationTimeDisabled"
                        />
                    </label>
                    <ActionButton
                        variant="text"
                        :disabled="!canApplyUniformRouteTimes"
                        @click="applyUniformRouteTimeShifts"
                     :icon="Check" :label="t('calculationParameters.manager.uniformShift.apply')" />
                </div>
                <el-table
                    :data="routeTimes"
                    size="small"
                    height="100%"
                    v-loading="loadingRouteTimes"
                    :empty-text="t('calculationParameters.manager.emptyRouteTimes')"
                >
                    <el-table-column :label="t('calculationParameters.manager.fields.cellID')" min-width="120" show-overflow-tooltip>
                        <template #default="{ row }">
                            <span class="calc-route-time-cell-name">{{ getCellDisplayName(row.cellID) }}</span>
                            <el-tag
                                v-if="row.isInterruptCell"
                                class="calc-route-time-cell-tag"
                                size="small"
                                type="warning"
                                effect="plain"
                            >
                                {{ t('calculationParameters.manager.directInterrupt') }}
                            </el-tag>
                        </template>
                    </el-table-column>
                    <el-table-column :label="t('calculationParameters.manager.fields.startShift')" width="118">
                        <template #default="{ row }">
                            <el-input-number
                                :model-value="row.startOccupationShift"
                                class="calc-route-time-input"
                                size="small"
                                :precision="0"
                                :step="1"
                                controls-position="right"
                                :disabled="operationTimeDisabled"
                                @change="changeRouteTimeShift(row, 'startOccupationShift', $event)"
                            />
                        </template>
                    </el-table-column>
                    <el-table-column :label="t('calculationParameters.manager.fields.endShift')" width="118">
                        <template #default="{ row }">
                            <el-input-number
                                :model-value="row.endOccupationShift"
                                class="calc-route-time-input"
                                size="small"
                                :precision="0"
                                :step="1"
                                controls-position="right"
                                :disabled="operationTimeDisabled"
                                @change="changeRouteTimeShift(row, 'endOccupationShift', $event)"
                            />
                        </template>
                    </el-table-column>
                </el-table>
            </aside>
        </div>

        <el-dialog
            v-model="batchSetDialogVisible"
            :title="t('calculationParameters.batchSet.title')"
            width="min(940px, 96vw)"
            destroy-on-close
            :close-on-click-modal="!batchSettingRouteTimes"
            @closed="batchRouteListDialogVisible = false"
        >
            <el-table
                :data="batchRouteTimeSettings"
                size="small"
                max-height="360"
                :empty-text="t('calculationParameters.batchSet.empty')"
            >
                <el-table-column width="44" align="center">
                    <template #header>
                        <el-checkbox
                            :model-value="isAllBatchRouteTypesSelected"
                            :indeterminate="isBatchRouteTypesIndeterminate"
                            :disabled="batchSettingRouteTimes || !batchRouteTimeSettings.some(setting => setting.routeCount > 0)"
                            :aria-label="t('calculationParameters.batchSet.selectAllTypes')"
                            @change="toggleAllBatchRouteTypes"
                        />
                    </template>
                    <template #default="{ row }">
                        <el-checkbox v-model="row.selected" :disabled="batchSettingRouteTimes || row.routeCount === 0"
                            :aria-label="getStationRouteTypeLabel(row.type)" />
                    </template>
                </el-table-column>
                <el-table-column prop="type" :label="t('calculationParameters.batchSet.routeType')" min-width="130" show-overflow-tooltip>
                    <template #default="{ row }">{{ getStationRouteTypeLabel(row.type) }}</template>
                </el-table-column>
                <el-table-column prop="routeCount" :label="t('calculationParameters.batchSet.routeCount')" width="92" align="center" />
                <el-table-column :label="t('calculationParameters.batchSet.routes')" min-width="170" align="center">
                    <template #default="{ row }">
                        <ActionButton variant="text" :disabled="batchSettingRouteTimes || !row.selected || row.routeCount === 0" @click="openBatchRouteList(row.type)" :icon="List" :label="t('calculationParameters.batchSet.routeList', { selected: row.selectedRouteIds.length, total: row.routeCount })" />
                    </template>
                </el-table-column>
                <el-table-column :label="t('calculationParameters.manager.operationTime')" width="170">
                    <template #default="{ row }">
                        <el-input-number
                            :key="String(batchSettingRouteTimes || !row.selected || row.routeCount === 0)"
                            :model-value="row.operationTimeS ?? undefined"
                            class="calc-batch-operation-input"
                            size="small"
                            :min="0"
                            :precision="3"
                            :step="1"
                            controls-position="right"
                            :aria-label="t('calculationParameters.manager.operationTime')"
                            :placeholder="t('calculationParameters.batchSet.keepOperationTime')"
                            :title="t('calculationParameters.batchSet.operationTimeHint')"
                            :disabled="batchSettingRouteTimes || !row.selected || row.routeCount === 0"
                            @update:model-value="row.operationTimeS = $event ?? null"
                        />
                    </template>
                </el-table-column>
                <el-table-column :label="t('calculationParameters.manager.fields.startShift')" width="150">
                    <template #default="{ row }">
                        <el-input-number
                            v-model="row.startOccupationShift"
                            :key="String(batchSettingRouteTimes || !row.selected || row.routeCount === 0)"
                            class="calc-batch-shift-input"
                            size="small"
                            :precision="0"
                            :step="1"
                            controls-position="right"
                            :disabled="batchSettingRouteTimes || !row.selected || row.routeCount === 0"
                        />
                    </template>
                </el-table-column>
                <el-table-column :label="t('calculationParameters.manager.fields.endShift')" width="150">
                    <template #default="{ row }">
                        <el-input-number
                            v-model="row.endOccupationShift"
                            :key="String(batchSettingRouteTimes || !row.selected || row.routeCount === 0)"
                            class="calc-batch-shift-input"
                            size="small"
                            :precision="0"
                            :step="1"
                            controls-position="right"
                            :disabled="batchSettingRouteTimes || !row.selected || row.routeCount === 0"
                        />
                    </template>
                </el-table-column>
            </el-table>
            <template #footer>
                <ActionButton variant="text" :disabled="batchSettingRouteTimes" @click="batchSetDialogVisible = false" :icon="Close" :label="t('calculationParameters.batchSet.cancel')" />
                <ActionButton
                    variant="text"
                    type="primary"
                    :loading="batchSettingRouteTimes"
                    :disabled="batchSettingRouteTimes || selectedBatchRouteSettings.length === 0"
                    @click="applyBatchSetRouteTimes"
                 :icon="Check" :label="t('calculationParameters.batchSet.apply')" />
            </template>
        </el-dialog>

        <el-dialog
            v-model="batchRouteListDialogVisible"
            :title="t('calculationParameters.batchSet.routeListTitle', { type: getStationRouteTypeLabel(activeBatchRouteType) })"
            width="520px"
            append-to-body
        >
            <div v-if="activeBatchRouteSetting" class="calc-batch-route-list">
                <div class="calc-batch-route-list-toolbar">
                    <el-checkbox
                        :model-value="isActiveBatchRouteListAllSelected"
                        :indeterminate="isActiveBatchRouteListIndeterminate"
                        @change="toggleActiveBatchRouteListAll"
                    >
                        {{ t('calculationParameters.batchSet.selectAll') }}
                    </el-checkbox>
                    <span>
                        {{ t('calculationParameters.batchSet.selectedCount', { selected: activeBatchRouteSetting.selectedRouteIds.length, total: activeBatchRouteSetting.routeCount }) }}
                    </span>
                </div>
                <el-checkbox-group v-model="activeBatchRouteSetting.selectedRouteIds" class="calc-batch-route-checkboxes">
                    <el-checkbox v-for="route in activeBatchRouteSetting.routes" :key="route.id" :label="route.id">
                        {{ route.name }}
                    </el-checkbox>
                </el-checkbox-group>
            </div>
            <template #footer>
                <ActionButton variant="text" type="primary" @click="batchRouteListDialogVisible = false" :icon="List" :label="t('calculationParameters.batchSet.confirmRoutes')" />
            </template>
        </el-dialog>

        <TractionCalculationDialog v-if="tractionDialogVisible" v-model="tractionDialogVisible"
            :instance-i-d="selectedInstanceId" :station-scheme-i-d="currentStationSchemeId"
            :route-i-d="selectedRouteId" :route-label="[selectedRouteId, selectedStationRoute?.description].filter(Boolean).join(' - ')" />
    </section>
</template>

<script setup lang="ts">
import ActionButton from '@/components/ui/ActionButton.vue'
import PaneDivider from '@/components/ui/PaneDivider.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { Check, Close, DataAnalysis, Filter, List, Plus, Refresh, SetUp } from '@element-plus/icons-vue'
import axios from '@/utils/axios'
import { useCapacityStore } from '@/stores/capacity'
import { useStationSchemeSelection } from './useStationSchemeSelection'
import { useCalculationParameterSetSelection } from './useCalculationParameterSetSelection'
import { stationRouteTypes } from './routeTypes'
import OccupationTimeGantt from './components/OccupationTimeGantt.vue'
import CalculationParameterSetManager from './components/CalculationParameterSetManager.vue'
import { namedTrackCellNames } from './components/chartRowKinds'
import StationLayoutEditor from './components/StationLayoutEditor.vue'
import StationLayoutViewToolbar from './components/StationLayoutViewToolbar.vue'
import TractionCalculationDialog from '@/traction/TractionCalculationDialog.vue'

interface StationSchemeOption { id: string; name: string }
interface RouteListSelectOption { id: string; name: string }
interface StationRoute {
    instanceID: string
    stationSchemeID: string
    id: string
    type: string
    description: string
    nodeList: string
    linkList: string
    switchList: string
    cellList: string
    interruptCellList: string
    signalList: string
    allowanceTags: string
    forbiddenTags: string
    startNodeID: string
    endNodeID: string
    occupancyTimeConfigured: boolean
}
interface StationRouteEndOption {
    instanceID: string
    stationSchemeID: string
    id: string
    bindingNodeID: string
    type: string
    segmentTag: string
    sidingTag: string
}
type StationRouteObjectListField = 'nodeList' | 'linkList' | 'switchList' | 'cellList' | 'signalList'
type StationRouteFilterField = 'types' | 'startNodeIds' | 'endNodeIds' | 'nodeIds' | 'linkIds' | 'cellIds' | 'switchIds' | 'signalIds'
type StationRouteObjectFilterField = Exclude<StationRouteFilterField, 'types'>
type StationRouteFilters = Record<StationRouteFilterField, string[]>
type RouteObjectOptionMap = Record<StationRouteObjectListField, RouteListSelectOption[]>
interface RouteFilterControl { field: StationRouteObjectFilterField; placeholderKey: string; optionField: StationRouteObjectListField }
interface DataRect { minX: number; minY: number; maxX: number; maxY: number }
interface StationRouteTime {
    calculationParameterSetID?: string
    instanceID: string
    stationSchemeID: string
    routeID: string
    trainTypeID: string
    cellID: string
    startOccupationShift: number | null
    endOccupationShift: number | null
    isInterruptCell: boolean
}
interface GanttCell { id: string; name: string; kind: 'track' | 'cell'; trackNames: string[] }
interface GanttTimeChange {
    timeIndex: number
    cellID: string
    startOccupationShift: number
    endOccupationShift: number
}
interface BatchRouteOption { id: string; name: string; type: string }
interface BatchRouteTypeSummary {
    type: string
    routes: BatchRouteOption[]
}
interface BatchRouteTimeSetting {
    type: string
    selected: boolean
    routeCount: number
    routes: BatchRouteOption[]
    selectedRouteIds: string[]
    operationTimeS: number | null
    startOccupationShift: number | null
    endOccupationShift: number | null
}

const props = withDefaults(defineProps<{ selectedInstanceId?: string | null; active?: boolean }>(), { selectedInstanceId: '', active: true })
const { t } = useI18n()

const stationLayoutEditorRef = ref<any>(null)
const layoutViewportRef = ref<HTMLElement | null>(null)
const bodyRef = ref<HTMLElement | null>(null)
const centerPaneRef = ref<HTMLElement | null>(null)
const capacityStore = useCapacityStore()
const currentStationSchemeId = useStationSchemeSelection(() => props.selectedInstanceId)
const stationSchemeOptions = ref<StationSchemeOption[]>([])
const loadingStationSchemes = ref(false)
const loadingData = ref(false)
const loadingRoutes = ref(false)
const loadingRouteEnds = ref(false)
const loadingRouteTimes = ref(false)
const creatingRouteTimes = ref(false)
const savingRouteTimes = ref(false)
const batchSetDialogVisible = ref(false)
const batchRouteListDialogVisible = ref(false)
const batchSettingRouteTimes = ref(false)
const activeBatchRouteType = ref('')
const tractionDialogVisible = ref(false)
const layoutDisplayStyles = ref<Record<string, unknown>>({})
const layoutCells = ref<any[]>([])
const layoutData = ref<any>({})
const layoutGridSpacing = ref(20)
const layoutScaleX = ref(1)
const layoutScaleY = ref(1)
const viewToolbarDensity = ref('compact')
const showLayoutGrid = ref(true)
const showLayoutNodes = ref(true)
const showLayoutCurveArc = ref(true)
const showLayoutCellNames = ref(false)
const routeObjectOptions = ref<RouteObjectOptionMap>(createEmptyRouteObjectOptions())
const stationRoutes = ref<StationRoute[]>([])
const stationRouteEndOptions = ref<StationRouteEndOption[]>([])
const selectedRouteId = ref('')
const routeFilters = ref<StationRouteFilters>(createEmptyRouteFilters())
const routeQuickTypeFilter = ref('')
const routeQuickStartRouteEndIds = ref<string[]>([])
const routeQuickEndRouteEndIds = ref<string[]>([])
const selectedParameterSetID = useCalculationParameterSetSelection(() => props.selectedInstanceId, currentStationSchemeId)
const routeTimes = ref<StationRouteTime[]>([])
const routeOperationTimeS = ref<number | null>(null)
// Element Plus initializes aria-disabled only on mount; remount this field when busy changes.
const operationTimeDisabled = computed(() => !selectedRouteId.value || !selectedParameterSetID.value || loadingRouteTimes.value || creatingRouteTimes.value || batchSettingRouteTimes.value)
function readRouteParameterResponse(data: unknown) {
    const response = data as { times?: unknown; operationTimeS?: unknown } | null
    if (!response || !Array.isArray(response.times)
        || !(response.operationTimeS === null || typeof response.operationTimeS === 'number'
            && Number.isFinite(response.operationTimeS) && response.operationTimeS >= 0)) throw new Error('Invalid route parameter response.')
    routeOperationTimeS.value = response.operationTimeS as number | null
    return response.times
}
const batchRouteTimeSettings = ref<BatchRouteTimeSetting[]>([])
const selectedBatchRouteSettings = computed(() => batchRouteTimeSettings.value.filter(setting => setting.selected && setting.routeCount > 0 && setting.selectedRouteIds.length > 0))
const isAllBatchRouteTypesSelected = computed(() => {
    const available = batchRouteTimeSettings.value.filter(setting => setting.routeCount > 0)
    return available.length > 0 && available.every(setting => setting.selected)
})
const isBatchRouteTypesIndeterminate = computed(() => !isAllBatchRouteTypesSelected.value
    && batchRouteTimeSettings.value.some(setting => setting.routeCount > 0 && setting.selected))
const uniformStartOccupationShift = ref<number | null>(0)
const uniformEndOccupationShift = ref<number | null>(0)
const occupancyGanttRef = ref<InstanceType<typeof OccupationTimeGantt> | null>(null)
const occupancyGanttScaleX = ref(1)
const occupancyGanttAutoFit = ref(false)
const routePaneWidth = ref(320)
const paramPaneWidth = ref(300)
const layoutPaneHeight = ref(0)

const routeHighlightColors = { arrival: '#ef4444', departure: '#2563eb', through: '#0891b2', locomotive: '#16a34a', shunting: '#facc15', dwelling: '#a855f7' }
const routeTypeOptions = stationRouteTypes
const stationRouteTypeLabelKeys: Record<string, string> = {
    arrival: 'routeDesign.stationRoute.types.arrival',
    arr: 'routeDesign.stationRoute.types.arrival',
    '接车': 'routeDesign.stationRoute.types.arrival',
    '接车进路': 'routeDesign.stationRoute.types.arrival',
    through: 'routeDesign.stationRoute.types.through',
    pass: 'routeDesign.stationRoute.types.through',
    '通过': 'routeDesign.stationRoute.types.through',
    '通过进路': 'routeDesign.stationRoute.types.through',
    departure: 'routeDesign.stationRoute.types.departure',
    dep: 'routeDesign.stationRoute.types.departure',
    '发车': 'routeDesign.stationRoute.types.departure',
    '发车进路': 'routeDesign.stationRoute.types.departure',
    locomotive: 'routeDesign.stationRoute.types.locomotive',
    '机车出入段': 'routeDesign.stationRoute.types.locomotive',
    '机车出入段进路': 'routeDesign.stationRoute.types.locomotive',
    '机车走行': 'routeDesign.stationRoute.types.locomotive',
    shunting: 'routeDesign.stationRoute.types.shunting',
    '调车': 'routeDesign.stationRoute.types.shunting',
    '调车进路': 'routeDesign.stationRoute.types.shunting',
    dwelling: 'routeDesign.stationRoute.types.dwelling',
    '停留': 'routeDesign.stationRoute.types.dwelling',
    '停留进路': 'routeDesign.stationRoute.types.dwelling',
}
const routeFilterFieldControls: RouteFilterControl[] = [
    { field: 'startNodeIds', placeholderKey: 'routeDesign.stationRoute.filter.startNode', optionField: 'nodeList' },
    { field: 'endNodeIds', placeholderKey: 'routeDesign.stationRoute.filter.endNode', optionField: 'nodeList' },
    { field: 'nodeIds', placeholderKey: 'routeDesign.stationRoute.filter.node', optionField: 'nodeList' },
    { field: 'linkIds', placeholderKey: 'routeDesign.stationRoute.filter.link', optionField: 'linkList' },
    { field: 'cellIds', placeholderKey: 'routeDesign.stationRoute.filter.cell', optionField: 'cellList' },
    { field: 'switchIds', placeholderKey: 'routeDesign.stationRoute.filter.switch', optionField: 'switchList' },
    { field: 'signalIds', placeholderKey: 'routeDesign.stationRoute.filter.signal', optionField: 'signalList' },
]

const selectedInstanceId = computed(() => props.selectedInstanceId?.trim() || '')
const canLoadRoutes = computed(() => Boolean(selectedInstanceId.value && currentStationSchemeId.value.trim()))
const canCreateRouteTimes = computed(() => Boolean(selectedParameterSetID.value && selectedInstanceId.value && currentStationSchemeId.value.trim() && selectedRouteId.value && !loadingRouteTimes.value && !creatingRouteTimes.value && !savingRouteTimes.value))
const canSaveRouteTimes = computed(() => !operationTimeDisabled.value && !savingRouteTimes.value
    && (routeTimes.value.length > 0 || hasParameterDraft.value))
const canApplyUniformRouteTimes = computed(() => !operationTimeDisabled.value && routeTimes.value.length > 0)
const routeTypeSummaries = computed<BatchRouteTypeSummary[]>(() => {
    const summaries = new Map<string, BatchRouteTypeSummary>(routeTypeOptions.map(type => [type, { type, routes: [] }]))
    for (const route of stationRoutes.value) {
        const originalType = String(route.type || '').trim()
        if (!originalType) continue
        const type = routeTypeOptions.find(type => routeTypeValuesMatch(type, originalType)) ?? originalType
        let summary = summaries.get(type)
        if (!summary) {
            summary = { type, routes: [] }
            summaries.set(type, summary)
        }
        summary.routes.push({
            id: route.id,
            name: route.description ? `${route.id} - ${route.description}` : route.id,
            type: originalType,
        })
    }
    return [...summaries.values()]
        .map((summary) => ({
            ...summary,
            routes: summary.routes.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })),
        }))
})
const canBatchSetRouteTimes = computed(() => Boolean(
    selectedParameterSetID.value &&
    selectedInstanceId.value &&
    currentStationSchemeId.value.trim() &&
    routeTypeSummaries.value.some(summary => summary.routes.length > 0) &&
    !loadingRoutes.value &&
    !savingRouteTimes.value &&
    !batchSettingRouteTimes.value
))
const canOpenTractionCalculation = computed(() => Boolean(selectedStationRoute.value))
const activeBatchRouteSetting = computed(() => batchRouteTimeSettings.value.find((setting) => setting.type === activeBatchRouteType.value) || null)
const isActiveBatchRouteListAllSelected = computed(() => Boolean(
    activeBatchRouteSetting.value &&
    activeBatchRouteSetting.value.routeCount > 0 &&
    activeBatchRouteSetting.value.selectedRouteIds.length === activeBatchRouteSetting.value.routeCount
))
const isActiveBatchRouteListIndeterminate = computed(() => Boolean(
    activeBatchRouteSetting.value &&
    activeBatchRouteSetting.value.selectedRouteIds.length > 0 &&
    activeBatchRouteSetting.value.selectedRouteIds.length < activeBatchRouteSetting.value.routeCount
))
const selectedStationRoute = computed(() => stationRoutes.value.find((item) => item.id === selectedRouteId.value) || null)
const stationRouteEndByBindingNodeId = computed(() => {
    const map = new Map<string, StationRouteEndOption>()
    for (const routeEnd of stationRouteEndOptions.value) {
        const bindingNodeID = routeEnd.bindingNodeID.trim()
        if (bindingNodeID) map.set(bindingNodeID, routeEnd)
    }
    return map
})
const routeEndFilterOptions = computed<RouteListSelectOption[]>(() => {
    const optionsById = new Map<string, RouteListSelectOption>()
    for (const routeEnd of stationRouteEndOptions.value) {
        if (!optionsById.has(routeEnd.id)) {
            optionsById.set(routeEnd.id, { id: routeEnd.id, name: getStationRouteEndDisplayName(routeEnd) })
        }
    }
    for (const id of normalizeRouteListValues([...routeQuickStartRouteEndIds.value, ...routeQuickEndRouteEndIds.value])) {
        if (!optionsById.has(id)) optionsById.set(id, { id, name: id })
    }
    return [...optionsById.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
})
const routeQuickTypeOptions = computed(() => buildRouteTypeFilterOptions([...routeTypeOptions, ...stationRoutes.value.map((route) => route.type)]))
const advancedRouteFiltersActive = computed(() => Object.values(routeFilters.value).some((values) => values.length > 0))
const routeQuickFiltersActive = computed(() => Boolean(
    routeQuickTypeFilter.value ||
    routeQuickStartRouteEndIds.value.length > 0 ||
    routeQuickEndRouteEndIds.value.length > 0
))
const routeFiltersActive = computed(() => advancedRouteFiltersActive.value || routeQuickFiltersActive.value)
const filteredStationRoutes = computed(() => stationRoutes.value.filter(routeMatchesFilters))
const routeFilterTypeOptions = computed(() => routeQuickTypeOptions.value)
const stationRouteTableEmptyText = computed(() => routeFiltersActive.value ? t('routeDesign.stationRoute.filter.empty') : t('routeDesign.stationRoute.empty'))
const stationRouteListSummary = computed(() => routeFiltersActive.value
    ? t('routeDesign.stationRoute.filter.count', { filtered: filteredStationRoutes.value.length, total: stationRoutes.value.length })
    : t('routeDesign.stationRoute.count', { count: stationRoutes.value.length }))
const highlightedRoutePathNodeIds = computed(() => {
    const route = selectedStationRoute.value
    if (!route) return []
    const ids = parseRouteIdText(route.nodeList)
    return ids.length > 0 ? ids : normalizeRouteListValues([route.startNodeID, route.endNodeID])
})
const highlightedRouteNodeIds = computed(() => normalizeRouteListValues([
    ...highlightedRoutePathNodeIds.value,
    selectedStationRoute.value?.startNodeID,
    selectedStationRoute.value?.endNodeID,
]))
const highlightedRouteArrowNodeIds = computed(() => highlightedRoutePathNodeIds.value)
const highlightedRouteLinkIds = computed(() => selectedStationRoute.value ? parseRouteIdText(selectedStationRoute.value.linkList) : [])
const highlightedRouteColor = computed(() => getStationRouteHighlightColor(selectedStationRoute.value?.type || ''))
const highlightedRouteArrowVisible = computed(() => highlightedRouteArrowNodeIds.value.length >= 2)
const selectedRouteCellIds = computed(() => selectedStationRoute.value ? parseRouteIdText(selectedStationRoute.value.cellList) : [])
const selectedRouteInterruptCellIds = computed(() => {
    const route = selectedStationRoute.value
    if (!route) return []
    const occupiedCellSet = new Set(selectedRouteCellIds.value.map((id) => id.toLowerCase()))
    return normalizeRouteListValues(parseRouteIdText(route.interruptCellList))
        .filter((id) => !occupiedCellSet.has(id.toLowerCase()))
})
const selectedRouteOccupancyCellIds = computed(() => normalizeRouteListValues([
    ...selectedRouteCellIds.value,
    ...selectedRouteInterruptCellIds.value,
]))
const layoutCellTrackNames = computed(() => namedTrackCellNames(layoutCells.value,
    getLayoutTrackItems().map((track) => ({
        id: readString(track, 'id', 'ID').trim(),
        name: readString(track, 'name', 'Name').trim(),
    }))))
const ganttCells = computed<GanttCell[]>(() => {
    const cellIds = selectedRouteOccupancyCellIds.value.length > 0
        ? selectedRouteOccupancyCellIds.value
        : routeTimes.value.map((row) => row.cellID)
    const interruptCellSet = new Set(selectedRouteInterruptCellIds.value.map((id) => id.toLowerCase()))
    return cellIds.map((id): GanttCell => {
        const trackNames = layoutCellTrackNames.value.get(id) || []
        return {
            id,
            name: interruptCellSet.has(id.toLowerCase())
                ? `${getCellDisplayName(id) || id}（${t('calculationParameters.manager.directInterrupt')}）`
                : (getCellDisplayName(id) || id),
            kind: trackNames.length > 0 ? 'track' : 'cell',
            trackNames,
        }
    })
})
const occupancyGanttEmptyText = computed(() => selectedRouteId.value
    ? t('calculationParameters.occupancy.emptyCells')
    : t('calculationParameters.occupancy.selectRoute'))
const calcBodyStyle = computed(() => ({
    '--calc-route-pane-width': `${routePaneWidth.value}px`,
    '--calc-param-pane-width': `${paramPaneWidth.value}px`,
}))
const calcCenterStyle = computed(() => (
    layoutPaneHeight.value > 0
        ? { gridTemplateRows: `${layoutPaneHeight.value}px 8px minmax(150px, 1fr)` }
        : {}
))

let stationSchemeLoadVersion = 0
let disposed = false
let layoutLoadVersion = 0
let routeLoadVersion = 0
let routeEndLoadVersion = 0
let routeTimeLoadVersion = 0
let pendingRouteTimeSave: Promise<void> | null = null
let activationVersion = 0
let routeParameterScope = ''
const parameterScopeKey = () => JSON.stringify([selectedInstanceId.value, currentStationSchemeId.value, selectedParameterSetID.value])
const routeTimeBaseline = ref('')
function routeTimeDraftSnapshot(start = uniformStartOccupationShift.value, end = uniformEndOccupationShift.value) {
    return JSON.stringify([routeTimes.value, routeOperationTimeS.value, start, end])
}
function rememberRouteTimeBaseline() {
    routeTimeBaseline.value = routeTimeDraftSnapshot(getUniformRouteTimeShift('startOccupationShift'), getUniformRouteTimeShift('endOccupationShift'))
}
const hasParameterDraft = computed(() => savingRouteTimes.value || creatingRouteTimes.value || batchSettingRouteTimes.value
    || batchSetDialogVisible.value || batchRouteListDialogVisible.value
    || !!selectedRouteId.value && routeTimeDraftSnapshot() !== routeTimeBaseline.value)

function readString(source: any, ...keys: string[]) {
    for (const key of keys) {
        const value = source?.[key]
        if (value !== undefined && value !== null) return String(value)
    }
    return ''
}

function normalizeStationRouteType(type: string) {
    return String(type || '').trim().replace(/[\s_-]/g, '').toLowerCase()
}

function getStationRouteTypeLabelKey(type: string): string {
    return stationRouteTypeLabelKeys[normalizeStationRouteType(type)] || ''
}

function getStationRouteTypeLabel(type: string): string {
    const routeType = String(type || '').trim()
    if (!routeType) return ''

    const labelKey = getStationRouteTypeLabelKey(routeType)
    return labelKey ? t(labelKey) : routeType
}

function routeTypeValuesMatch(selectedType: string, routeType: string) {
    const selectedText = String(selectedType || '').trim()
    const routeText = String(routeType || '').trim()
    if (!selectedText) return true
    if (selectedText === routeText) return true

    const selectedLabelKey = getStationRouteTypeLabelKey(selectedText)
    const routeLabelKey = getStationRouteTypeLabelKey(routeText)
    return Boolean(selectedLabelKey && routeLabelKey && selectedLabelKey === routeLabelKey)
}

function buildRouteTypeFilterOptions(values: unknown[]): RouteListSelectOption[] {
    const optionsByKey = new Map<string, RouteListSelectOption>()
    for (const id of normalizeRouteListValues(values)) {
        const labelKey = getStationRouteTypeLabelKey(id)
        const key = labelKey || `raw:${id}`
        if (!optionsByKey.has(key)) optionsByKey.set(key, { id, name: getStationRouteTypeLabel(id) || id })
    }
    return [...optionsByKey.values()]
}

function getStationRouteHighlightColor(type: string) {
    const normalizedType = normalizeStationRouteType(type)
    if (normalizedType === 'arrival' || normalizedType === '接车' || normalizedType === '接车进路') return routeHighlightColors.arrival
    if (normalizedType === 'departure' || normalizedType === '发车' || normalizedType === '发车进路') return routeHighlightColors.departure
    if (['through', 'pass', '通过', '通过进路'].includes(normalizedType)) return routeHighlightColors.through
    if (normalizedType === 'locomotive' || normalizedType === '机车出入段' || normalizedType === '机车出入段进路' || normalizedType === '机车走行') return routeHighlightColors.locomotive
    if (normalizedType === 'dwelling' || normalizedType === '停留' || normalizedType === '停留进路') return routeHighlightColors.dwelling
    return routeHighlightColors.shunting
}

function createEmptyRouteObjectOptions(): RouteObjectOptionMap {
    return { nodeList: [], linkList: [], switchList: [], cellList: [], signalList: [] }
}

function createEmptyRouteFilters(): StationRouteFilters {
    return { types: [], startNodeIds: [], endNodeIds: [], nodeIds: [], linkIds: [], cellIds: [], switchIds: [], signalIds: [] }
}

function parseRouteIdText(value: unknown): string[] {
    const text = String(value || '').trim()
    if (!text) return []
    try {
        const parsed = JSON.parse(text)
        if (Array.isArray(parsed)) return parsed.map((id) => String(id).trim()).filter(Boolean)
    } catch {}
    return text.split(/(?:\s*->\s*)|(?:\s*[,\n;]\s*)|\s+/).map((id) => id.trim()).filter(Boolean)
}

function normalizeRouteListValues(values: unknown[]): string[] {
    const seen = new Set<string>()
    return values.map((value) => String(value ?? '').trim()).filter((id) => id && !seen.has(id) && seen.add(id))
}

function normalizeRouteListOption(item: any): RouteListSelectOption | null {
    const id = readString(item, 'id', 'ID').trim()
    if (!id) return null
    return { id, name: readString(item, 'name', 'Name').trim() || id }
}

function buildRouteListOptions(...sources: any[]): RouteListSelectOption[] {
    const optionsById = new Map<string, RouteListSelectOption>()
    for (const source of sources) {
        for (const item of Array.isArray(source) ? source : []) {
            const option = normalizeRouteListOption(item)
            if (option && !optionsById.has(option.id)) optionsById.set(option.id, option)
        }
    }
    return [...optionsById.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

function buildRouteObjectOptions(data: any): RouteObjectOptionMap {
    return {
        nodeList: buildRouteListOptions(data?.nodes),
        linkList: buildRouteListOptions(data?.tracks, data?.links),
        switchList: buildRouteListOptions(data?.switches),
        cellList: buildRouteListOptions(data?.cells),
        signalList: buildRouteListOptions(data?.signals),
    }
}

function getRouteFilterReferencedIds(field: StationRouteObjectFilterField) {
    if (field === 'startNodeIds') return stationRoutes.value.map((route) => route.startNodeID)
    if (field === 'endNodeIds') return stationRoutes.value.map((route) => route.endNodeID)
    if (field === 'nodeIds') return stationRoutes.value.flatMap((route) => [route.startNodeID, route.endNodeID, ...parseRouteIdText(route.nodeList)])
    if (field === 'linkIds') return stationRoutes.value.flatMap((route) => parseRouteIdText(route.linkList))
    if (field === 'cellIds') return stationRoutes.value.flatMap((route) => parseRouteIdText(route.cellList))
    if (field === 'switchIds') return stationRoutes.value.flatMap((route) => parseRouteIdText(route.switchList))
    return stationRoutes.value.flatMap((route) => parseRouteIdText(route.signalList))
}

function getRouteFilterSelectOptions(control: RouteFilterControl) {
    const optionsById = new Map<string, RouteListSelectOption>()
    for (const option of routeObjectOptions.value[control.optionField]) optionsById.set(option.id, option)
    for (const id of normalizeRouteListValues([...getRouteFilterReferencedIds(control.field), ...routeFilters.value[control.field]])) {
        if (!optionsById.has(id)) optionsById.set(id, { id, name: id })
    }
    return [...optionsById.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

function clearRouteFilters() {
    routeFilters.value = createEmptyRouteFilters()
    clearRouteQuickFilters()
}

function clearRouteQuickFilters() {
    routeQuickTypeFilter.value = ''
    routeQuickStartRouteEndIds.value = []
    routeQuickEndRouteEndIds.value = []
}

function routeMatchesScalarFilter(selectedIds: string[], value: string) {
    return selectedIds.length === 0 || selectedIds.includes(String(value || '').trim())
}

function routeMatchesTypeFilter(selectedTypes: string[], routeType: string) {
    return selectedTypes.length === 0 || selectedTypes.some((selectedType) => routeTypeValuesMatch(selectedType, routeType))
}

function routeMatchesListFilter(selectedIds: string[], routeIds: string[]) {
    if (selectedIds.length === 0) return true
    const routeIdSet = new Set(normalizeRouteListValues(routeIds))
    return selectedIds.some((id) => routeIdSet.has(id))
}

function getStationRouteEndIdByNodeId(nodeID: string) {
    return stationRouteEndByBindingNodeId.value.get(String(nodeID || '').trim())?.id || ''
}

function routeMatchesQuickFilters(route: StationRoute) {
    return routeMatchesTypeFilter(routeQuickTypeFilter.value ? [routeQuickTypeFilter.value] : [], route.type) &&
        routeMatchesScalarFilter(routeQuickStartRouteEndIds.value, getStationRouteEndIdByNodeId(route.startNodeID)) &&
        routeMatchesScalarFilter(routeQuickEndRouteEndIds.value, getStationRouteEndIdByNodeId(route.endNodeID))
}

function routeMatchesFilters(route: StationRoute) {
    const filters = routeFilters.value
    return routeMatchesQuickFilters(route) &&
        routeMatchesTypeFilter(filters.types, route.type) &&
        routeMatchesScalarFilter(filters.startNodeIds, route.startNodeID) &&
        routeMatchesScalarFilter(filters.endNodeIds, route.endNodeID) &&
        routeMatchesListFilter(filters.nodeIds, [route.startNodeID, route.endNodeID, ...parseRouteIdText(route.nodeList)]) &&
        routeMatchesListFilter(filters.linkIds, parseRouteIdText(route.linkList)) &&
        routeMatchesListFilter(filters.cellIds, parseRouteIdText(route.cellList)) &&
        routeMatchesListFilter(filters.switchIds, parseRouteIdText(route.switchList)) &&
        routeMatchesListFilter(filters.signalIds, parseRouteIdText(route.signalList))
}

function normalizeStationSchemeOption(item: any): StationSchemeOption | null {
    const id = readString(item, 'id', 'ID').trim()
    if (!id) return null
    return { id, name: readString(item, 'name', 'Name').trim() || id }
}

function normalizeBooleanFlag(value: unknown, fallback = false) {
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') return value !== 0
    if (typeof value === 'string') {
        const text = value.trim().toLowerCase()
        if (['true', '1', 'yes', 'y'].includes(text)) return true
        if (['false', '0', 'no', 'n'].includes(text)) return false
    }
    return fallback
}

function normalizeStationRoute(item: any): StationRoute | null {
    const id = readString(item, 'id', 'ID').trim()
    if (!id) return null
    return {
        instanceID: readString(item, 'instanceID', 'InstanceID').trim(),
        stationSchemeID: readString(item, 'stationSchemeID', 'StationSchemeID').trim(),
        id,
        type: readString(item, 'type', 'Type').trim(),
        description: readString(item, 'description', 'Description').trim(),
        nodeList: readString(item, 'nodeList', 'NodeList').trim(),
        linkList: readString(item, 'linkList', 'LinkList').trim(),
        switchList: readString(item, 'switchList', 'SwitchList').trim(),
        cellList: readString(item, 'cellList', 'CellList').trim(),
        interruptCellList: readString(item, 'interruptCellList', 'InterruptCellList').trim(),
        signalList: readString(item, 'signalList', 'SignalList').trim(),
        allowanceTags: readString(item, 'allowanceTags', 'AllowanceTags').trim(),
        forbiddenTags: readString(item, 'forbiddenTags', 'ForbiddenTags').trim(),
        startNodeID: readString(item, 'startNodeID', 'StartNodeID').trim(),
        endNodeID: readString(item, 'endNodeID', 'EndNodeID').trim(),
        occupancyTimeConfigured: normalizeBooleanFlag(
            item?.occupancyTimeConfigured ??
            item?.OccupancyTimeConfigured ??
            item?.hasOccupancyTime ??
            item?.HasOccupancyTime ??
            item?.occupancyConfigured ??
            item?.OccupancyConfigured,
        ),
    }
}

function normalizeStationRouteEndOption(item: any): StationRouteEndOption | null {
    const id = readString(item, 'id', 'ID').trim()
    const bindingNodeID = readString(item, 'bindingNodeID', 'BindingNodeID').trim()
    if (!id || !bindingNodeID) return null
    return {
        instanceID: readString(item, 'instanceID', 'InstanceID').trim(),
        stationSchemeID: readString(item, 'stationSchemeID', 'StationSchemeID').trim(),
        id,
        bindingNodeID,
        type: readString(item, 'type', 'Type').trim(),
        segmentTag: readString(item, 'segmentTag', 'SegmentTag').trim(),
        sidingTag: readString(item, 'sidingTag', 'SidingTag').trim(),
    }
}

function getStationRouteEndDisplayName(routeEnd: StationRouteEndOption | null) {
    if (!routeEnd) return ''
    const tag = `${routeEnd.segmentTag || ''}${routeEnd.sidingTag || ''}`.trim()
    return tag ? `${tag} (${routeEnd.id})` : routeEnd.id
}

function routeHasOccupancyTime(route: StationRoute) {
    return route.occupancyTimeConfigured
}

function normalizeNullableInteger(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null
    const number = Number(value)
    return Number.isFinite(number) ? Math.trunc(number) : null
}

function normalizeStationRouteTime(item: any): StationRouteTime | null {
    const cellID = readString(item, 'cellID', 'CellID').trim()
    if (!cellID) return null
    return {
        instanceID: readString(item, 'instanceID', 'InstanceID').trim(),
        stationSchemeID: readString(item, 'stationSchemeID', 'StationSchemeID').trim(),
        routeID: readString(item, 'routeID', 'RouteID').trim(),
        trainTypeID: readString(item, 'trainTypeID', 'TrainTypeID').trim(),
        cellID,
        startOccupationShift: normalizeNullableInteger(item?.startOccupationShift ?? item?.StartOccupationShift),
        endOccupationShift: normalizeNullableInteger(item?.endOccupationShift ?? item?.EndOccupationShift),
        isInterruptCell: normalizeBooleanFlag(item?.isInterruptCell ?? item?.IsInterruptCell),
    }
}

function getRouteTimeDefaultWindow(rows: StationRouteTime[], interruptCellSet: Set<string>) {
    const routeRows = rows.filter((row) => !interruptCellSet.has(row.cellID.toLowerCase()))
    const startValues = routeRows
        .map((row) => normalizeNullableInteger(row.startOccupationShift))
        .filter((value): value is number => value !== null)
    const endValues = routeRows
        .map((row) => normalizeNullableInteger(row.endOccupationShift))
        .filter((value): value is number => value !== null)
    return {
        startOccupationShift: startValues.length > 0 ? Math.min(...startValues) : 0,
        endOccupationShift: endValues.length > 0 ? Math.max(...endValues) : 0,
    }
}

function fillInterruptRouteTime(
    row: StationRouteTime,
    interruptCellSet: Set<string>,
    defaultWindow: { startOccupationShift: number; endOccupationShift: number },
): StationRouteTime {
    const isInterruptCell = row.isInterruptCell || interruptCellSet.has(row.cellID.toLowerCase())
    if (!isInterruptCell) return { ...row, isInterruptCell }

    const startOccupationShift = normalizeNullableInteger(row.startOccupationShift)
    const endOccupationShift = normalizeNullableInteger(row.endOccupationShift)
    const hasDefaultZeroShift =
        (startOccupationShift ?? 0) === 0 &&
        (endOccupationShift ?? 0) === 0 &&
        (defaultWindow.startOccupationShift !== 0 || defaultWindow.endOccupationShift !== 0)
    return {
        ...row,
        startOccupationShift: hasDefaultZeroShift
            ? defaultWindow.startOccupationShift
            : (startOccupationShift ?? defaultWindow.startOccupationShift),
        endOccupationShift: hasDefaultZeroShift
            ? defaultWindow.endOccupationShift
            : (endOccupationShift ?? defaultWindow.endOccupationShift),
        isInterruptCell,
    }
}

function mergeRouteTimesWithSelectedRouteCells(rows: StationRouteTime[], includeMissingCells = rows.length > 0) {
    const cellIDs = selectedRouteOccupancyCellIds.value
    const interruptCellSet = new Set(selectedRouteInterruptCellIds.value.map((id) => id.toLowerCase()))
    const defaultWindow = getRouteTimeDefaultWindow(rows, interruptCellSet)
    if (cellIDs.length === 0) {
        return rows.map((row) => fillInterruptRouteTime(row, interruptCellSet, defaultWindow))
    }

    const usedIndexes = new Set<number>()
    const mergedRows: StationRouteTime[] = []
    cellIDs.forEach((cellID) => {
        const lowerCellID = cellID.toLowerCase()
        const rowIndex = rows.findIndex((row, index) => !usedIndexes.has(index) && row.cellID.toLowerCase() === lowerCellID)
        if (rowIndex >= 0) {
            const row = rows[rowIndex]
            if (!row) return
            usedIndexes.add(rowIndex)
            mergedRows.push(fillInterruptRouteTime({
                ...row,
                cellID,
                isInterruptCell: row.isInterruptCell || interruptCellSet.has(lowerCellID),
            }, interruptCellSet, defaultWindow))
            return
        }

        if (includeMissingCells) {
            mergedRows.push({
                instanceID: selectedInstanceId.value,
                stationSchemeID: currentStationSchemeId.value.trim(),
                routeID: selectedRouteId.value,
                trainTypeID: '',
                calculationParameterSetID: selectedParameterSetID.value,
                cellID,
                startOccupationShift: interruptCellSet.has(lowerCellID) ? defaultWindow.startOccupationShift : 0,
                endOccupationShift: interruptCellSet.has(lowerCellID) ? defaultWindow.endOccupationShift : 0,
                isInterruptCell: interruptCellSet.has(lowerCellID),
            })
        }
    })

    if (cellIDs.length === 0) {
        rows.forEach((row, index) => {
            if (usedIndexes.has(index)) return
            mergedRows.push(fillInterruptRouteTime({
                ...row,
                isInterruptCell: row.isInterruptCell || interruptCellSet.has(row.cellID.toLowerCase()),
            }, interruptCellSet, defaultWindow))
        })
    }
    return mergedRows
}

function getUniformRouteTimeShift(field: 'startOccupationShift' | 'endOccupationShift') {
    if (routeTimes.value.length === 0) return 0
    const first = routeTimes.value[0]?.[field] ?? null
    return routeTimes.value.every((row) => row[field] === first) ? first : null
}

function syncUniformShiftDraftFromRows() {
    uniformStartOccupationShift.value = getUniformRouteTimeShift('startOccupationShift')
    uniformEndOccupationShift.value = getUniformRouteTimeShift('endOccupationShift')
}

function setSelectedRouteOccupancyConfigured(configured: boolean) {
    const route = selectedStationRoute.value
    if (route) route.occupancyTimeConfigured = configured
}

function getCellDisplayName(cellID: string) {
    const id = String(cellID || '').trim()
    if (!id) return ''
    const cell = layoutCells.value.find((item) => String(item.id || '').trim() === id)
    return String(cell?.name || id)
}

function getLayoutTrackItems() {
    const data = layoutData.value || {}
    return [
        ...(Array.isArray(data.tracks) ? data.tracks : []),
        ...(Array.isArray(data.links) ? data.links : []),
    ]
}

function getLinkDisplayName(linkID: string) {
    const id = String(linkID || '').trim()
    if (!id) return ''
    const link = mapById(getLayoutTrackItems()).get(id)
    return readString(link, 'name', 'Name').trim() || id
}

function openTractionCalculationDialog() {
    if (!selectedStationRoute.value) {
        ElMessage.warning(t('calculationParameters.manager.messages.selectRoute'))
        return
    }
    tractionDialogVisible.value = true
}

function handleGanttTimeChange(change: GanttTimeChange) {
    const row = routeTimes.value[change.timeIndex]
    if (operationTimeDisabled.value || !row || row.cellID !== change.cellID) return
    row.startOccupationShift = change.startOccupationShift
    row.endOccupationShift = change.endOccupationShift
    syncUniformShiftDraftFromRows()
    return saveRouteTimes()
}

function changeOperationTime(value: number | null | undefined) {
    if (operationTimeDisabled.value) return
    routeOperationTimeS.value = value ?? null
    return saveRouteTimes()
}

function changeRouteTimeShift(row: StationRouteTime, field: 'startOccupationShift' | 'endOccupationShift', value: number | null | undefined) {
    if (operationTimeDisabled.value || !routeTimes.value.includes(row)) return
    row[field] = normalizeNullableInteger(value)
    syncUniformShiftDraftFromRows()
    return saveRouteTimes()
}

function applyUniformRouteTimeShifts() {
    if (!canApplyUniformRouteTimes.value) return
    const startShift = normalizeNullableInteger(uniformStartOccupationShift.value)
    const endShift = normalizeNullableInteger(uniformEndOccupationShift.value)
    routeTimes.value = routeTimes.value.map((row) => ({
        ...row,
        startOccupationShift: startShift,
        endOccupationShift: endShift,
    }))
    syncUniformShiftDraftFromRows()
    return saveRouteTimes()
}

function openBatchSetDialog() {
    if (!selectedInstanceId.value || !currentStationSchemeId.value.trim()) {
        ElMessage.warning(t('calculationParameters.batchSet.selectScheme'))
        return
    }
    if (!routeTypeSummaries.value.some(summary => summary.routes.length > 0)) {
        ElMessage.warning(t('calculationParameters.batchSet.empty'))
        return
    }

    const previousByType = new Map(batchRouteTimeSettings.value.map((setting) => [setting.type, setting]))
    batchRouteTimeSettings.value = routeTypeSummaries.value.map(({ type, routes }) => {
        const previous = previousByType.get(type)
        const availableRouteIds = new Set(routes.map((route) => route.id))
        return {
            type,
            selected: routes.length > 0 && (previous?.selected ?? false),
            routeCount: routes.length,
            routes,
            selectedRouteIds: previous && previous.routeCount > 0
                ? previous.selectedRouteIds.filter((routeId) => availableRouteIds.has(routeId))
                : routes.map((route) => route.id),
            operationTimeS: previous?.operationTimeS ?? null,
            startOccupationShift: previous?.startOccupationShift ?? 0,
            endOccupationShift: previous?.endOccupationShift ?? 0,
        }
    })
    batchSetDialogVisible.value = true
}

function toggleAllBatchRouteTypes(value: unknown) {
    if (batchSettingRouteTimes.value) return
    for (const setting of batchRouteTimeSettings.value) setting.selected = value === true && setting.routeCount > 0
}

function openBatchRouteList(type: string) {
    activeBatchRouteType.value = type
    batchRouteListDialogVisible.value = true
}

function toggleActiveBatchRouteListAll(value: unknown) {
    const setting = activeBatchRouteSetting.value
    if (!setting) return
    setting.selectedRouteIds = value === true ? setting.routes.map((route) => route.id) : []
}

function readResponseCount(source: any, ...keys: string[]) {
    for (const key of keys) {
        const value = Number(source?.[key])
        if (Number.isFinite(value)) return value
    }
    return 0
}

async function applyBatchSetRouteTimes() {
    if (batchSettingRouteTimes.value) return
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    const calculationParameterSetID = selectedParameterSetID.value
    if (!instanceID || !stationSchemeID) {
        ElMessage.warning(t('calculationParameters.batchSet.selectScheme'))
        return
    }
    if (batchRouteTimeSettings.value.length === 0) {
        ElMessage.warning(t('calculationParameters.batchSet.empty'))
        return
    }
    const selectedSettings = selectedBatchRouteSettings.value
    if (selectedSettings.length === 0) {
        ElMessage.warning(t('calculationParameters.batchSet.emptySelection'))
        return
    }
    if (selectedSettings.some(setting => setting.operationTimeS != null
        && (!Number.isFinite(setting.operationTimeS) || setting.operationTimeS < 0))) {
        ElMessage.warning(t('calculationParameters.batchSet.invalidOperationTime'))
        return
    }

    const loadVersion = ++routeTimeLoadVersion
    loadingRouteTimes.value = false
    batchSettingRouteTimes.value = true
    try {
        const response = await axios.put('/StationLayout/BatchSetStationRouteTimes', {
            instanceID,
            stationSchemeID,
            trainTypeID: '',
            calculationParameterSetID,
            settings: selectedSettings.flatMap(setting => {
                // Keep the API's exact stored type when a displayed category combines legacy aliases.
                const selected = new Set(setting.selectedRouteIds), routesByType = new Map<string, string[]>()
                for (const route of setting.routes) {
                    if (!selected.has(route.id)) continue
                    const routes = routesByType.get(route.type) ?? []
                    routes.push(route.id)
                    routesByType.set(route.type, routes)
                }
                return [...routesByType].map(([type, routeIDs]) => ({
                    type,
                    routeIDs,
                    ...(setting.operationTimeS == null ? {} : { operationTimeS: setting.operationTimeS }),
                    startOccupationShift: normalizeNullableInteger(setting.startOccupationShift),
                    endOccupationShift: normalizeNullableInteger(setting.endOccupationShift),
                }))
            }),
        })
        if (loadVersion !== routeTimeLoadVersion || instanceID !== selectedInstanceId.value
            || stationSchemeID !== currentStationSchemeId.value.trim() || calculationParameterSetID !== selectedParameterSetID.value) return
        batchSetDialogVisible.value = false
        ElMessage.success(t('calculationParameters.batchSet.success', {
            routeCount: readResponseCount(response.data, 'routeCount', 'RouteCount'),
            rowCount: readResponseCount(response.data, 'rowCount', 'RowCount'),
        }))
        await loadStationRoutes()
        if (selectedRouteId.value) await loadRouteTimes()
    } catch (error) {
        if (loadVersion !== routeTimeLoadVersion || instanceID !== selectedInstanceId.value
            || stationSchemeID !== currentStationSchemeId.value.trim() || calculationParameterSetID !== selectedParameterSetID.value) return
        console.error('Failed to batch set station route times:', error)
        ElMessage.error(t('calculationParameters.batchSet.failed'))
    } finally {
        batchSettingRouteTimes.value = false
    }
}

function getLayoutDisplayStyles(data: any) {
    const styles = data?.metadata?.displayStyles
    return styles && typeof styles === 'object' && !Array.isArray(styles) ? styles : {}
}

function getLayoutGridSettings(data: any) {
    const settings = data?.metadata?.gridSettings
    return settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {}
}

function getLayoutGridSpacing(data: any) {
    const settings = getLayoutGridSettings(data)
    const value = Number(settings.spacing ?? settings.Spacing ?? 20)
    return Number.isFinite(value) && value > 0 ? value : 20
}

function getLayoutGridVisible(data: any) {
    const settings = getLayoutGridSettings(data)
    const value = settings.showGrid ?? settings.ShowGrid
    if (typeof value === 'boolean') return value
    if (typeof value === 'string') return !['false', '0', 'no'].includes(value.toLowerCase())
    return true
}

function getLayoutCells(data: any) {
    return (Array.isArray(data?.cells) ? data.cells : [])
        .map((cell: any) => ({
            id: readString(cell, 'id', 'ID').trim(),
            name: readString(cell, 'name', 'Name').trim() || readString(cell, 'id', 'ID').trim(),
            linkIDList: readString(cell, 'linkIDList', 'LinkIDList').trim(),
        }))
        .filter((cell: any) => cell.id || cell.name || cell.linkIDList)
}

function toFiniteNumber(value: unknown) {
    const number = Number(value)
    return Number.isFinite(number) ? number : 0
}

function createEmptyRect(): DataRect {
    return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
}

function isRectEmpty(rect: DataRect) {
    return !Number.isFinite(rect.minX) || !Number.isFinite(rect.minY) || !Number.isFinite(rect.maxX) || !Number.isFinite(rect.maxY)
}

function includePoint(rect: DataRect, point: any) {
    if (!point) return
    const x = Number(point.x ?? point.X)
    const y = Number(point.y ?? point.Y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    rect.minX = Math.min(rect.minX, x)
    rect.minY = Math.min(rect.minY, y)
    rect.maxX = Math.max(rect.maxX, x)
    rect.maxY = Math.max(rect.maxY, y)
}

function includeTrack(rect: DataRect, track: any) {
    includePoint(rect, { x: track?.x1 ?? track?.X1, y: track?.y1 ?? track?.Y1 })
    includePoint(rect, { x: track?.x2 ?? track?.X2, y: track?.y2 ?? track?.Y2 })
}

function mapById(items: any[]) {
    return new Map((Array.isArray(items) ? items : []).map((item) => [readString(item, 'id', 'ID').trim(), item]))
}

function buildRouteDataRect(route: StationRoute | null) {
    if (!route) return null
    const data = layoutData.value || {}
    const rect = createEmptyRect()
    const nodesById = mapById(data.nodes)
    const tracksById = mapById(data.tracks || data.links)
    const switchesById = mapById(data.switches)
    const signalsById = mapById(data.signals)
    const cellsById = mapById(data.cells)

    for (const id of normalizeRouteListValues([route.startNodeID, route.endNodeID, ...parseRouteIdText(route.nodeList)])) {
        includePoint(rect, nodesById.get(id))
    }
    for (const id of parseRouteIdText(route.linkList)) includeTrack(rect, tracksById.get(id))
    for (const id of parseRouteIdText(route.switchList)) includePoint(rect, switchesById.get(id)?.position)
    for (const id of parseRouteIdText(route.signalList)) includePoint(rect, signalsById.get(id)?.position)
    for (const cellId of parseRouteIdText(route.cellList)) {
        for (const linkId of parseRouteIdText(readString(cellsById.get(cellId), 'linkIDList', 'LinkIDList'))) {
            includeTrack(rect, tracksById.get(linkId))
        }
    }

    return isRectEmpty(rect) ? null : rect
}

function fitDataRectInLayout(rect: DataRect | null, options: { screenMargin?: number; padding?: number } = {}) {
    if (!rect) return
    const screenMargin = Math.max(0, Number(options.screenMargin ?? 72))
    const viewport = layoutViewportRef.value
    if (viewport) {
        const width = Math.max(1, rect.maxX - rect.minX)
        const height = Math.max(1, rect.maxY - rect.minY)
        const scale = Math.max(0.25, Math.min(4, Math.min((viewport.clientWidth - screenMargin * 2) / width, (viewport.clientHeight - screenMargin * 2) / height)))
        layoutScaleX.value = Number(scale.toFixed(2))
        layoutScaleY.value = Number(scale.toFixed(2))
    }
    nextTick(() => stationLayoutEditorRef.value?.scrollDataRectIntoView(rect, {
        screenMargin,
        padding: options.padding ?? 180,
    }))
}

function fitRouteInLayout(rect: DataRect | null) {
    fitDataRectInLayout(rect, { screenMargin: 72, padding: 180 })
}

function toggleLayoutFreeZoom() {
    return stationLayoutEditorRef.value?.toggleFreeZoom?.(layoutViewportRef.value, (scaleX: number, scaleY: number) => {
        layoutScaleX.value = scaleX
        layoutScaleY.value = scaleY
    }) ?? false
}

function fitFullLayout() {
    return stationLayoutEditorRef.value?.fitFullView?.(layoutViewportRef.value, (scale: number) => {
        layoutScaleX.value = scale
        layoutScaleY.value = scale
    }) ?? false
}

function selectStationRoute(row: StationRoute) {
    if (selectedRouteId.value !== row.id) {
        routeTimes.value = []; routeOperationTimeS.value = null
        syncUniformShiftDraftFromRows()
        rememberRouteTimeBaseline()
    }
    selectedRouteId.value = row.id
    fitRouteInLayout(buildRouteDataRect(row))
    void loadRouteTimes()
}

function selectStationRouteById(id: string) {
    const row = stationRoutes.value.find((item) => item.id === id) || stationRoutes.value[0]
    if (row) selectStationRoute(row)
    else { selectedRouteId.value = ''; void loadRouteTimes() }
}

function clearLayout() {
    layoutDisplayStyles.value = {}
    layoutCells.value = []
    layoutData.value = {}
    layoutGridSpacing.value = 20
    layoutScaleX.value = 1
    layoutScaleY.value = 1
    showLayoutGrid.value = true
    showLayoutNodes.value = true
    showLayoutCurveArc.value = true
    showLayoutCellNames.value = false
    routeObjectOptions.value = createEmptyRouteObjectOptions()
    stationLayoutEditorRef.value?.clearElements()
}

function clearStationRoutes() {
    routeLoadVersion++
    routeTimeLoadVersion++
    loadingRoutes.value = false
    loadingRouteTimes.value = false
    routeParameterScope = ''
    stationRoutes.value = []
    selectedRouteId.value = ''
    routeTimes.value = []; routeOperationTimeS.value = null
    syncUniformShiftDraftFromRows()
    rememberRouteTimeBaseline()
    clearRouteFilters()
}

function clearStationRouteEnds() {
    routeEndLoadVersion++
    stationRouteEndOptions.value = []
    loadingRouteEnds.value = false
    routeQuickStartRouteEndIds.value = []
    routeQuickEndRouteEndIds.value = []
}

async function loadStationSchemes() {
    const instanceID = selectedInstanceId.value
    const requestedSchemeId = currentStationSchemeId.value
    const loadVersion = ++stationSchemeLoadVersion
    if (!instanceID) {
        stationSchemeOptions.value = []
        loadingStationSchemes.value = false
        return
    }
    loadingStationSchemes.value = true
    try {
        const response = await axios.get('/StationLayout/GetStationSchemes', { params: { instanceID } })
        if (loadVersion !== stationSchemeLoadVersion || instanceID !== selectedInstanceId.value) return
        stationSchemeOptions.value = (Array.isArray(response.data) ? response.data : []).map(normalizeStationSchemeOption).filter((item): item is StationSchemeOption => item !== null)
        // Other cached tabs can own drafts even when this page is clean.
        if (!requestedSchemeId && currentStationSchemeId.value === requestedSchemeId && stationSchemeOptions.value[0]) {
            currentStationSchemeId.value = stationSchemeOptions.value[0].id
        }
    } catch (error) {
        if (loadVersion !== stationSchemeLoadVersion || instanceID !== selectedInstanceId.value) return
        console.error('Failed to load calculation parameter station schemes:', error)
        ElMessage.error(t('stationLayout.messages.loadSchemesFailed'))
    } finally {
        if (loadVersion === stationSchemeLoadVersion) loadingStationSchemes.value = false
    }
}

async function loadLayout(options: { preserveDraft?: boolean } = {}) {
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    if (!instanceID || !stationSchemeID) {
        layoutLoadVersion++
        clearLayout()
        loadingData.value = false
        return
    }
    const loadVersion = ++layoutLoadVersion
    loadingData.value = true
    try {
        const params: Record<string, string> = { instanceID }
        if (stationSchemeID) params.stationSchemeID = stationSchemeID
        const response = await axios.post('/StationLayout/GetJson', null, { params })
        if (loadVersion !== layoutLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return
        currentStationSchemeId.value = readString(response.data?.metadata, 'stationSchemeID', 'StationSchemeID').trim() || currentStationSchemeId.value
        layoutData.value = response.data || {}
        layoutDisplayStyles.value = getLayoutDisplayStyles(response.data)
        layoutCells.value = getLayoutCells(response.data)
        layoutGridSpacing.value = getLayoutGridSpacing(response.data)
        showLayoutGrid.value = getLayoutGridVisible(response.data)
        routeObjectOptions.value = buildRouteObjectOptions(response.data)
        await nextTick()
        if (loadVersion !== layoutLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return
        stationLayoutEditorRef.value?.loadDataFromJson(response.data)
    } catch (error) {
        if (loadVersion !== layoutLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return
        console.error('Failed to load calculation parameter layout:', error)
        if (!options.preserveDraft) clearLayout()
        ElMessage.error(t('routeDesign.messages.loadFailed'))
    } finally {
        if (loadVersion === layoutLoadVersion && instanceID === selectedInstanceId.value && stationSchemeID === currentStationSchemeId.value) loadingData.value = false
    }
}

async function loadStationRoutes(preferredRouteId = '', options: { preserveDraft?: boolean } = {}) {
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    const calculationParameterSetID = selectedParameterSetID.value
    if (!instanceID || !stationSchemeID) {
        clearStationRoutes()
        return
    }
    const loadVersion = ++routeLoadVersion
    routeParameterScope = parameterScopeKey()
    const update = capacityStore.routeOccupancyUpdate
    const notifiedRoute = update?.instanceID === instanceID && update.stationSchemeID === stationSchemeID
        && update.calculationParameterSetID === calculationParameterSetID ? update.routeIDs[0] || '' : ''
    const previousId = preferredRouteId || selectedRouteId.value || notifiedRoute
    const isCurrent = () => loadVersion === routeLoadVersion && instanceID === selectedInstanceId.value
        && stationSchemeID === currentStationSchemeId.value.trim() && calculationParameterSetID === selectedParameterSetID.value
    loadingRoutes.value = true
    try {
        const response = await axios.get('/StationLayout/GetStationRoutes', { params: { instanceID, stationSchemeID, calculationParameterSetID } })
        if (!isCurrent()) return
        stationRoutes.value = (Array.isArray(response.data) ? response.data : []).map(normalizeStationRoute).filter((item): item is StationRoute => item !== null)
        await nextTick()
        if (!isCurrent()) return
        if (options.preserveDraft) {
            if (!hasParameterDraft.value) {
                const route = stationRoutes.value.find(item => item.id === selectedRouteId.value) || stationRoutes.value[0]
                selectedRouteId.value = route?.id || ''
                await loadRouteTimes({ preserveDraft: true })
            }
        } else selectStationRouteById(previousId)
    } catch (error) {
        if (!isCurrent()) return
        console.error('Failed to load calculation parameter routes:', error)
        if (!options.preserveDraft) {
            stationRoutes.value = []
            selectedRouteId.value = ''
            routeTimeLoadVersion++
            loadingRouteTimes.value = false
            routeTimes.value = []; routeOperationTimeS.value = null
            syncUniformShiftDraftFromRows()
            rememberRouteTimeBaseline()
        }
        ElMessage.error(t('routeDesign.stationRoute.messages.loadFailed'))
    } finally {
        if (loadVersion === routeLoadVersion) loadingRoutes.value = false
    }
}

async function loadStationRouteEnds(options: { preserveDraft?: boolean } = {}) {
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    if (!instanceID || !stationSchemeID) {
        clearStationRouteEnds()
        return
    }

    const loadVersion = ++routeEndLoadVersion
    loadingRouteEnds.value = true
    try {
        const response = await axios.get('/StationLayout/GetStationRouteEnds', {
            params: { instanceID, stationSchemeID },
        })
        if (loadVersion !== routeEndLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value.trim()) return
        stationRouteEndOptions.value = (Array.isArray(response.data) ? response.data : [])
            .map(normalizeStationRouteEndOption)
            .filter((item): item is StationRouteEndOption => item !== null)
    } catch (error) {
        if (loadVersion !== routeEndLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value.trim()) return
        console.error('Failed to load calculation parameter route ends:', error)
        if (!options.preserveDraft) stationRouteEndOptions.value = []
        ElMessage.error(t('routeDesign.routeEnd.messages.loadFailed'))
    } finally {
        if (loadVersion === routeEndLoadVersion) loadingRouteEnds.value = false
    }
}

function fitOccupancyGanttAfterLoad(loadVersion: number) {
    // Fit the rendered data once without enabling continuous auto-fit while editing.
    void nextTick(() => {
        if (disposed || !props.active || loadVersion !== routeTimeLoadVersion) return
        occupancyGanttRef.value?.fitToViewport()
    })
}

async function loadRouteTimes(options: { preserveDraft?: boolean } = {}) {
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    const routeID = selectedRouteId.value
    const calculationParameterSetID = selectedParameterSetID.value
    const loadVersion = ++routeTimeLoadVersion
    if (!instanceID || !stationSchemeID || !routeID || !calculationParameterSetID) {
        routeTimes.value = []; routeOperationTimeS.value = null
        loadingRouteTimes.value = false
        syncUniformShiftDraftFromRows()
        rememberRouteTimeBaseline()
        return
    }
    const isCurrent = () => loadVersion === routeTimeLoadVersion && routeID === selectedRouteId.value
        && instanceID === selectedInstanceId.value && stationSchemeID === currentStationSchemeId.value.trim()
        && calculationParameterSetID === selectedParameterSetID.value
    loadingRouteTimes.value = true
    try {
        if (pendingRouteTimeSave) {
            await pendingRouteTimeSave
            if (!isCurrent()) return
        }
        const response = await axios.get('/StationLayout/GetStationRouteTimes', {
            params: { instanceID, stationSchemeID, routeID, trainTypeID: '', calculationParameterSetID, includeOperationTime: true },
        })
        if (!isCurrent()) return
        if (options.preserveDraft && hasParameterDraft.value) return
        routeTimes.value = mergeRouteTimesWithSelectedRouteCells(readRouteParameterResponse(response.data)
            .map(normalizeStationRouteTime)
            .filter((item): item is StationRouteTime => item !== null))
        syncUniformShiftDraftFromRows()
        rememberRouteTimeBaseline()
        setSelectedRouteOccupancyConfigured(routeTimes.value.length > 0)
        fitOccupancyGanttAfterLoad(loadVersion)
    } catch (error) {
        if (!isCurrent()) return
        console.error('Failed to load station route times:', error)
        if (!options.preserveDraft) {
            routeTimes.value = []; routeOperationTimeS.value = null
            syncUniformShiftDraftFromRows()
            rememberRouteTimeBaseline()
        }
        ElMessage.error(t('calculationParameters.manager.messages.loadFailed'))
    } finally {
        if (loadVersion === routeTimeLoadVersion) loadingRouteTimes.value = false
    }
}

async function createRouteTimes() {
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    const routeID = selectedRouteId.value
    const calculationParameterSetID = selectedParameterSetID.value
    if (!instanceID || !stationSchemeID || !routeID) {
        ElMessage.warning(t('calculationParameters.manager.messages.selectRoute'))
        return
    }

    const loadVersion = ++routeTimeLoadVersion
    loadingRouteTimes.value = false
    creatingRouteTimes.value = true
    try {
        const response = await axios.post('/StationLayout/CreateStationRouteTimes', {
            instanceID,
            stationSchemeID,
            routeID,
            trainTypeID: '',
            calculationParameterSetID,
        })
        if (loadVersion !== routeTimeLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value.trim()
            || routeID !== selectedRouteId.value || calculationParameterSetID !== selectedParameterSetID.value) return
        routeTimes.value = mergeRouteTimesWithSelectedRouteCells((Array.isArray(response.data) ? response.data : [])
            .map(normalizeStationRouteTime)
            .filter((item): item is StationRouteTime => item !== null), true)
        syncUniformShiftDraftFromRows()
        rememberRouteTimeBaseline()
        setSelectedRouteOccupancyConfigured(routeTimes.value.length > 0)
        fitOccupancyGanttAfterLoad(loadVersion)
        ElMessage.success(t('calculationParameters.manager.messages.createSuccess', { count: routeTimes.value.length }))
    } catch (error) {
        if (loadVersion !== routeTimeLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value.trim()
            || routeID !== selectedRouteId.value || calculationParameterSetID !== selectedParameterSetID.value) return
        console.error('Failed to create station route times:', error)
        ElMessage.error(t('calculationParameters.manager.messages.createFailed'))
    } finally {
        creatingRouteTimes.value = false
    }
}

async function saveRouteTimes(refit = false) {
    if (operationTimeDisabled.value) return
    const payload = {
        instanceID: selectedInstanceId.value,
        stationSchemeID: currentStationSchemeId.value.trim(),
        routeID: selectedRouteId.value,
        trainTypeID: '',
        calculationParameterSetID: selectedParameterSetID.value,
        operationTimeS: routeOperationTimeS.value,
        times: routeTimes.value.map(row => ({
            cellID: row.cellID,
            startOccupationShift: normalizeNullableInteger(row.startOccupationShift),
            endOccupationShift: normalizeNullableInteger(row.endOccupationShift),
        })),
    }
    if (!payload.instanceID || !payload.stationSchemeID) return
    const version = ++routeTimeLoadVersion
    const isCurrent = () => !disposed && version === routeTimeLoadVersion && payload.routeID === selectedRouteId.value
        && payload.instanceID === selectedInstanceId.value && payload.stationSchemeID === currentStationSchemeId.value.trim()
        && payload.calculationParameterSetID === selectedParameterSetID.value

    async function write() {
        try {
            const response = await axios.put('/StationLayout/SaveStationRouteTimes', payload, {
                params: { includeOperationTime: true, operationTimeOnly: payload.times.length === 0 },
            })
            if (!isCurrent()) return
            // The uniform controls may contain values the user has not applied yet.
            const syncStart = uniformStartOccupationShift.value === getUniformRouteTimeShift('startOccupationShift')
            const syncEnd = uniformEndOccupationShift.value === getUniformRouteTimeShift('endOccupationShift')
            const rows = readRouteParameterResponse(response.data).map(normalizeStationRouteTime)
                .filter((item): item is StationRouteTime => item !== null)
            routeTimes.value = mergeRouteTimesWithSelectedRouteCells(rows)
            if (syncStart) uniformStartOccupationShift.value = getUniformRouteTimeShift('startOccupationShift')
            if (syncEnd) uniformEndOccupationShift.value = getUniformRouteTimeShift('endOccupationShift')
            rememberRouteTimeBaseline()
            setSelectedRouteOccupancyConfigured(routeTimes.value.length > 0)
            if (refit) fitOccupancyGanttAfterLoad(version)
            ElMessage.success(t('calculationParameters.manager.messages.saveSuccess'))
        } catch (error) {
            console.error('Failed to save station route times:', error)
            if (!disposed) ElMessage.error(t('calculationParameters.manager.messages.saveFailed') + ' (' + payload.routeID + ')')
        }
    }

    // Each PUT replaces the route's offsets. Send snapshots in edit order, including across route changes.
    savingRouteTimes.value = true
    const saving = pendingRouteTimeSave ? pendingRouteTimeSave.then(write) : write()
    pendingRouteTimeSave = saving
    try {
        await saving
    } finally {
        if (pendingRouteTimeSave === saving) {
            pendingRouteTimeSave = null
            savingRouteTimes.value = false
        }
    }
}

async function refreshForInstance() {
    const version = activationVersion
    const instanceID = selectedInstanceId.value
    await loadStationSchemes()
    if (disposed || version !== activationVersion || instanceID !== selectedInstanceId.value) return
    await handleStationSchemeChange()
}

function changeParameterSet() {
    // Managers emit change after metadata reloads too; keep drafts when the selection is unchanged.
    if (parameterScopeKey() === routeParameterScope || !selectedParameterSetID.value) return
    routeTimeLoadVersion++
    routeLoadVersion++
    loadingRouteTimes.value = false
    routeTimes.value = []; routeOperationTimeS.value = null
    syncUniformShiftDraftFromRows()
    rememberRouteTimeBaseline()
    void loadStationRoutes()
}

async function refreshRouteList() {
    await Promise.all([loadStationRoutes(), loadStationRouteEnds()])
}

async function handleStationSchemeChange() {
    const version = activationVersion
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value
    clearRouteFilters()
    clearStationRoutes()
    clearStationRouteEnds()
    if (!props.active) { clearLayout(); return }
    await loadLayout()
    if (disposed || version !== activationVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return
    await Promise.all([loadStationRoutes(), loadStationRouteEnds()])
}

async function refreshOnActivation() {
    const version = ++activationVersion
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value
    await loadStationSchemes()
    if (disposed || !props.active || version !== activationVersion || instanceID !== selectedInstanceId.value) return
    if (stationSchemeID !== currentStationSchemeId.value) {
        await handleStationSchemeChange()
        return
    }
    await Promise.all([loadLayout({ preserveDraft: true }), loadStationRoutes('', { preserveDraft: true }), loadStationRouteEnds({ preserveDraft: true })])
}

function invalidatePageLoads() {
    activationVersion++
    stationSchemeLoadVersion++
    layoutLoadVersion++
    routeLoadVersion++
    routeEndLoadVersion++
    // A tab change invalidates reads, but a pending save must still acknowledge its draft.
    if (!savingRouteTimes.value && !creatingRouteTimes.value && !batchSettingRouteTimes.value) routeTimeLoadVersion++
    loadingStationSchemes.value = false
    loadingData.value = false
    loadingRoutes.value = false
    loadingRouteEnds.value = false
    loadingRouteTimes.value = false
}

function resetRoutePaneWidth() {
    routePaneWidth.value = 320
}

function resetParamPaneWidth() {
    paramPaneWidth.value = 300
}

function resetLayoutPaneHeight() {
    layoutPaneHeight.value = 0
}

watch([selectedInstanceId, currentStationSchemeId, selectedParameterSetID],
    ([instanceID, schemeID, parameterSetID], [previousInstanceID, previousSchemeID, previousParameterSetID]) => {
        // A deliberate shared selection change must never leave rows from another set available to save.
        if (instanceID === previousInstanceID && schemeID === previousSchemeID && parameterSetID !== previousParameterSetID) changeParameterSet()
    }, { flush: 'sync' })

watch(() => capacityStore.routeOccupancyUpdate, update => {
    if (!update || update.instanceID !== selectedInstanceId.value || update.stationSchemeID !== currentStationSchemeId.value.trim()) return
    if (update.calculationParameterSetID === selectedParameterSetID.value && hasParameterDraft.value) {
        void loadStationRoutes('', { preserveDraft: true })
        return
    }
    selectedParameterSetID.value = update.calculationParameterSetID
    routeLoadVersion++
    routeTimeLoadVersion++
    loadingRouteTimes.value = false
    routeTimes.value = []; routeOperationTimeS.value = null
    syncUniformShiftDraftFromRows()
    rememberRouteTimeBaseline()
    clearRouteFilters()
    selectedRouteId.value = update.routeIDs[0] || ''
    void loadStationRoutes(selectedRouteId.value)
}, { flush: 'sync' })

watch(() => props.active, active => {
    invalidatePageLoads()
    if (active) void refreshOnActivation()
}, { flush: 'sync' })

watch(selectedInstanceId, () => {
    invalidatePageLoads()
    stationSchemeOptions.value = []
    clearStationRoutes()
    clearStationRouteEnds()
    if (props.active) void refreshForInstance()
    else clearLayout()
}, { immediate: true })

watch([selectedInstanceId, currentStationSchemeId], ([instanceID, schemeID], [previousInstanceID, previousSchemeID]) => {
    if (instanceID === previousInstanceID && schemeID !== previousSchemeID && !loadingStationSchemes.value) {
        void handleStationSchemeChange()
    }
}, { flush: 'sync' })

onBeforeUnmount(() => {
    disposed = true
    stationSchemeLoadVersion++
    layoutLoadVersion++
    routeLoadVersion++
    routeEndLoadVersion++
    routeTimeLoadVersion++
})

</script>

<style scoped>
.calc-params-page {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
    border: 1px solid #d8e2ef;
    background: #fff;
    overflow: hidden;
}

.calc-params-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 40px;
    padding: 6px 10px;
    border-bottom: 1px solid #d8e2ef;
    background: #f7fafc;
}

.calc-scheme-control,
.calc-display-toolbar,
.calc-switch-control,
.calc-scale-control {
    display: inline-flex;
    align-items: center;
    min-width: 0;
}

.calc-scheme-control,
.calc-switch-control,
.calc-scale-control {
    gap: 6px;
}

.calc-display-toolbar {
    gap: 10px;
    flex-wrap: wrap;
    padding: 2px 8px;
    border: 1px solid #dbe5f0;
    border-radius: 6px;
    background: #fff;
    color: #4c5968;
    font-size: 12px;
}

.calc-control-label,
.calc-switch-control span,
.calc-scale-control span {
    color: #4c5968;
    font-size: 12px;
    white-space: nowrap;
}

.calc-scheme-select {
    width: 220px;
}

.calc-scale-slider {
    width: 88px;
    flex: 0 0 88px;
}

.calc-scale-value {
    width: 32px;
    text-align: right;
    font-variant-numeric: tabular-nums;
}

.calc-params-body {
    display: grid;
    grid-template-columns:
        var(--calc-route-pane-width, 320px)
        8px
        minmax(0, 1fr)
        8px
        var(--calc-param-pane-width, 300px);
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
}

.calc-route-pane,
.calc-param-pane,
.calc-center-pane {
    min-width: 0;
    min-height: 0;
}

.calc-route-pane,
.calc-param-pane {
    display: flex;
    flex-direction: column;
    background: #fbfdff;
}

.calc-param-pane {
    padding: 12px;
    gap: 10px;
}

.calc-param-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    flex: 0 0 auto;
}

.calc-param-header > div {
    min-width: 0;
}

.calc-param-header span {
    display: block;
    margin-top: 4px;
    overflow: hidden;
    color: #6b7785;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.calc-param-actions {
    display: flex;
    flex: 0 0 auto;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
}

.calc-param-actions :deep(.el-button + .el-button) {
    margin-left: 0;
}

.calc-uniform-shift-panel {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px;
    border: 1px solid #d8e2ef;
    border-radius: 6px;
    background: #fff;
}

.calc-uniform-shift-title {
    color: #44515f;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
}

.calc-uniform-shift-field {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: #4c5968;
    font-size: 12px;
    white-space: nowrap;
}

.calc-uniform-shift-field :deep(.el-input-number) {
    width: 92px;
}

.calc-batch-shift-input {
    width: 116px;
}

.calc-batch-operation-input {
    width: 146px;
}

.calc-batch-route-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.calc-batch-route-list-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: #536171;
    font-size: 12px;
}

.calc-batch-route-checkboxes {
    display: grid;
    grid-template-columns: 1fr;
    gap: 8px;
    max-height: 360px;
    overflow: auto;
    padding: 8px;
    border: 1px solid #d8e2ef;
    border-radius: 6px;
    background: #f8fafc;
}

.calc-batch-route-checkboxes :deep(.el-checkbox) {
    height: auto;
    margin-right: 0;
    white-space: normal;
}

.calc-route-time-input {
    width: 98px;
}

.calc-route-time-cell-name {
    vertical-align: middle;
}

.calc-route-time-cell-tag {
    margin-left: 6px;
    vertical-align: middle;
}

.calc-pane-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px;
    border-bottom: 1px solid #d8e2ef;
}

.calc-pane-header h2,
.calc-param-pane h2,
.calc-occupancy-pane h2 {
    margin: 0;
    color: #1f2d3d;
    font-size: 13px;
    font-weight: 600;
}

.calc-pane-header span {
    color: #6b7785;
    font-size: 12px;
}

.calc-header-actions {
    display: inline-flex;
    gap: 6px;
}

.calc-route-status-dot {
    display: inline-block;
    width: 10px;
    height: 10px;
    border: 1.5px solid #9aa7b4;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.9);
}

.calc-route-status-dot.is-configured {
    border-color: #16a34a;
    background: #16a34a;
    box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.14);
}

.calc-route-pane :deep(.calc-route-status-column .cell) {
    display: flex;
    align-items: center;
    justify-content: center;
    padding-right: 0;
    padding-left: 0;
}

.calc-route-quick-filters {
    display: grid;
    flex: 0 0 auto;
    grid-template-columns: 1fr;
    gap: 8px;
    padding: 8px 10px;
    border-bottom: 1px solid #d8e2ef;
    background: #f6f9fd;
}

.calc-route-filter-row {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: 8px;
}

.calc-route-end-row {
    align-items: flex-start;
}

.calc-route-filter-label {
    flex: 0 0 auto;
    color: #4b5a6a;
    font-size: 12px;
    font-weight: 600;
    line-height: 24px;
    white-space: nowrap;
}

.calc-route-type-toggle-wrap {
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
}

.calc-route-type-toggle {
    white-space: nowrap;
}

.calc-route-type-toggle :deep(.el-radio-button__inner) {
    padding: 4px 8px;
    font-size: 12px;
}

.calc-route-end-selects {
    display: grid;
    flex: 1 1 auto;
    min-width: 0;
    grid-template-columns: 1fr;
    gap: 6px;
}

.calc-route-end-filter {
    width: 100%;
}

.calc-route-table {
    flex: 1 1 auto;
    min-height: 0;
}

.calc-filter-panel {
    display: grid;
    grid-template-columns: 1fr;
    gap: 8px;
}

.calc-center-pane {
    display: grid;
    grid-template-rows: minmax(220px, 2fr) 8px minmax(150px, 1fr);
    background: #fff;
    overflow: hidden;
}

.calc-layout-pane {
    min-height: 0;
    background: #31363f;
    overflow: hidden;
}

.calc-layout-scroll {
    width: 100%;
    height: 100%;
    overflow: auto;
}

.calc-layout-empty {
    height: 100%;
    background: var(--el-bg-color);
}

.calc-occupancy-pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    padding: 12px;
    background: #f8fafc;
    overflow: hidden;
}

.calc-occupancy-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex: 0 0 auto;
    gap: 10px;
    min-width: 0;
}

.calc-occupation-gantt {
    flex: 1 1 auto;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    min-height: 0;
    margin-top: 10px;
}

.calc-param-pane :deep(.el-empty),
.calc-occupancy-pane :deep(.el-empty) {
    flex: 1 1 auto;
}
</style>

<style scoped>
.calc-operation-time { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:12px; font-size:12px; border-bottom:1px solid var(--el-border-color-lighter); }
.calc-operation-time .el-input-number { width:146px; }
</style>
