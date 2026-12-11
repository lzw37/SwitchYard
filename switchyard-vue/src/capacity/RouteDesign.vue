<template>
    <section class="route-design-page" v-loading="loadingData">
        <StationLayoutViewToolbar
            display-controls-first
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
                <div class="route-design-scheme-control">
                    <span class="route-design-control-label">{{ t('stationLayout.menu.stationScheme') }}</span>
                    <el-select
                        v-model="currentStationSchemeId"
                        size="small"
                        filterable
                        class="route-design-scheme-select"
                        :loading="loadingStationSchemes"
                        :disabled="!selectedInstanceId || loadingStationSchemes || loadingData"
                        :placeholder="t('stationLayout.placeholders.selectStationScheme')"
                    >
                        <el-option
                            v-for="option in stationSchemeOptions"
                            :key="option.id"
                            :label="formatStationSchemeLabel(option)"
                            :value="option.id"
                            :disabled="option.unavailable"
                        />
                    </el-select>
                </div>
            </template>
            <template #actions>
                <div class="route-design-panel-toggle">
                    <ActionButton
                        variant="text"
                        :label="t('routeDesign.toolbar.routeEnd')"
                        :type="showRouteEndCard ? 'primary' : 'default'"
                        :active="showRouteEndCard"
                        @click="toggleRouteDataPanel('routeEnd')"
                        :icon="Location"
                    />
                    <ActionButton
                        variant="text"
                        :label="t('routeDesign.toolbar.stationRoute')"
                        :type="showStationRouteCard ? 'primary' : 'default'"
                        :active="showStationRouteCard"
                        @click="toggleRouteDataPanel('stationRoute')"
                        :icon="Guide"
                    />
                </div>
                <ActionButton
                    variant="text"
                    :label="t('routeDesign.validation.title')"
                    :icon="Check"
                    :loading="validatingRoutes"
                    :disabled="!canValidateRoutes"
                    @click="validateStationRoutes()"
                />
                <ActionButton
                    variant="text"
                    :label="t('routeDesign.toolbar.generateDwellingRoutes')"
                    :icon="MagicStick"
                    :loading="generatingDwellingRoutes"
                    :disabled="!canGenerateDwellingRoutes"
                    @click="generateStationDwellingRoutes"
                />
                <ActionButton
                    variant="text"
                    :label="t('routeDesign.toolbar.generateInterruptCells')"
                    :icon="MagicStick"
                    :loading="generatingInterruptCells"
                    :disabled="!canGenerateInterruptCells"
                    @click="generateStationRouteInterruptCells"
                />
            </template>
        </StationLayoutViewToolbar>

        <el-dialog v-model="validationDialogVisible" :title="t(saveReview ? 'routeDesign.validation.saveTitle' : 'routeDesign.validation.title')"
            width="min(880px, 94vw)" :close-on-click-modal="false" :show-close="!validatingRoutes && !savingRoute" :close-on-press-escape="!validatingRoutes && !savingRoute">
            <p v-if="saveReview" role="alert">{{ t(saveReview.changed ? 'routeDesign.validation.changed' : 'routeDesign.validation.saveIssues') }}</p>
            <template v-else-if="validationReport">
                <p role="status">{{ t('routeDesign.validation.summary', {
                    total: validationReport.routes.length, invalid: validationReport.issues.length,
                }) }}</p>
                <p v-if="validationReport.changed" role="alert">{{ t('routeDesign.validation.changed') }}</p>
                <p v-if="validationReport.corrected">{{ t('routeDesign.validation.corrected', { count: validationReport.corrected }) }}</p>
            </template>
            <el-table v-if="displayedIssues.length" :data="displayedIssues" row-key="id" max-height="380" size="small">
                <el-table-column prop="id" :label="t('routeDesign.sidebar.routeInfo')" min-width="150">
                    <template #default="{ row }">
                        <strong>{{ row.description || row.id || t('routeDesign.stationRoute.form.newTitle') }}</strong>
                        <div v-if="row.description">{{ row.id }}</div>
                        <div>{{ row.start || '—' }} → {{ row.end || '—' }}</div>
                    </template>
                </el-table-column>
                <el-table-column :label="t('routeDesign.validation.problems')" min-width="240">
                    <template #default="{ row }">
                        <span v-if="row.blocker">{{ t('routeDesign.validation.' + row.blocker) }}</span>
                        <div v-for="difference in row.differences" :key="difference.field" class="validation-difference">
                            <strong>{{ t('routeDesign.stationRoute.fields.' + difference.field) }}</strong>
                            <div>{{ t(saveReview ? 'routeDesign.validation.draft' : 'routeDesign.validation.saved', { ids: difference.actual.join(' → ') || '—' }) }}</div>
                            <div>{{ t('routeDesign.validation.expected', { ids: difference.expected.join(' → ') || '—' }) }}</div>
                        </div>
                    </template>
                </el-table-column>
            </el-table>
            <p v-if="!saveReview && validationReport?.confirmationToken">{{ t('routeDesign.validation.confirm', { count: repairableRouteCount }) }}</p>
            <template #footer>
                <el-button :disabled="validatingRoutes || savingRoute" @click="validationDialogVisible = false">
                    {{ t(saveReview ? 'routeDesign.validation.backToEdit' : 'common.actions.close') }}
                </el-button>
                <el-button v-if="saveReview?.confirmationToken" type="primary" :loading="savingRoute"
                    @click="saveStationRoute(true)">{{ t('routeDesign.validation.repairAndSave') }}</el-button>
                <el-button v-if="!saveReview && validationReport?.confirmationToken" type="primary" :loading="validatingRoutes"
                    @click="validateStationRoutes(true)">{{ t('routeDesign.validation.repair') }}</el-button>
            </template>
        </el-dialog>

        <div
            ref="splitContainerRef"
            class="route-design-body"
        >
            <div class="route-design-editor-pane" :style="leftPaneStyle">
                <div v-if="currentStationSchemeId" ref="layoutViewportRef" class="route-design-editor-scroll">
                    <StationLayoutEditor
                        ref="stationLayoutEditorRef"
                        readonly
                        v-model:display-scale-x="layoutScaleX"
                        v-model:display-scale-y="layoutScaleY"
                        :zoom-viewport="layoutViewportRef"
                        :display-styles="layoutDisplayStyles"
                        :show-grid="showLayoutGrid"
                        :show-nodes="showLayoutNodes || (routeSearchDialogVisible && routeSearchPickingNodes)"
                        :show-curve-arc="showLayoutCurveArc"
                        :grid-spacing="layoutGridSpacing"
                        :cells="layoutCells"
                        :show-cell-names="showLayoutCellNames"
                        :route-pick-target="routePickTarget"
                        :highlighted-route-node-ids="highlightedRouteNodeIds"
                        :highlighted-route-link-ids="highlightedRouteLinkIds"
                        :highlighted-route-arrow-node-ids="highlightedRouteArrowNodeIds"
                        :highlighted-route-color="highlightedRouteColor"
                        :highlighted-route-arrow-visible="highlightedRouteArrowVisible"
                        :highlighted-routes="highlightedRoutes"
                        :highlight-route-equipment="false"
                        @route-node-pick="handleRouteNodePick"
                    />
                </div>
                <el-empty v-else class="route-design-layout-empty" :description="t('stationLayout.placeholders.createStationScheme')" />
            </div>
            <section
                v-if="routeSearchDialogVisible"
                ref="routeSearchPopoverRef"
                class="route-search-result-popover"
                :class="{ 'is-dragging': routeSearchPopoverDragging }"
                :style="routeSearchPopoverStyle"
                v-loading="routeSearchLoading"
            >
                <header class="route-search-result-header"
                    :title="t('routeDesign.stationRoute.searchDialog.dragHint')"
                    @pointerdown="startRouteSearchPopoverDrag"
                    @pointermove="moveRouteSearchPopoverDrag"
                    @pointerup="stopRouteSearchPopoverDrag"
                    @pointercancel="stopRouteSearchPopoverDrag"
                    @lostpointercapture="stopRouteSearchPopoverDrag">
                    <div>
                        <h3>{{ t('routeDesign.stationRoute.searchDialog.title') }}</h3>
                        <span>{{ routeSearchDialogSubtitle }}</span>
                    </div>
                    <ActionButton
                        :label="t('common.actions.close')"
                        :icon="Close"
                        @click="closeRouteSearchDialog"
                    />
                </header>
                <div class="route-search-node-filter">
                    <label id="route-search-filter-label">{{ t('routeDesign.stationRoute.searchDialog.filterNodes') }}</label>
                    <div class="station-route-node-control">
                        <div class="route-search-node-selection" role="group" aria-labelledby="route-search-filter-label">
                            <span v-if="!routeSearchFilterNodeIds.length" class="route-search-node-placeholder">
                                {{ t('routeDesign.stationRoute.searchDialog.emptyNodes') }}
                            </span>
                            <el-tag v-for="nodeId in routeSearchFilterNodeIds" :key="nodeId" closable size="small"
                                @close="removeRouteSearchFilterNode(nodeId)">
                                {{ t('routeDesign.stationRoute.searchDialog.node', { nodeId }) }}
                            </el-tag>
                        </div>
                        <ActionButton
                            :label="t('routeDesign.stationRoute.searchDialog.pickNodes')"
                            :icon="Aim"
                            :active="routeSearchPickingNodes"
                            :type="routeSearchPickingNodes ? 'primary' : 'default'"
                            :disabled="routeSearchCandidates.length === 0"
                            @click="toggleRouteSearchNodePicking"
                        />
                        <ActionButton
                            :label="t('routeDesign.stationRoute.searchDialog.clearNodes')"
                            :icon="Delete"
                            :disabled="routeSearchFilterNodeIds.length === 0"
                            @click="clearRouteSearchNodeFilters"
                        />
                    </div>
                    <p>{{ t('routeDesign.stationRoute.searchDialog.filterHint') }}</p>
                </div>
                <el-table
                    :data="filteredRouteSearchCandidates"
                    class="route-search-result-table"
                    size="small"
                    height="220"
                    row-key="index"
                    highlight-current-row
                    :current-row-key="selectedRouteCandidateIndex"
                    :empty-text="t(routeSearchFilterNodeIds.length ? 'routeDesign.stationRoute.searchDialog.filteredEmpty' : 'routeDesign.stationRoute.searchDialog.empty')"
                    @row-click="selectRouteSearchCandidate"
                >
                    <el-table-column label="#" width="46">
                        <template #default="{ row }">
                            {{ row.index + 1 }}
                        </template>
                    </el-table-column>
                    <el-table-column :label="t('routeDesign.stationRoute.searchDialog.direction')" width="76">
                        <template #default="{ row }">
                            {{ getRouteDirectionLabel(row.direction) }}
                        </template>
                    </el-table-column>
                    <el-table-column :label="t('routeDesign.stationRoute.searchDialog.cellCount')" width="112">
                        <template #default="{ row }">
                            <el-tooltip
                                :content="getRouteIdsTooltip(row.cellIds)"
                                placement="top"
                                :disabled="row.cellIds.length === 0"
                            >
                                <span class="route-search-count">
                                    {{ t('routeDesign.stationRoute.searchDialog.cellSummary', { count: row.cellIds.length }) }}
                                </span>
                            </el-tooltip>
                        </template>
                    </el-table-column>
                    <el-table-column :label="t('routeDesign.stationRoute.searchDialog.linkCount')" width="112">
                        <template #default="{ row }">
                            <el-tooltip
                                :content="getRouteIdsTooltip(row.linkIds)"
                                placement="top"
                                :disabled="row.linkIds.length === 0"
                            >
                                <span class="route-search-count">
                                    {{ t('routeDesign.stationRoute.searchDialog.linkSummary', { count: row.linkIds.length }) }}
                                </span>
                            </el-tooltip>
                        </template>
                    </el-table-column>
                    <el-table-column :label="t('routeDesign.stationRoute.searchDialog.signalCount')" width="112">
                        <template #default="{ row }">
                            <el-tooltip
                                :content="getRouteIdsTooltip(row.signalIds)"
                                placement="top"
                                :disabled="row.signalIds.length === 0"
                            >
                                <span class="route-search-count">
                                    {{ t('routeDesign.stationRoute.searchDialog.signalSummary', { count: row.signalIds.length }) }}
                                </span>
                            </el-tooltip>
                        </template>
                    </el-table-column>
                </el-table>
                <footer class="route-search-result-actions">
                    <ActionButton
                        variant="text"
                        :label="t('routeDesign.stationRoute.actions.cancel')"
                        @click="closeRouteSearchDialog"
                        :icon="Close"
                    />
                    <ActionButton
                        variant="text"
                        :label="t('routeDesign.stationRoute.searchDialog.useRoute')"
                        type="primary"
                        :disabled="!selectedRouteCandidate"
                        @click="applySelectedRouteCandidate"
                        :icon="Check"
                    />
                </footer>
            </section>
            <PaneDivider
                v-if="isRouteDataPaneVisible && leftPaneWidth > 0"
                :model-value="leftPaneWidth"
                :min="getPaneLimits(splitContainerWidth).minLeft"
                :max="clampLeftPaneWidth(splitContainerWidth)"
                :reset-value="clampLeftPaneWidth(splitContainerWidth * 0.64)"
                :label="t('common.resize.horizontal')"
                @update:model-value="leftPaneWidth = clampLeftPaneWidth($event)"
            />
            <aside
                v-if="isRouteDataPaneVisible"
                class="route-design-data-pane"
                :class="{ 'is-single-card': visibleRoutePanelCount === 1 }"
            >
                <section
                    v-if="showStationRouteCard"
                    class="station-route-card"
                    v-loading="loadingRoutes || savingRoute || routeSearchLoading || generatingInterruptCells || generatingDwellingRoutes || validatingRoutes"
                >
                    <header class="station-route-card-header">
                        <div class="station-route-title-group">
                            <h2 :title="stationRouteHeaderText">{{ t('routeDesign.stationRoute.title') }}</h2>
                        </div>
                        <div class="station-route-card-actions">
                            <ActionButton
                                :label="t('routeDesign.autoRoute.actions.generate')"
                                :icon="MagicStick"
                                :type="showAutoRouteGenerateCard ? 'primary' : 'default'"
                                :active="showAutoRouteGenerateCard"
                                :disabled="!canEditRoutes || autoRouteGenerationLoading"
                                @click="toggleAutoRouteGenerateCard"
                            />
                            <ActionButton
                                :label="t('routeDesign.stationRoute.actions.refresh')"
                                :icon="Refresh"
                                :disabled="!canLoadRoutes || autoRouteGenerationLoading"
                                @click="loadStationRoutes()"
                            />
                            <ActionButton
                                :label="t('routeDesign.stationRoute.actions.add')"
                                :icon="Plus"
                                type="primary"
                                :disabled="!canEditRoutes || autoRouteGenerationLoading"
                                @click="startCreateStationRoute"
                            />
                        </div>
                    </header>

                    <div
                        ref="stationRouteContentRef"
                        class="station-route-content"
                        :style="stationRouteContentStyle"
                    >
                        <div class="station-route-list-panel">
                            <div class="station-route-list-toolbar">
                                <span class="station-route-list-summary">{{ stationRouteListSummary }}</span>
                                <div class="station-route-list-actions">
                                    <ActionButton
                                        :label="t('routeDesign.stationRoute.actions.batchDelete')"
                                        :icon="Delete"
                                        type="danger"
                                        :disabled="!canBatchDeleteRoutes"
                                        @click="deleteSelectedStationRoutes"
                                    />
                                    <el-popover
                                        placement="bottom-start"
                                        trigger="click"
                                        width="420"
                                        popper-class="station-route-filter-popover"
                                    >
                                        <template #reference>
                                            <ActionButton
                                                :label="t('routeDesign.stationRoute.actions.filter')"
                                                :icon="Filter"
                                                :type="routeFiltersActive ? 'primary' : 'default'"
                                                :active="routeFiltersActive"
                                            />
                                        </template>
                                        <div class="station-route-filter-panel">
                                            <el-select
                                                v-for="filter in routeFilterFieldControls"
                                                :key="filter.field"
                                                v-model="routeFilters[filter.field]"
                                                multiple
                                                filterable
                                                clearable
                                                collapse-tags
                                                collapse-tags-tooltip
                                                :reserve-keyword="false"
                                                size="small"
                                                class="station-route-filter-control"
                                                :placeholder="t(filter.placeholderKey)"
                                            >
                                                <el-option
                                                    v-for="option in getRouteFilterSelectOptions(filter)"
                                                    :key="`route-filter-${filter.field}-${option.id}`"
                                                    :label="option.name"
                                                    :value="option.id"
                                                >
                                                    <div class="station-route-select-option">
                                                        <span class="station-route-select-option-name">{{ option.name }}</span>
                                                        <span
                                                            v-if="option.id !== option.name"
                                                            class="station-route-select-option-id"
                                                        >
                                                            {{ option.id }}
                                                        </span>
                                                    </div>
                                                </el-option>
                                            </el-select>
                                            <ActionButton
                                                variant="text"
                                                :label="t('routeDesign.stationRoute.actions.clearFilters')"
                                                :icon="Close"
                                                class="station-route-filter-clear"
                                                :disabled="!routeFiltersActive"
                                                @click="clearRouteFilters"
                                            />
                                        </div>
                                    </el-popover>
                                </div>
                            </div>

                            <div class="station-route-list-search">
                                <el-select
                                    v-model="routeFilters.types"
                                    multiple
                                    filterable
                                    clearable
                                    collapse-tags
                                    collapse-tags-tooltip
                                    :reserve-keyword="false"
                                    size="small"
                                    class="station-route-filter-control"
                                    :placeholder="t('routeDesign.stationRoute.filter.type')"
                                    :aria-label="t('routeDesign.stationRoute.filter.type')"
                                >
                                    <el-option
                                        v-for="option in routeFilterTypeOptions"
                                        :key="option.id"
                                        :label="option.name"
                                        :value="option.id"
                                    />
                                </el-select>
                                <el-input
                                    v-model="routeFilterQuery"
                                    clearable
                                    size="small"
                                    :prefix-icon="Search"
                                    :placeholder="t('routeDesign.stationRoute.filter.nameOrId')"
                                    :aria-label="t('routeDesign.stationRoute.filter.nameOrId')"
                                />
                            </div>

                            <div ref="stationRouteListRef" class="station-route-table-wrap" :class="{ 'is-compact': isCompactStationRouteList }">
                                <el-table
                                    :data="filteredStationRoutes"
                                    :row-class-name="validationRowClass"
                                    size="small"
                                    height="100%"
                                    row-key="id"
                                    highlight-current-row
                                    :current-row-key="selectedRouteId"
                                    :empty-text="stationRouteTableEmptyText"
                                    @row-click="handleStationRouteRowClick"
                                    @selection-change="handleStationRouteSelectionChange"
                                >
                                    <el-table-column type="selection" width="36" />
                                    <el-table-column v-if="!isCompactStationRouteList" key="route-info" :label="t('routeDesign.sidebar.routeInfo')" min-width="132">
                                        <template #default="{ row }">
                                            <div class="route-list-identity">
                                                <strong :title="row.id">{{ row.id }}</strong>
                                                <span class="route-type-badge" :style="getStationRouteBadgeStyle(row.type)">
                                                    {{ getStationRouteTypeLabel(row.type) }}
                                                </span>
                                            </div>
                                            <div class="route-list-description" :title="row.description">{{ row.description || '—' }}</div>
                                            <div class="route-list-description">{{ row.trainTypes.map((type: RouteTrainType) => t(`routeDesign.stationRoute.trainTypes.${type}`)).join(' / ') || '—' }}</div>
                                        </template>
                                    </el-table-column>
                                    <el-table-column v-if="!isCompactStationRouteList" key="route-endpoints" :label="t('routeDesign.sidebar.endpoints')" width="110">
                                        <template #default="{ row }">
                                            <div class="route-list-endpoint" :title="getRouteEndpointDisplay(row.startNodeID)">
                                                {{ getRouteEndpointDisplay(row.startNodeID) }}
                                            </div>
                                            <div class="route-list-endpoint" :title="getRouteEndpointDisplay(row.endNodeID)">
                                                {{ getRouteEndpointDisplay(row.endNodeID) }}
                                            </div>
                                        </template>
                                    </el-table-column>
                                    <el-table-column v-if="isCompactStationRouteList" key="route-type" :label="t('routeDesign.stationRoute.fields.type')" width="64">
                                        <template #default="{ row }">
                                            <span class="route-type-badge route-list-compact-type" :style="getStationRouteBadgeStyle(row.type)" :title="getStationRouteTypeLabel(row.type)">
                                                {{ getStationRouteTypeLabel(row.type) }}
                                            </span>
                                        </template>
                                    </el-table-column>
                                    <el-table-column v-if="isCompactStationRouteList" key="route-start" :label="t('routeDesign.sidebar.startPoint')" min-width="32">
                                        <template #default="{ row }">
                                            <div class="route-list-endpoint" :title="getRouteEndpointDisplay(row.startNodeID)">
                                                {{ getRouteEndpointDisplay(row.startNodeID) }}
                                            </div>
                                        </template>
                                    </el-table-column>
                                    <el-table-column v-if="isCompactStationRouteList" key="route-end" :label="t('routeDesign.sidebar.endPoint')" min-width="32">
                                        <template #default="{ row }">
                                            <div class="route-list-endpoint" :title="getRouteEndpointDisplay(row.endNodeID)">
                                                {{ getRouteEndpointDisplay(row.endNodeID) }}
                                            </div>
                                        </template>
                                    </el-table-column>
                                </el-table>
                            </div>
                        </div>

                        <PaneDivider
                            class="station-route-divider"
                            direction="vertical"
                            :model-value="clampStationRouteStackListHeight(stationRouteStackListHeight || stationRouteContentHeight * 0.34)"
                            :min="120"
                            :max="Math.max(120, stationRouteContentHeight - 188)"
                            :reset-value="stationRouteContentHeight * 0.34"
                            :label="t('common.resize.vertical')"
                            @update:model-value="stationRouteStackListHeight = clampStationRouteStackListHeight($event)"
                            @reset="stationRouteStackListHeight = 0"
                        />

                        <div v-show="!showAutoRouteGenerateCard" class="station-route-form-panel">
                            <div class="station-route-form-header">
                                <span class="station-route-form-title">{{ stationRouteFormTitle }}</span>
                                <el-tag v-if="routeEditMode === 'create'" size="small" type="success">
                                    {{ t('routeDesign.stationRoute.states.new') }}
                                </el-tag>
                                <el-tag v-else-if="routeNodePickStage !== 'none'" size="small" type="warning">
                                    {{ t('routeDesign.stationRoute.states.picking') }}
                                </el-tag>
                            </div>

                            <el-form label-position="top" size="small" class="station-route-form" :model="routeForm">
                                <section class="route-field-section">
                                    <h3>{{ t('routeDesign.sidebar.basicInfo') }}</h3>
                                    <div class="route-field-grid">
                                        <el-form-item :label="t('routeDesign.stationRoute.fields.id')">
                                            <el-input
                                                v-model="routeForm.id"
                                                :placeholder="t('routeDesign.stationRoute.placeholders.autoId')"
                                                disabled
                                            />
                                        </el-form-item>
                                        <el-form-item :label="t('routeDesign.stationRoute.fields.type')">
                                            <el-select
                                                :model-value="routeForm.type"
                                                @update:model-value="changeStationRouteType"
                                                value-on-clear=""
                                                filterable
                                                allow-create
                                                default-first-option
                                                clearable
                                                :disabled="!canEditRoutes || savingRoute"
                                                class="station-route-full-control"
                                            >
                                                <el-option
                                                    v-for="option in routeTypeOptions"
                                                    :key="option"
                                                    :label="getStationRouteTypeLabel(option)"
                                                    :value="option"
                                                />
                                            </el-select>
                                        </el-form-item>
                                        <el-form-item :label="t('routeDesign.stationRoute.fields.trainTypes')" class="is-wide">
                                            <el-select
                                                v-model="routeForm.trainTypes"
                                                multiple
                                                clearable
                                                :disabled="!canEditRoutes || savingRoute"
                                                :placeholder="t('routeDesign.stationRoute.placeholders.trainTypes')"
                                                :aria-label="t('routeDesign.stationRoute.fields.trainTypes')"
                                                class="station-route-full-control"
                                            >
                                                <el-option
                                                    v-for="option in allowedRouteTrainTypes(routeForm.type)"
                                                    :key="option"
                                                    :label="t(`routeDesign.stationRoute.trainTypes.${option}`)"
                                                    :value="option"
                                                />
                                            </el-select>
                                        </el-form-item>
                                        <el-form-item :label="t('routeDesign.stationRoute.fields.description')" class="is-wide">
                                            <div class="station-route-description-control">
                                                <el-input
                                                    v-model="routeForm.description"
                                                    type="textarea"
                                                    :autosize="{ minRows: 2, maxRows: 4 }"
                                                    :disabled="!canEditRoutes || savingRoute || generatingRouteDescription"
                                                />
                                                <ActionButton
                                                    variant="icon-text"
                                                    :label="t('routeDesign.stationRoute.actions.generateDescription')"
                                                    :icon="MagicStick"
                                                    :loading="generatingRouteDescription"
                                                    :disabled="!canEditRoutes || savingRoute || rematchingRoute"
                                                    @click="generateStationRouteDescription"
                                                />
                                            </div>
                                        </el-form-item>
                                    </div>
                                </section>
                                <section class="route-field-section">
                                    <h3>{{ t('routeDesign.sidebar.endpoints') }}</h3>
                                    <div class="route-field-grid">
                                        <el-form-item :label="t('routeDesign.stationRoute.fields.startNodeID')" required>
                                            <div class="station-route-node-control">
                                                <el-input
                                                    v-model="routeForm.startNodeID"
                                                    disabled
                                                />
                                                <ActionButton
                                                    :label="t('routeDesign.stationRoute.actions.pickStart')"
                                                    :icon="Aim"
                                                    :type="routeNodePickStage === 'start' ? 'primary' : 'default'"
                                                    :active="routeNodePickStage === 'start'"
                                                    :disabled="!canEditRoutes || savingRoute"
                                                    @click="startStationRouteNodePick('start')"
                                                />
                                            </div>
                                        </el-form-item>
                                        <el-form-item :label="t('routeDesign.stationRoute.fields.endNodeID')" required>
                                            <div class="station-route-node-control">
                                                <el-input
                                                    v-model="routeForm.endNodeID"
                                                    disabled
                                                />
                                                <ActionButton
                                                    :label="t('routeDesign.stationRoute.actions.pickEnd')"
                                                    :icon="Aim"
                                                    :type="routeNodePickStage === 'end' ? 'primary' : 'default'"
                                                    :active="routeNodePickStage === 'end'"
                                                    :disabled="!canEditRoutes || savingRoute"
                                                    @click="startStationRouteNodePick('end')"
                                                />
                                            </div>
                                        </el-form-item>
                                    </div>
                                </section>
                                <section v-for="group in routeListFieldGroups" :key="group.labelKey" class="route-field-section">
                                    <div class="route-field-heading">
                                        <h3>{{ t(group.labelKey) }}</h3>
                                        <ActionButton
                                            v-if="group.labelKey === 'routeDesign.sidebar.pathObjects'"
                                            variant="icon-text"
                                            :label="t('routeDesign.stationRoute.actions.rematchComposition')"
                                            :icon="Refresh"
                                            :disabled="!canRematchRoute"
                                            :loading="rematchingRoute && routeSearchLoading"
                                            @click="searchStationRoutesForForm('rematch')"
                                        />
                                    </div>
                                    <div class="route-field-grid route-object-grid">
                                        <el-form-item
                                            v-for="field in group.fields"
                                            :key="field.field"
                                            :label="t(field.labelKey)"
                                        >
                                            <template #label>
                                                <span>{{ t(field.labelKey) }}</span>
                                                <span class="route-field-count">{{ getRouteListValue(field.field).length }}</span>
                                            </template>
                                            <el-select
                                                :model-value="getRouteListValue(field.field)"
                                                multiple
                                                :collapse-tags="!field.showAllTags"
                                                collapse-tags-tooltip
                                                :max-collapse-tags="2"
                                                filterable
                                                clearable
                                                :allow-create="field.allowCreate"
                                                default-first-option
                                                :reserve-keyword="false"
                                                :disabled="!canEditRoutes || savingRoute"
                                                class="station-route-input-tag"
                                                :placeholder="t(field.placeholderKey)"
                                                :filter-method="(query: string) => setRouteListFilterQuery(field.field, query)"
                                                @update:model-value="(value: string[]) => setRouteListValue(field.field, value)"
                                                @visible-change="(visible: boolean) => handleRouteListVisibleChange(field.field, visible)"
                                            >
                                                <el-option
                                                    v-for="option in getRouteListSelectOptions(field.field)"
                                                    :key="`${field.field}-${option.id}`"
                                                    :label="option.name"
                                                    :value="option.id"
                                                >
                                                    <div class="station-route-select-option">
                                                        <span class="station-route-select-option-name">{{ option.name }}</span>
                                                        <span
                                                            v-if="option.id !== option.name"
                                                            class="station-route-select-option-id"
                                                        >
                                                            {{ option.id }}
                                                        </span>
                                                    </div>
                                                </el-option>
                                            </el-select>
                                        </el-form-item>
                                    </div>
                                </section>
                            </el-form>

                            <div class="station-route-form-actions">
                                <el-button
                                    class="route-action-delete"
                                    type="danger"
                                    size="small"
                                    :disabled="!selectedRouteId || savingRoute"
                                    @click="deleteSelectedStationRoute"
                                >{{ t('routeDesign.stationRoute.actions.delete') }}</el-button>
                                <el-button
                                    size="small"
                                    :disabled="savingRoute"
                                    @click="cancelStationRouteEdit"
                                >{{ t('routeDesign.stationRoute.actions.cancel') }}</el-button>
                                <el-button
                                    type="primary"
                                    size="small"
                                    :disabled="!canSaveRoute"
                                    @click="saveStationRoute()"
                                >{{ t('routeDesign.stationRoute.actions.save') }}</el-button>
                            </div>
                        </div>

                        <section
                            v-if="showAutoRouteGenerateCard"
                            class="auto-route-card"
                            v-loading="autoRouteGenerationLoading"
                        >
                            <header class="auto-route-card-header">
                                <div class="auto-route-title-group">
                                    <h2 :title="autoRouteGenerateHeaderText">{{ t('routeDesign.autoRoute.title') }}</h2>
                                </div>
                                <div class="auto-route-card-actions">
                                    <ActionButton
                                        :label="t('routeDesign.sidebar.closeAutoGenerate')"
                                        :icon="Close"
                                        :disabled="autoRouteGenerationLoading"
                                        @click="closeAutoRouteGenerateCard"
                                    />
                                </div>
                            </header>

                            <div class="auto-route-form-panel">
                                <el-form label-position="top" size="small" class="auto-route-form">
                                    <el-form-item :label="t('routeDesign.autoRoute.fields.startNodes')" required>
                                        <div class="auto-route-node-control">
                                            <el-select
                                                v-model="autoRouteStartNodeIds"
                                                multiple
                                                filterable
                                                clearable
                                                collapse-tags
                                                collapse-tags-tooltip
                                                :reserve-keyword="false"
                                                :disabled="!canEditRoutes || autoRouteGenerationLoading"
                                                class="auto-route-node-select"
                                                :placeholder="t('routeDesign.autoRoute.placeholders.selectNodes')"
                                            >
                                                <el-option
                                                    v-for="option in autoRouteNodeOptions"
                                                    :key="`auto-route-start-${option.id}`"
                                                    :label="option.name"
                                                    :value="option.id"
                                                >
                                                    <div class="station-route-select-option">
                                                        <span class="station-route-select-option-name">{{ option.name }}</span>
                                                        <span
                                                            v-if="option.id !== option.name"
                                                            class="station-route-select-option-id"
                                                        >
                                                            {{ option.id }}
                                                        </span>
                                                    </div>
                                                </el-option>
                                            </el-select>
                                            <ActionButton
                                                :label="t('routeDesign.autoRoute.actions.pickStart')"
                                                :icon="Aim"
                                                :type="autoRoutePickStage === 'start' ? 'primary' : 'default'"
                                                :active="autoRoutePickStage === 'start'"
                                                :disabled="!canEditRoutes || autoRouteGenerationLoading"
                                                @click="startAutoRouteNodePick('start')"
                                            />
                                        </div>
                                    </el-form-item>
                                    <el-form-item :label="t('routeDesign.autoRoute.fields.endNodes')" required>
                                        <div class="auto-route-node-control">
                                            <el-select
                                                v-model="autoRouteEndNodeIds"
                                                multiple
                                                filterable
                                                clearable
                                                collapse-tags
                                                collapse-tags-tooltip
                                                :reserve-keyword="false"
                                                :disabled="!canEditRoutes || autoRouteGenerationLoading"
                                                class="auto-route-node-select"
                                                :placeholder="t('routeDesign.autoRoute.placeholders.selectNodes')"
                                            >
                                                <el-option
                                                    v-for="option in autoRouteNodeOptions"
                                                    :key="`auto-route-end-${option.id}`"
                                                    :label="option.name"
                                                    :value="option.id"
                                                >
                                                    <div class="station-route-select-option">
                                                        <span class="station-route-select-option-name">{{ option.name }}</span>
                                                        <span
                                                            v-if="option.id !== option.name"
                                                            class="station-route-select-option-id"
                                                        >
                                                            {{ option.id }}
                                                        </span>
                                                    </div>
                                                </el-option>
                                            </el-select>
                                            <ActionButton
                                                :label="t('routeDesign.autoRoute.actions.pickEnd')"
                                                :icon="Aim"
                                                :type="autoRoutePickStage === 'end' ? 'primary' : 'default'"
                                                :active="autoRoutePickStage === 'end'"
                                                :disabled="!canEditRoutes || autoRouteGenerationLoading"
                                                @click="startAutoRouteNodePick('end')"
                                            />
                                        </div>
                                    </el-form-item>
                                </el-form>

                                <div class="auto-route-summary">
                                    {{ t('routeDesign.autoRoute.count', {
                                        start: autoRouteStartNodeIds.length,
                                        end: autoRouteEndNodeIds.length,
                                        pairs: autoRoutePairCount,
                                    }) }}
                                </div>
                                <div v-if="autoRouteGenerationStatus" class="auto-route-status">
                                    {{ autoRouteGenerationStatus }}
                                </div>

                                <div class="auto-route-form-actions">
                                    <ActionButton
                                        variant="text"
                                        :label="t('routeDesign.autoRoute.actions.generate')"
                                        :icon="Check"
                                        type="primary"
                                        :disabled="!canAutoGenerateRoutes"
                                        :loading="autoRouteGenerationLoading"
                                        @click="autoGenerateStationRoutes"
                                    />
                                    <ActionButton
                                        variant="icon-text"
                                        :label="t('routeDesign.autoRoute.actions.swapEndpoints')"
                                        :icon="Switch"
                                        :disabled="!canSwapAutoRouteEndpoints"
                                        @click="swapAutoRouteEndpoints"
                                    />
                                    <ActionButton
                                        variant="text"
                                        :label="t('routeDesign.autoRoute.actions.clear')"
                                        :icon="Close"
                                        :disabled="autoRouteGenerationLoading"
                                        @click="clearAutoRouteGenerateForm"
                                    />
                                </div>
                            </div>
                        </section>
                    </div>
                </section>

                <section
                    v-if="showRouteEndCard"
                    class="route-end-card"
                    v-loading="loadingRouteEnds || savingRouteEnd"
                >
                    <header class="route-end-card-header">
                        <div class="route-end-title-group">
                            <h2 :title="routeEndHeaderText">{{ t('routeDesign.routeEnd.title') }}</h2>
                        </div>
                        <div class="route-end-card-actions">
                            <ActionButton
                                :label="t('routeDesign.routeEnd.actions.batchDelete')"
                                :icon="Delete"
                                type="danger"
                                :disabled="!canBatchDeleteRouteEnds"
                                @click="deleteSelectedRouteEnds"
                            />
                            <el-popover
                                placement="bottom-end"
                                trigger="click"
                                width="260"
                                popper-class="route-end-filter-popover"
                            >
                                <template #reference>
                                    <ActionButton
                                        :label="t('routeDesign.routeEnd.actions.filter')"
                                        :icon="Filter"
                                        :type="routeEndFiltersActive ? 'primary' : 'default'"
                                        :active="routeEndFiltersActive"
                                    />
                                </template>
                                <div class="route-end-filter-panel">
                                    <el-select
                                        v-model="selectedRouteEndTypeFilters"
                                        multiple
                                        filterable
                                        clearable
                                        collapse-tags
                                        collapse-tags-tooltip
                                        :reserve-keyword="false"
                                        size="small"
                                        class="route-end-filter-control"
                                        :placeholder="t('routeDesign.routeEnd.filter.type')"
                                    >
                                        <el-option
                                            v-for="option in routeEndTypeFilterOptions"
                                            :key="`route-end-filter-type-${option.id}`"
                                            :label="option.name"
                                            :value="option.id"
                                        />
                                    </el-select>
                                    <ActionButton
                                        variant="text"
                                        :label="t('routeDesign.routeEnd.actions.clearFilters')"
                                        :icon="Close"
                                        class="route-end-filter-clear"
                                        :disabled="!routeEndFiltersActive"
                                        @click="clearRouteEndFilters"
                                    />
                                </div>
                            </el-popover>
                            <ActionButton
                                :label="t('routeDesign.routeEnd.actions.autoConfigure')"
                                :icon="MagicStick"
                                :disabled="!canEditRouteEnds || loadingRouteEnds || savingRouteEnd"
                                @click="autoConfigureRouteEnds"
                            />
                            <ActionButton
                                :label="t('routeDesign.routeEnd.actions.refresh')"
                                :icon="Refresh"
                                :disabled="!canLoadRouteEnds"
                                @click="loadRouteEnds()"
                            />
                            <ActionButton
                                :label="t('routeDesign.routeEnd.actions.add')"
                                :icon="Plus"
                                type="primary"
                                :disabled="!canEditRouteEnds"
                                @click="startCreateRouteEnd"
                            />
                        </div>
                    </header>

                    <div
                        ref="routeEndContentRef"
                        class="route-end-content"
                        :style="routeEndContentStyle"
                    >
                        <div class="route-end-table-wrap">
                            <el-table
                                ref="routeEndTableRef"
                                :data="filteredRouteEnds"
                                size="small"
                                height="100%"
                                row-key="id"
                                highlight-current-row
                                :current-row-key="selectedRouteEndId"
                                :empty-text="routeEndTableEmptyText"
                                @row-click="selectRouteEnd"
                                @selection-change="handleRouteEndSelectionChange"
                            >
                                <el-table-column type="selection" width="36" />
                                <el-table-column :label="t('routeDesign.sidebar.endpointInfo')" min-width="150">
                                    <template #default="{ row }">
                                        <div class="route-list-identity">
                                            <strong :title="row.id">{{ row.id }}</strong>
                                            <span class="route-type-badge" :style="getRouteEndTypeBadgeStyle(row.type)">
                                                {{ getRouteEndTypeLabel(row.type) }}
                                            </span>
                                        </div>
                                        <div class="route-list-description" :title="[row.segmentTag, row.sidingTag].filter(Boolean).join(' / ')">
                                            {{ [row.segmentTag, row.sidingTag].filter(Boolean).join(' / ') || '—' }}
                                        </div>
                                    </template>
                                </el-table-column>
                                <el-table-column prop="bindingNodeID" :label="t('routeDesign.routeEnd.fields.bindingNodeID')" width="90" show-overflow-tooltip />
                            </el-table>
                        </div>

                        <PaneDivider
                            class="route-end-divider"
                            direction="vertical"
                            :model-value="clampRouteEndStackListHeight(routeEndStackListHeight || routeEndContentHeight * 0.34)"
                            :min="120"
                            :max="Math.max(120, routeEndContentHeight - 188)"
                            :reset-value="routeEndContentHeight * 0.34"
                            :label="t('common.resize.vertical')"
                            @update:model-value="routeEndStackListHeight = clampRouteEndStackListHeight($event)"
                            @reset="routeEndStackListHeight = 0"
                        />

                        <div class="route-end-form-panel">
                            <div class="route-end-form-header">
                                <span class="route-end-form-title">{{ routeEndFormTitle }}</span>
                                <el-tag v-if="routeEndEditMode === 'create'" size="small" type="success">
                                    {{ t('routeDesign.routeEnd.states.new') }}
                                </el-tag>
                                <el-tag v-else-if="routeEndPickingNode" size="small" type="warning">
                                    {{ t('routeDesign.routeEnd.states.picking') }}
                                </el-tag>
                            </div>

                            <el-form label-position="top" size="small" class="route-end-form" :model="routeEndForm">
                                <section class="route-field-section">
                                    <h3>{{ t('routeDesign.sidebar.basicInfo') }}</h3>
                                    <div class="route-field-grid">
                                        <el-form-item :label="t('routeDesign.routeEnd.fields.id')">
                                            <el-input
                                                v-model="routeEndForm.id"
                                                :placeholder="t('routeDesign.routeEnd.placeholders.autoId')"
                                                disabled
                                            />
                                        </el-form-item>
                                        <el-form-item :label="t('routeDesign.routeEnd.fields.bindingNodeID')" required>
                                            <div class="route-end-binding-control">
                                                <el-input
                                                    v-model="routeEndForm.bindingNodeID"
                                                    disabled
                                                />
                                                <ActionButton
                                                    :label="t('routeDesign.routeEnd.actions.pickNode')"
                                                    :icon="Aim"
                                                    :type="routeEndPickingNode ? 'primary' : 'default'"
                                                    :active="routeEndPickingNode"
                                                    :disabled="!canEditRouteEnds || savingRouteEnd"
                                                    @click="startRouteEndNodePick"
                                                />
                                            </div>
                                        </el-form-item>
                                        <el-form-item :label="t('routeDesign.routeEnd.fields.type')" class="is-wide">
                                            <el-select
                                                v-model="routeEndForm.type"
                                                filterable
                                                default-first-option
                                                clearable
                                                :disabled="!canEditRouteEnds || savingRouteEnd"
                                                class="route-end-full-control"
                                            >
                                                <el-option
                                                    v-for="option in routeEndTypeOptions"
                                                    :key="option.value"
                                                    :label="t(option.labelKey)"
                                                    :value="option.value"
                                                />
                                            </el-select>
                                        </el-form-item>
                                    </div>
                                </section>
                                <section class="route-field-section">
                                    <h3>{{ t('routeDesign.sidebar.endpointTags') }}</h3>
                                    <div class="route-field-grid">
                                        <el-form-item :label="t('routeDesign.routeEnd.fields.segmentTag')">
                                            <el-input
                                                v-model="routeEndForm.segmentTag"
                                                :disabled="!canEditRouteEnds || savingRouteEnd"
                                            />
                                        </el-form-item>
                                        <el-form-item :label="t('routeDesign.routeEnd.fields.sidingTag')">
                                            <el-input
                                                v-model="routeEndForm.sidingTag"
                                                :disabled="!canEditRouteEnds || savingRouteEnd"
                                            />
                                        </el-form-item>
                                    </div>
                                </section>
                            </el-form>

                            <div class="route-end-form-actions">
                                <el-button
                                    class="route-action-delete"
                                    type="danger"
                                    size="small"
                                    :disabled="!selectedRouteEndId || savingRouteEnd"
                                    @click="deleteSelectedRouteEnd"
                                >{{ t('routeDesign.routeEnd.actions.delete') }}</el-button>
                                <el-button
                                    size="small"
                                    :disabled="savingRouteEnd"
                                    @click="cancelRouteEndEdit"
                                >{{ t('routeDesign.routeEnd.actions.cancel') }}</el-button>
                                <el-button
                                    type="primary"
                                    size="small"
                                    :disabled="!canSaveRouteEnd"
                                    @click="saveRouteEnd"
                                >{{ t('routeDesign.routeEnd.actions.save') }}</el-button>
                            </div>
                        </div>
                    </div>
                </section>
            </aside>
        </div>
    </section>
</template>

<script setup lang="ts">
import ActionButton from '@/components/ui/ActionButton.vue'
import PaneDivider from '@/components/ui/PaneDivider.vue'
import { useDraggablePopover } from '@/components/ui/useDraggablePopover'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Aim, Check, Close, Delete, Filter, Guide, Location, MagicStick, Plus, Refresh, Search, Switch } from '@element-plus/icons-vue'
import axios from '@/utils/axios'
import { useStationSchemeSelection } from './useStationSchemeSelection'
import StationLayoutEditor from './components/StationLayoutEditor.vue'
import StationLayoutViewToolbar from './components/StationLayoutViewToolbar.vue'
import { getStationRouteHighlightColor, routeHighlightColors } from './routeColors'
import { inferStationRouteType, isDwellingRoute, isHomeSignalType, isThroughRouteType } from './routeTypes'
import { allowedRouteTrainTypes, readRouteTrainTypes, changeRouteTrainTypes, inferRouteTrainTypes, type RouteTrainType, type RouteTrainTypeTrack } from './routeTrainTypes'

interface StationSchemeOption {
    id: string
    name: string
    unavailable?: boolean
}

interface StationRouteEnd {
    instanceID: string
    stationSchemeID: string
    id: string
    bindingNodeID: string
    type: string
    segmentTag: string
    sidingTag: string
}

interface StationRoute {
    instanceID: string
    stationSchemeID: string
    id: string
    type: string
    trainTypes: RouteTrainType[]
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
}

interface RouteValidationIssue {
    id: string
    description: string | null
    start: string | null
    end: string | null
    blocker: string | null
    differences: { field: StationRouteObjectListField; actual: string[]; expected: string[] }[]
}

interface RouteValidationReport {
    routes: unknown[]
    issues: RouteValidationIssue[]
    confirmationToken: string | null
    changed: boolean
    corrected: number
}

type StationRouteObjectListField = 'nodeList' | 'linkList' | 'switchList' | 'cellList' | 'interruptCellList' | 'signalList'
type StationRouteTagListField = 'allowanceTags' | 'forbiddenTags'
type StationRouteListField = StationRouteObjectListField | StationRouteTagListField
type StationRouteFilterField = 'types' | 'startNodeIds' | 'endNodeIds' | 'nodeIds' | 'linkIds' | 'cellIds' | 'switchIds' | 'signalIds'
type StationRouteObjectFilterField = Exclude<StationRouteFilterField, 'types'>

interface RouteListFieldControl {
    field: StationRouteListField
    labelKey: string
    placeholderKey: string
    allowCreate: boolean
    showAllTags?: boolean
}

interface RouteListSelectOption {
    id: string
    name: string
}

interface RouteEndTypeOption {
    value: string
    labelKey: string
}

interface RouteFilterControl {
    field: StationRouteObjectFilterField
    placeholderKey: string
    optionField: StationRouteObjectListField
}

interface RouteEndAutoSource {
    id: string
    name: string
    type: string
    bindingNodeID: string
}

interface RouteEndAutoCandidate {
    bindingNodeID: string
    type: string
    segmentTag: string
    sidingTag: string
    sourceId: string
    sourceName: string
    sourceKind: 'signal' | 'bufferStop'
}

interface RouteEndAutoPlan {
    candidates: RouteEndAutoCandidate[]
    scanned: number
    skippedExisting: number
    skippedDuplicate: number
    skippedUnbound: number
}

type StationRouteFilters = Record<StationRouteFilterField, string[]>
type RouteObjectOptionMap = Record<StationRouteObjectListField, RouteListSelectOption[]>
type RouteListFilterQueryMap = Record<StationRouteListField, string>

interface StationRouteSearchCandidate {
    index: number
    type: string
    direction: string
    nodeIds: string[]
    linkIds: string[]
    switchIds: string[]
    cellIds: string[]
    signalIds: string[]
    nodeList: string
    linkList: string
    switchList: string
    cellList: string
    signalList: string
    startNodeID: string
    endNodeID: string
}

interface RouteNodePickPayload {
    target?: string
    nodeId?: string
    nodeID?: string
}

type RouteEndEditMode = 'none' | 'create' | 'edit'
type StationRouteEditMode = 'none' | 'create' | 'edit'
type StationRouteNodePickStage = 'none' | 'start' | 'end'
type AutoRouteNodePickStage = 'none' | 'start' | 'end'

const props = withDefaults(defineProps<{
    selectedInstanceId?: string | null
    active?: boolean
}>(), {
    selectedInstanceId: '',
    active: true,
})

const { t } = useI18n()

const stationLayoutEditorRef = ref<any>(null)
const splitContainerRef = ref<HTMLElement | null>(null)
const layoutViewportRef = ref<HTMLElement | null>(null)
const stationRouteContentRef = ref<HTMLElement | null>(null)
const stationRouteListRef = ref<HTMLElement | null>(null)
const routeEndContentRef = ref<HTMLElement | null>(null)
const routeEndTableRef = ref<any>(null)
const currentStationSchemeId = useStationSchemeSelection(() => props.selectedInstanceId)
const loadingStationSchemes = ref(false)
const loadingData = ref(false)
const loadingRouteEnds = ref(false)
const savingRouteEnd = ref(false)
const loadingRoutes = ref(false)
const savingRoute = ref(false)
const generatingRouteDescription = ref(false)
const generatingInterruptCells = ref(false)
const generatingDwellingRoutes = ref(false)
const routeSearchLoading = ref(false)
const validatingRoutes = ref(false)
const validationDialogVisible = ref(false)
const saveReview = ref<{ issue: RouteValidationIssue; confirmationToken: string | null; changed: boolean } | null>(null)
const validationReport = ref<RouteValidationReport | null>(null)
const displayedIssues = computed(() => saveReview.value ? [saveReview.value.issue] : validationReport.value?.issues ?? [])
const invalidRouteIds = computed(() => new Set(validationReport.value?.issues.map(issue => issue.id)))
const repairableRouteCount = computed(() => validationReport.value?.issues.filter(issue => !issue.blocker).length ?? 0)
const rematchingRoute = ref(false)
const stationSchemeOptions = ref<StationSchemeOption[]>([])
const layoutDisplayStyles = ref<Record<string, unknown>>({})
const layoutCells = ref<any[]>([])
const layoutTracks = ref<RouteTrainTypeTrack[]>([])
const layoutSignals = ref<RouteEndAutoSource[]>([])
const layoutBufferStops = ref<RouteEndAutoSource[]>([])
const layoutGridSpacing = ref(20)
const layoutScaleX = ref(1)
const layoutScaleY = ref(1)
const viewToolbarDensity = ref('compact')
const showLayoutGrid = ref(true)
const showLayoutNodes = ref(true)
const showLayoutCurveArc = ref(true)
const showLayoutCellNames = ref(false)
const routeObjectOptions = ref<RouteObjectOptionMap>(createEmptyRouteObjectOptions())
const routeListFilterQueries = ref<RouteListFilterQueryMap>(createEmptyRouteListFilterQueries())
const leftPaneWidth = ref(0)
const splitContainerWidth = ref(0)
const stationRouteContentHeight = ref(0)
const stationRouteListWidth = ref(0)
// Stacked route cards are narrower than 400px, so their lists always use the compact columns.
const isCompactStationRouteList = computed(() => stationRouteListWidth.value > 0 && stationRouteListWidth.value < 400)
const routeEndContentHeight = ref(0)
const stationRouteStackListHeight = ref(0)
const routeEndStackListHeight = ref(0)
const showStationRouteCard = ref(true)
const showRouteEndCard = ref(false)
const showAutoRouteGenerateCard = ref(false)
const autoRoutePickStage = ref<AutoRouteNodePickStage>('none')
const autoRouteStartNodeIds = ref<string[]>([])
const autoRouteEndNodeIds = ref<string[]>([])
const autoRouteGenerationLoading = ref(false)
const autoRouteGenerationStatus = ref('')
const isRouteDataPaneVisible = computed(() => (
    showStationRouteCard.value || showRouteEndCard.value
))
const stationRoutes = ref<StationRoute[]>([])
const selectedRouteId = ref('')
const selectedRouteSelectionIds = ref<string[]>([])
const routeOriginalId = ref('')
const routeEditMode = ref<StationRouteEditMode>('none')
const routeNodePickStage = ref<StationRouteNodePickStage>('none')
const routeSearchDialogVisible = ref(false)
const routeSearchPopoverRef = ref<HTMLElement | null>(null)
const {
    style: routeSearchPopoverStyle, dragging: routeSearchPopoverDragging,
    startDrag: startRouteSearchPopoverDrag, moveDrag: moveRouteSearchPopoverDrag,
    stopDrag: stopRouteSearchPopoverDrag,
} = useDraggablePopover(routeSearchPopoverRef)
const routeSearchCandidates = ref<StationRouteSearchCandidate[]>([])
const routeSearchFilterNodeIds = ref<string[]>([])
const routeSearchPickingNodes = ref(false)
const selectedRouteCandidateIndex = ref(-1)
const routeForm = ref<StationRoute>({
    instanceID: props.selectedInstanceId || '',
    stationSchemeID: '',
    id: '',
    type: '',
    trainTypes: allowedRouteTrainTypes(''),
    description: '',
    nodeList: '',
    linkList: '',
    switchList: '',
    cellList: '',
    interruptCellList: '',
    signalList: '',
    allowanceTags: '',
    forbiddenTags: '',
    startNodeID: '',
    endNodeID: '',
})
const routeFilters = ref<StationRouteFilters>(createEmptyRouteFilters())
const routeFilterQuery = ref('')
const normalizedRouteFilterQuery = computed(() => routeFilterQuery.value.trim().toLowerCase())
const routeEnds = ref<StationRouteEnd[]>([])
const selectedRouteEndId = ref('')
const selectedRouteEndSelectionIds = ref<string[]>([])
const selectedRouteEndTypeFilters = ref<string[]>([])
const routeEndOriginalId = ref('')
const routeEndEditMode = ref<RouteEndEditMode>('none')
const routeEndPickingNode = ref(false)
const routeEndForm = ref<StationRouteEnd>({
    instanceID: props.selectedInstanceId || '',
    stationSchemeID: '',
    id: '',
    bindingNodeID: '',
    type: '',
    segmentTag: '',
    sidingTag: '',
})
const routeEndTypeOptions: RouteEndTypeOption[] = [
    { value: 'StationEntrance', labelKey: 'routeDesign.routeEnd.types.stationEntrance' },
    { value: 'StationExit', labelKey: 'routeDesign.routeEnd.types.stationExit' },
    { value: 'StationEntranceAndExit', labelKey: 'routeDesign.routeEnd.types.stationEntranceAndExit' },
    { value: 'DepartureSignal', labelKey: 'routeDesign.routeEnd.types.departureSignal' },
    { value: 'ShuntingSignal', labelKey: 'routeDesign.routeEnd.types.shuntingSignal' },
    { value: 'LocomotiveDepot', labelKey: 'routeDesign.routeEnd.types.locomotiveDepot' },
    { value: 'LocomotiveWaitingLine', labelKey: 'routeDesign.routeEnd.types.locomotiveWaitingLine' },
    { value: 'bufferStop', labelKey: 'routeDesign.routeEnd.types.bufferStop' },
    { value: 'Others', labelKey: 'routeDesign.routeEnd.types.others' },
]
const routeEndTypeBadgeStyles: Record<string, { backgroundColor: string; color: string }> = {
    stationentrance: { backgroundColor: '#fee2e2', color: '#991b1b' },
    stationexit: { backgroundColor: '#dbeafe', color: '#1e40af' },
    stationentranceandexit: { backgroundColor: '#ede9fe', color: '#5b21b6' },
    departuresignal: { backgroundColor: '#cffafe', color: '#155e75' },
    shuntingsignal: { backgroundColor: '#fef3c7', color: '#92400e' },
    locomotivedepot: { backgroundColor: '#dcfce7', color: '#166534' },
    locomotivewaitingline: { backgroundColor: '#ccfbf1', color: '#115e59' },
    bufferstop: { backgroundColor: '#fce7f3', color: '#9d174d' },
    others: { backgroundColor: '#f1f5f9', color: '#475569' },
}
const routeTypeOptions = [
    'Arrival',
    'Departure',
    'Through',
    'Shunting',
    'Locomotive',
    'Dwelling',
]
const routeBadgeStyles: Record<string, { backgroundColor: string; color: string }> = {
    [routeHighlightColors.arrival]: { backgroundColor: '#f5e7e7', color: '#8f4e4e' },
    [routeHighlightColors.departure]: { backgroundColor: '#e8eef7', color: '#49658c' },
    [routeHighlightColors.through]: { backgroundColor: '#ecfeff', color: '#0e7490' },
    [routeHighlightColors.locomotive]: { backgroundColor: '#e6f0e9', color: '#4b7158' },
    [routeHighlightColors.shunting]: { backgroundColor: '#f4efda', color: '#7b672f' },
    [routeHighlightColors.dwelling]: { backgroundColor: '#f3e8ff', color: '#7e22ce' },
}
const stationRouteTypeLabelKeys: Record<string, string> = {
    arrival: 'routeDesign.stationRoute.types.arrival',
    '接车': 'routeDesign.stationRoute.types.arrival',
    '接车进路': 'routeDesign.stationRoute.types.arrival',
    through: 'routeDesign.stationRoute.types.through',
    pass: 'routeDesign.stationRoute.types.through',
    '通过': 'routeDesign.stationRoute.types.through',
    '通过进路': 'routeDesign.stationRoute.types.through',
    departure: 'routeDesign.stationRoute.types.departure',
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
const routeListFieldControls: RouteListFieldControl[] = [
    {
        field: 'nodeList',
        labelKey: 'routeDesign.stationRoute.fields.nodeList',
        placeholderKey: 'routeDesign.stationRoute.placeholders.selectRouteItems',
        allowCreate: false,
    },
    {
        field: 'linkList',
        labelKey: 'routeDesign.stationRoute.fields.linkList',
        placeholderKey: 'routeDesign.stationRoute.placeholders.selectRouteItems',
        allowCreate: false,
    },
    {
        field: 'switchList',
        showAllTags: true,
        labelKey: 'routeDesign.stationRoute.fields.switchList',
        placeholderKey: 'routeDesign.stationRoute.placeholders.selectRouteItems',
        allowCreate: false,
    },
    {
        field: 'cellList',
        showAllTags: true,
        labelKey: 'routeDesign.stationRoute.fields.cellList',
        placeholderKey: 'routeDesign.stationRoute.placeholders.selectRouteItems',
        allowCreate: false,
    },
    {
        field: 'interruptCellList',
        labelKey: 'routeDesign.stationRoute.fields.interruptCellList',
        placeholderKey: 'routeDesign.stationRoute.placeholders.selectRouteItems',
        allowCreate: false,
    },
    {
        field: 'signalList',
        showAllTags: true,
        labelKey: 'routeDesign.stationRoute.fields.signalList',
        placeholderKey: 'routeDesign.stationRoute.placeholders.selectRouteItems',
        allowCreate: false,
    },
    {
        field: 'allowanceTags',
        labelKey: 'routeDesign.stationRoute.fields.allowanceTags',
        placeholderKey: 'routeDesign.stationRoute.placeholders.selectRouteTags',
        allowCreate: true,
    },
    {
        field: 'forbiddenTags',
        labelKey: 'routeDesign.stationRoute.fields.forbiddenTags',
        placeholderKey: 'routeDesign.stationRoute.placeholders.selectRouteTags',
        allowCreate: true,
    },
]
const routeListFieldGroups = [
    {
        labelKey: 'routeDesign.sidebar.pathObjects',
        fields: routeListFieldControls.filter(field => !['interruptCellList', 'allowanceTags', 'forbiddenTags'].includes(field.field)),
    },
    {
        labelKey: 'routeDesign.sidebar.operationRules',
        fields: routeListFieldControls.filter(field => ['interruptCellList', 'allowanceTags', 'forbiddenTags'].includes(field.field)),
    },
]
const routeFilterFieldControls: RouteFilterControl[] = [
    {
        field: 'startNodeIds',
        placeholderKey: 'routeDesign.stationRoute.filter.startNode',
        optionField: 'nodeList',
    },
    {
        field: 'endNodeIds',
        placeholderKey: 'routeDesign.stationRoute.filter.endNode',
        optionField: 'nodeList',
    },
    {
        field: 'nodeIds',
        placeholderKey: 'routeDesign.stationRoute.filter.node',
        optionField: 'nodeList',
    },
    {
        field: 'linkIds',
        placeholderKey: 'routeDesign.stationRoute.filter.link',
        optionField: 'linkList',
    },
    {
        field: 'cellIds',
        placeholderKey: 'routeDesign.stationRoute.filter.cell',
        optionField: 'cellList',
    },
    {
        field: 'switchIds',
        placeholderKey: 'routeDesign.stationRoute.filter.switch',
        optionField: 'switchList',
    },
    {
        field: 'signalIds',
        placeholderKey: 'routeDesign.stationRoute.filter.signal',
        optionField: 'signalList',
    },
]

const selectedInstanceId = computed(() => props.selectedInstanceId?.trim() || '')
const leftPaneStyle = computed(() => {
    if (!isRouteDataPaneVisible.value) {
        return { flexBasis: '100%', flexGrow: '1' }
    }
    return leftPaneWidth.value > 0
        ? { flexBasis: `${leftPaneWidth.value}px` }
        : { flexBasis: '64%' }
})

function toggleRouteDataPanel(panel: 'stationRoute' | 'routeEnd') {
    if (panel === 'stationRoute') {
        const nextVisible = !showStationRouteCard.value
        if (nextVisible) showRouteEndCard.value = false
        showStationRouteCard.value = nextVisible
        return
    }

    const nextVisible = !showRouteEndCard.value
    if (nextVisible) {
        showStationRouteCard.value = false
        showAutoRouteGenerateCard.value = false
    }
    showRouteEndCard.value = nextVisible
}
const stationRouteContentStyle = computed((): Record<string, string> => {
    if (stationRouteStackListHeight.value <= 0) return {}

    return { '--station-route-list-height': `${stationRouteStackListHeight.value}px` }
})
const routeEndContentStyle = computed((): Record<string, string> => {
    if (routeEndStackListHeight.value <= 0) return {}

    return { '--route-end-list-height': `${routeEndStackListHeight.value}px` }
})
const canLoadRoutes = computed(() => Boolean(selectedInstanceId.value && currentStationSchemeId.value.trim()))
const canEditRoutes = computed(() => canLoadRoutes.value && !loadingData.value && !generatingDwellingRoutes.value && !validatingRoutes.value)
const canGenerateInterruptCells = computed(() => canEditRoutes.value && !loadingRoutes.value && !savingRoute.value && !rematchingRoute.value && !generatingInterruptCells.value && !generatingDwellingRoutes.value)
const canGenerateDwellingRoutes = computed(() => canEditRoutes.value && !loadingRoutes.value && !savingRoute.value && !routeSearchLoading.value && !rematchingRoute.value && !generatingRouteDescription.value && !generatingInterruptCells.value && !generatingDwellingRoutes.value && !autoRouteGenerationLoading.value)
const canValidateRoutes = computed(() => canGenerateDwellingRoutes.value && !routeSearchDialogVisible.value)
const canLoadRouteEnds = computed(() => Boolean(selectedInstanceId.value && currentStationSchemeId.value.trim()))
const canEditRouteEnds = computed(() => canLoadRouteEnds.value && !loadingData.value)
const autoRoutePairCount = computed(() => autoRouteStartNodeIds.value.length * autoRouteEndNodeIds.value.length)
const canSwapAutoRouteEndpoints = computed(() => (
    canEditRoutes.value &&
    !autoRouteGenerationLoading.value &&
    (autoRouteStartNodeIds.value.length > 0 || autoRouteEndNodeIds.value.length > 0)
))
const canAutoGenerateRoutes = computed(() => (
    canEditRoutes.value &&
    !autoRouteGenerationLoading.value &&
    !generatingInterruptCells.value &&
    autoRouteStartNodeIds.value.length > 0 &&
    autoRouteEndNodeIds.value.length > 0
))
const canBatchDeleteRoutes = computed(() => (
    canEditRoutes.value &&
    !autoRouteGenerationLoading.value &&
    !savingRoute.value &&
    !generatingInterruptCells.value &&
    selectedRouteSelectionIds.value.length > 0
))
const canBatchDeleteRouteEnds = computed(() => (
    canEditRouteEnds.value &&
    !savingRouteEnd.value &&
    selectedRouteEndSelectionIds.value.length > 0
))
const selectedStationRoute = computed(() => (
    stationRoutes.value.find((item) => item.id === selectedRouteId.value) || null
))
const routeFilterTypeOptions = computed<RouteListSelectOption[]>(() => (
    normalizeRouteListValues([
        ...routeTypeOptions,
        ...stationRoutes.value.map((route) => route.type),
        routeForm.value.type,
    ]).map((id) => ({ id, name: getStationRouteTypeLabel(id) }))
))
const autoRouteNodeOptions = computed<RouteListSelectOption[]>(() => {
    const optionsById = new Map<string, RouteListSelectOption>()

    for (const option of routeObjectOptions.value.nodeList) {
        if (!option.id || optionsById.has(option.id)) continue
        optionsById.set(option.id, option)
    }

    for (const id of normalizeRouteListValues([
        ...autoRouteStartNodeIds.value,
        ...autoRouteEndNodeIds.value,
    ])) {
        if (optionsById.has(id)) continue
        optionsById.set(id, getRouteListFallbackOption(id))
    }

    return sortRouteListOptions(Array.from(optionsById.values()))
})
const routeFiltersActive = computed(() => (
    !!normalizedRouteFilterQuery.value || Object.values(routeFilters.value).some((values) => values.length > 0)
))
const filteredStationRoutes = computed(() => (
    stationRoutes.value.filter((route) => routeMatchesFilters(route))
))
const routeEndFiltersActive = computed(() => selectedRouteEndTypeFilters.value.length > 0)
const filteredRouteEnds = computed(() => (
    routeEnds.value.filter((routeEnd) => routeEndMatchesFilters(routeEnd))
))
const routeEndTypeFilterOptions = computed<RouteListSelectOption[]>(() => {
    const optionsById = new Map<string, RouteListSelectOption>()

    for (const option of routeEndTypeOptions) {
        optionsById.set(option.value, {
            id: option.value,
            name: t(option.labelKey),
        })
    }

    for (const type of normalizeRouteListValues([
        ...routeEnds.value.map((routeEnd) => routeEnd.type),
        ...selectedRouteEndTypeFilters.value,
    ])) {
        if (optionsById.has(type)) continue
        optionsById.set(type, { id: type, name: getRouteEndTypeLabel(type) || type })
    }

    return Array.from(optionsById.values())
})
const stationRouteTableEmptyText = computed(() => (
    routeFiltersActive.value
        ? t('routeDesign.stationRoute.filter.empty')
        : t('routeDesign.stationRoute.empty')
))
const routeEndTableEmptyText = computed(() => (
    routeEndFiltersActive.value
        ? t('routeDesign.routeEnd.filter.empty')
        : t('routeDesign.routeEnd.empty')
))
const stationRouteListSummary = computed(() => (
    selectedRouteSelectionIds.value.length > 0
        ? t('routeDesign.stationRoute.selection.count', {
            selected: selectedRouteSelectionIds.value.length,
            total: stationRoutes.value.length,
        })
        : routeFiltersActive.value
            ? t('routeDesign.stationRoute.filter.count', {
                filtered: filteredStationRoutes.value.length,
                total: stationRoutes.value.length,
            })
            : t('routeDesign.stationRoute.count', { count: stationRoutes.value.length })
))
const routeNodePickTarget = computed(() => {
    if (routeNodePickStage.value === 'start') return 'stationRouteStartNode'
    if (routeNodePickStage.value === 'end') return 'stationRouteEndNode'
    return ''
})
const selectedRouteEnd = computed(() => (
    routeEnds.value.find((item) => item.id === selectedRouteEndId.value) || null
))
const routeEndPickTarget = computed(() => {
    if (routeEndPickingNode.value) return 'stationRouteEndBindingNode'
    if (showRouteEndCard.value) return 'stationRouteEndBoundNode'
    return ''
})
const autoRoutePickTarget = computed(() => {
    if (autoRoutePickStage.value === 'start') return 'autoRouteStartNode'
    if (autoRoutePickStage.value === 'end') return 'autoRouteEndNode'
    return ''
})
const routePickTarget = computed(() => routeSearchDialogVisible.value
    ? (routeSearchPickingNodes.value ? 'routeSearchFilterNode' : '')
    : routeNodePickTarget.value || autoRoutePickTarget.value || routeEndPickTarget.value)
const filteredRouteSearchCandidates = computed(() => routeSearchCandidates.value.filter(candidate => {
    const nodeIds = new Set([...candidate.nodeIds, candidate.startNodeID, candidate.endNodeID])
    return routeSearchFilterNodeIds.value.every(nodeId => nodeIds.has(nodeId))
}))
const selectedRouteCandidate = computed(() => (
    filteredRouteSearchCandidates.value.find((item) => item.index === selectedRouteCandidateIndex.value) || null
))
watch(filteredRouteSearchCandidates, candidates => {
    if (!candidates.some(candidate => candidate.index === selectedRouteCandidateIndex.value)) {
        selectedRouteCandidateIndex.value = candidates[0]?.index ?? -1
    }
}, { flush: 'sync' })
const highlightedRoutePathNodeIds = computed(() => {
    if (routeSearchDialogVisible.value) return selectedRouteCandidate.value?.nodeIds || []
    if (showRouteEndCard.value || showAutoRouteGenerateCard.value) return []

    const routeNodeIds = normalizeRouteListValues(parseRouteIdText(routeForm.value.nodeList))
    if (routeNodeIds.length > 0) return routeNodeIds

    const startNodeID = routeForm.value.startNodeID || selectedStationRoute.value?.startNodeID || ''
    const endNodeID = routeForm.value.endNodeID || selectedStationRoute.value?.endNodeID || ''
    return normalizeRouteListValues([startNodeID, endNodeID])
})
const highlightedRouteNodeIds = computed(() => {
    if (routeSearchDialogVisible.value) {
        return normalizeRouteListValues([...highlightedRoutePathNodeIds.value, ...routeSearchFilterNodeIds.value])
    }
    // Hidden panels retain their form state, but must not contribute highlights.
    if (showRouteEndCard.value) {
        return normalizeRouteListValues([
            routeEndForm.value.bindingNodeID || selectedRouteEnd.value?.bindingNodeID || '',
        ])
    }
    if (showAutoRouteGenerateCard.value) {
        return normalizeRouteListValues([...autoRouteStartNodeIds.value, ...autoRouteEndNodeIds.value])
    }

    const ids = new Set<string>()
    for (const id of highlightedRoutePathNodeIds.value) {
        if (id) ids.add(id)
    }

    const startNodeID = routeForm.value.startNodeID || selectedStationRoute.value?.startNodeID || ''
    const endNodeID = routeForm.value.endNodeID || selectedStationRoute.value?.endNodeID || ''
    if (startNodeID) ids.add(startNodeID)
    if (endNodeID) ids.add(endNodeID)

    return Array.from(ids)
})
const highlightedRouteArrowNodeIds = computed(() => highlightedRoutePathNodeIds.value)
const highlightedRouteLinkIds = computed(() => {
    if (routeSearchDialogVisible.value) return selectedRouteCandidate.value?.linkIds || []
    if (showRouteEndCard.value || showAutoRouteGenerateCard.value) return []

    return parseRouteIdText(routeForm.value.linkList)
})
const highlightedStationRouteType = computed(() => (
    routeForm.value.type ||
    selectedStationRoute.value?.type ||
    (
        highlightedRoutePathNodeIds.value.length >= 2
            ? getAutoGeneratedRouteType(
                highlightedRoutePathNodeIds.value[0] || '',
                highlightedRoutePathNodeIds.value[highlightedRoutePathNodeIds.value.length - 1] || ''
            )
            : ''
    )
))
const highlightedRouteColor = computed(() => getStationRouteHighlightColor(highlightedStationRouteType.value))
const highlightedRouteArrowVisible = computed(() => highlightedRouteArrowNodeIds.value.length >= 2)
const highlightedRoutes = computed(() => {
    if (routeSearchDialogVisible.value) return []
    if (showRouteEndCard.value || showAutoRouteGenerateCard.value) return []

    const selectedIds = new Set(selectedRouteSelectionIds.value)
    const selectedRoutes = stationRoutes.value.filter((route) => selectedIds.has(route.id))
    if (selectedRoutes.length === 0) return []

    const preview = {
        key: 'route-preview',
        nodeIds: highlightedRouteNodeIds.value,
        linkIds: highlightedRouteLinkIds.value,
        arrowNodeIds: highlightedRouteArrowNodeIds.value,
        color: highlightedRouteColor.value,
        arrowVisible: highlightedRouteArrowVisible.value,
    }
    const routes = selectedRoutes.map((route) => {
        if (route.id === selectedRouteId.value) return { ...preview, key: `station-route:${route.id}` }

        const pathNodeIds = normalizeRouteListValues(parseRouteIdText(route.nodeList))
        const arrowNodeIds = pathNodeIds.length > 0
            ? pathNodeIds
            : normalizeRouteListValues([route.startNodeID, route.endNodeID])
        const type = route.type || getAutoGeneratedRouteType(
            arrowNodeIds[0] || '',
            arrowNodeIds[arrowNodeIds.length - 1] || ''
        )
        return {
            key: `station-route:${route.id}`,
            nodeIds: normalizeRouteListValues([...arrowNodeIds, route.startNodeID, route.endNodeID]),
            linkIds: parseRouteIdText(route.linkList),
            arrowNodeIds,
            color: getStationRouteHighlightColor(type),
            arrowVisible: arrowNodeIds.length >= 2,
        }
    })
    if (!selectedIds.has(selectedRouteId.value) && (
        routeEditMode.value === 'create' || routeSearchDialogVisible.value || routeNodePickStage.value !== 'none'
    )) {
        routes.push(preview)
    }
    return routes
})
const stationRouteHeaderText = computed(() => {
    if (routeNodePickStage.value === 'start') return t('routeDesign.stationRoute.messages.pickStart')
    if (routeNodePickStage.value === 'end') return t('routeDesign.stationRoute.messages.pickEnd')
    if (routeFiltersActive.value) {
        return t('routeDesign.stationRoute.filter.count', {
            filtered: filteredStationRoutes.value.length,
            total: stationRoutes.value.length,
        })
    }
    return t('routeDesign.stationRoute.count', { count: stationRoutes.value.length })
})
const stationRouteFormTitle = computed(() => {
    if (routeEditMode.value === 'create') return t('routeDesign.stationRoute.form.newTitle')
    if (selectedRouteId.value) return t('routeDesign.stationRoute.form.editTitle')
    return t('routeDesign.stationRoute.form.emptyTitle')
})
const canSaveRoute = computed(() => (
    canEditRoutes.value &&
    !savingRoute.value &&
    !rematchingRoute.value &&
    !generatingRouteDescription.value &&
    !generatingInterruptCells.value &&
    (routeEditMode.value === 'create' || Boolean(routeForm.value.id.trim()))
))
const canRematchRoute = computed(() => canSaveRoute.value && !!routeForm.value.startNodeID.trim() && !!routeForm.value.endNodeID.trim() &&
    !loadingRoutes.value && !routeSearchLoading.value &&
    !routeSearchDialogVisible.value && routeNodePickStage.value === 'none')
const routeTagOptions = computed<Record<StationRouteTagListField, RouteListSelectOption[]>>(() => ({
    allowanceTags: buildRouteTagOptions('allowanceTags'),
    forbiddenTags: buildRouteTagOptions('forbiddenTags'),
}))
const routeSearchDialogSubtitle = computed(() => (
    routeSearchFilterNodeIds.value.length
        ? t('routeDesign.stationRoute.searchDialog.filteredCount', {
            filtered: filteredRouteSearchCandidates.value.length, total: routeSearchCandidates.value.length,
        })
        : t('routeDesign.stationRoute.searchDialog.count', { count: routeSearchCandidates.value.length })
))
const visibleRoutePanelCount = computed(() => (
    Number(showStationRouteCard.value) +
    Number(showRouteEndCard.value)
))
const autoRouteGenerateHeaderText = computed(() => {
    if (autoRoutePickStage.value === 'start') return t('routeDesign.autoRoute.messages.pickStart')
    if (autoRoutePickStage.value === 'end') return t('routeDesign.autoRoute.messages.pickEnd')
    return t('routeDesign.autoRoute.count', {
        start: autoRouteStartNodeIds.value.length,
        end: autoRouteEndNodeIds.value.length,
        pairs: autoRoutePairCount.value,
    })
})
const routeEndHeaderText = computed(() => (
    routeEndPickingNode.value
        ? t('routeDesign.routeEnd.messages.pickNode')
        : routeEndFiltersActive.value
            ? t('routeDesign.routeEnd.filter.count', {
                filtered: filteredRouteEnds.value.length,
                total: routeEnds.value.length,
            })
            : t('routeDesign.routeEnd.count', { count: routeEnds.value.length })
))
const routeEndFormTitle = computed(() => {
    if (routeEndEditMode.value === 'create') return t('routeDesign.routeEnd.form.newTitle')
    if (selectedRouteEndId.value) return t('routeDesign.routeEnd.form.editTitle')
    return t('routeDesign.routeEnd.form.emptyTitle')
})
const canSaveRouteEnd = computed(() => (
    canEditRouteEnds.value &&
    !savingRouteEnd.value &&
    Boolean(routeEndForm.value.bindingNodeID.trim()) &&
    (routeEndEditMode.value === 'create' || Boolean(routeEndForm.value.id.trim()))
))

let stationSchemeLoadVersion = 0
let disposed = false
let layoutLoadVersion = 0
let routeSaveVersion = 0
let routeLoadVersion = 0
let routeSearchVersion = 0
let routeEndLoadVersion = 0
let activationVersion = 0
let routeFormBaseline = ''
let routeEndFormBaseline = ''
let refreshingLayoutReferences = false
let pendingLayoutFit = false
let resizeObserver: ResizeObserver | null = null

function hasRouteDraft() {
    return routeEditMode.value === 'create' || savingRoute.value || !!saveReview.value
        || routeNodePickStage.value !== 'none' || routeSearchLoading.value
        || routeSearchDialogVisible.value || routeSearchCandidates.value.length > 0
        || routeEditMode.value === 'edit' && JSON.stringify(routeForm.value) !== routeFormBaseline
}

function hasRouteEndDraft() {
    return routeEndEditMode.value === 'create' || savingRouteEnd.value
        || routeEndPickingNode.value
        || routeEndEditMode.value === 'edit' && JSON.stringify(routeEndForm.value) !== routeEndFormBaseline
}

function readString(source: any, ...keys: string[]): string {
    if (!source || typeof source !== 'object') return ''

    for (const key of keys) {
        const value = source[key]
        if (value !== undefined && value !== null) return String(value)
    }

    return ''
}

function normalizeStationRouteType(type: string): string {
    return String(type || '').trim().replace(/\s+/g, '').toLowerCase()
}

function getStationRouteTypeLabel(type: string): string {
    const routeType = String(type || '').trim()
    if (!routeType) return ''

    const labelKey = stationRouteTypeLabelKeys[normalizeStationRouteType(routeType)]
    return labelKey ? t(labelKey) : routeType
}

function getStationRouteBadgeStyle(type: string) {
    return routeBadgeStyles[getStationRouteHighlightColor(type)]
}

function createEmptyRouteObjectOptions(): RouteObjectOptionMap {
    return {
        nodeList: [],
        linkList: [],
        switchList: [],
        cellList: [],
        interruptCellList: [],
        signalList: [],
    }
}

function createEmptyRouteListFilterQueries(): RouteListFilterQueryMap {
    return {
        nodeList: '',
        linkList: '',
        switchList: '',
        cellList: '',
        interruptCellList: '',
        signalList: '',
        allowanceTags: '',
        forbiddenTags: '',
    }
}

function createEmptyRouteFilters(): StationRouteFilters {
    return {
        types: [],
        startNodeIds: [],
        endNodeIds: [],
        nodeIds: [],
        linkIds: [],
        cellIds: [],
        switchIds: [],
        signalIds: [],
    }
}

function isRouteObjectListField(field: StationRouteListField): field is StationRouteObjectListField {
    return field !== 'allowanceTags' && field !== 'forbiddenTags'
}

function normalizeRouteListOption(item: any): RouteListSelectOption | null {
    const id = readString(item, 'id', 'ID').trim()
    if (!id) return null

    const name = readString(item, 'name', 'Name').trim() || id
    return { id, name }
}

function getRouteEndTypeLabel(type: string) {
    const normalizedType = type.trim()
    if (!normalizedType) return ''

    const option = routeEndTypeOptions.find((item) => item.value === normalizedType)
    return option ? t(option.labelKey) : normalizedType
}

function getRouteEndTypeBadgeStyle(type: string) {
    return routeEndTypeBadgeStyles[type.trim().toLowerCase()] || routeEndTypeBadgeStyles.others
}

function getRouteEndDisplayTag(routeEnd: StationRouteEnd | null): string {
    if (!routeEnd) return ''

    return [routeEnd.segmentTag, routeEnd.sidingTag]
        .map((tag) => String(tag || '').trim())
        .filter(Boolean)
        .join(' / ')
}

function getRouteEndpointDisplay(nodeID: string): string {
    const normalizedNodeID = String(nodeID || '').trim()
    const tag = getRouteEndDisplayTag(getRouteEndForNode(normalizedNodeID))
    return tag || normalizedNodeID || '-'
}

function sortRouteListOptions(options: RouteListSelectOption[]): RouteListSelectOption[] {
    return [...options].sort((left, right) => (
        left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' }) ||
        left.id.localeCompare(right.id, undefined, { numeric: true, sensitivity: 'base' })
    ))
}

function buildRouteListOptions(...sources: any[]): RouteListSelectOption[] {
    const optionsById = new Map<string, RouteListSelectOption>()

    for (const source of sources) {
        if (!Array.isArray(source)) continue

        for (const item of source) {
            const option = normalizeRouteListOption(item)
            if (!option || optionsById.has(option.id)) continue
            optionsById.set(option.id, option)
        }
    }

    return sortRouteListOptions(Array.from(optionsById.values()))
}

function buildRouteObjectOptions(layoutData: any): RouteObjectOptionMap {
    return {
        nodeList: buildRouteListOptions(layoutData?.nodes),
        linkList: buildRouteListOptions(layoutData?.tracks, layoutData?.links),
        switchList: buildRouteListOptions(layoutData?.switches),
        cellList: buildRouteListOptions(layoutData?.cells),
        interruptCellList: buildRouteListOptions(layoutData?.cells),
        signalList: buildRouteListOptions(layoutData?.signals),
    }
}

function normalizeRouteEndAutoSource(item: any): RouteEndAutoSource | null {
    const id = readString(item, 'id', 'ID').trim()
    const bindingNodeID = readString(item, 'bindingNodeID', 'BindingNodeID', 'nodeID', 'NodeID').trim()
    const type = readString(item, 'type', 'Type', 'signalType', 'SignalType').trim()
    const name = readString(item, 'name', 'Name').trim()
    if (!id && !bindingNodeID && !type) return null

    return { id, name, type, bindingNodeID }
}

function getLayoutRouteEndAutoSources(layoutData: any, key: 'signals' | 'bufferStops'): RouteEndAutoSource[] {
    const source = Array.isArray(layoutData?.[key]) ? layoutData[key] : []
    return source
        .map((item: any) => normalizeRouteEndAutoSource(item))
        .filter((item: RouteEndAutoSource | null): item is RouteEndAutoSource => item !== null)
}

function normalizeBooleanDisplayValue(value: unknown, fallback: boolean) {
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') return value !== 0
    if (typeof value === 'string') {
        const normalizedValue = value.trim().toLowerCase()
        if (['true', '1', 'yes', 'y'].includes(normalizedValue)) return true
        if (['false', '0', 'no', 'n'].includes(normalizedValue)) return false
    }

    return fallback
}

function getLayoutGridSettings(layoutData: any): Record<string, unknown> {
    const gridSettings = layoutData?.metadata?.gridSettings
    return gridSettings && typeof gridSettings === 'object' && !Array.isArray(gridSettings)
        ? gridSettings
        : {}
}

function getLayoutGridSpacing(layoutData: any) {
    const gridSettings = getLayoutGridSettings(layoutData)
    const parsedSpacing = Number(gridSettings.spacing ?? gridSettings.Spacing ?? 20)
    return Number.isFinite(parsedSpacing) && parsedSpacing > 0 ? parsedSpacing : 20
}

function getLayoutGridVisible(layoutData: any) {
    const gridSettings = getLayoutGridSettings(layoutData)
    return normalizeBooleanDisplayValue(gridSettings.showGrid ?? gridSettings.ShowGrid, true)
}

function getLayoutCells(layoutData: any) {
    const cells = Array.isArray(layoutData?.cells) ? layoutData.cells : []
    return cells
        .map((cell: any) => {
            const id = readString(cell, 'id', 'ID').trim()
            const name = readString(cell, 'name', 'Name').trim() || id
            const linkIDList = readString(cell, 'linkIDList', 'LinkIDList').trim()
            return { id, name, linkIDList }
        })
        .filter((cell: { id: string; name: string; linkIDList: string }) => cell.id || cell.name || cell.linkIDList)
}

function normalizeStationSchemeOption(item: any): StationSchemeOption | null {
    const id = readString(item, 'id', 'ID').trim()
    if (!id) return null

    const name = readString(item, 'name', 'Name').trim() || id
    return { id, name }
}

function setStationSchemeOptions(options: StationSchemeOption[], includeCurrent = true) {
    const optionsById = new Map<string, StationSchemeOption>()
    for (const option of options) {
        if (!option.id || optionsById.has(option.id)) continue
        optionsById.set(option.id, option)
    }

    stationSchemeOptions.value = Array.from(optionsById.values())
    if (includeCurrent) ensureCurrentStationSchemeOption()
}

function ensureCurrentStationSchemeOption(name?: string) {
    const id = currentStationSchemeId.value.trim()
    if (!id) return
    if (stationSchemeOptions.value.some((option) => option.id === id)) return

    stationSchemeOptions.value = [
        ...stationSchemeOptions.value,
        {
            id,
            name: name || id,
            unavailable: true,
        },
    ]
}

function formatStationSchemeLabel(option: StationSchemeOption): string {
    if (option.unavailable) return `${option.id} · ${t('stationLayout.placeholders.missingStationScheme')}`
    return option.name || option.id
}

function parseRouteIdText(value: string): string[] {
    const text = String(value || '').trim()
    if (!text) return []

    try {
        const parsed = JSON.parse(text)
        if (Array.isArray(parsed)) {
            return parsed.map((id) => String(id).trim()).filter(Boolean)
        }
    } catch {
        // Plain text lists are allowed in the form.
    }

    return text
        .split(/(?:\s*->\s*)|(?:\s*[,\n;]\s*)|\s+/)
        .map((id) => id.trim())
        .filter(Boolean)
}

function serializeRouteIdList(ids: string[]): string {
    return JSON.stringify(ids.map((id) => String(id).trim()).filter(Boolean))
}

function normalizeRouteListValues(values: unknown): string[] {
    const result: string[] = []
    const seen = new Set<string>()
    const source = Array.isArray(values) ? values : []

    for (const value of source) {
        const id = String(value ?? '').trim()
        if (!id || seen.has(id)) continue

        seen.add(id)
        result.push(id)
    }

    return result
}

function getRouteListValue(field: StationRouteListField): string[] {
    return parseRouteIdText(routeForm.value[field])
}

function setRouteListValue(field: StationRouteListField, values: unknown) {
    routeForm.value[field] = serializeRouteIdList(normalizeRouteListValues(values))
}

function buildRouteTagOptions(field: StationRouteTagListField): RouteListSelectOption[] {
    const values = [
        ...stationRoutes.value.flatMap((route) => parseRouteIdText(route[field])),
        ...parseRouteIdText(routeForm.value[field]),
    ]

    return normalizeRouteListValues(values).map((id) => ({ id, name: id }))
}

function getRouteListBaseOptions(field: StationRouteListField): RouteListSelectOption[] {
    if (isRouteObjectListField(field)) return routeObjectOptions.value[field]
    return routeTagOptions.value[field]
}

function getRouteListFallbackOption(id: string): RouteListSelectOption {
    return { id, name: id }
}

function optionMatchesRouteListQuery(option: RouteListSelectOption, query: string): boolean {
    const normalizedQuery = query.trim().toLocaleLowerCase()
    if (!normalizedQuery) return true

    return option.name.toLocaleLowerCase().includes(normalizedQuery) ||
        option.id.toLocaleLowerCase().includes(normalizedQuery)
}

function getRouteListSelectOptions(field: StationRouteListField): RouteListSelectOption[] {
    const selectedIds = getRouteListValue(field)
    const selectedIdSet = new Set(selectedIds)
    const optionsById = new Map<string, RouteListSelectOption>()

    for (const option of getRouteListBaseOptions(field)) {
        if (!option.id || optionsById.has(option.id)) continue
        optionsById.set(option.id, option)
    }

    for (const id of selectedIds) {
        if (optionsById.has(id)) continue
        optionsById.set(id, getRouteListFallbackOption(id))
    }

    const query = routeListFilterQueries.value[field]
    return Array.from(optionsById.values()).filter((option) => (
        selectedIdSet.has(option.id) || optionMatchesRouteListQuery(option, query)
    ))
}

function setRouteListFilterQuery(field: StationRouteListField, query: string) {
    routeListFilterQueries.value[field] = query
}

function handleRouteListVisibleChange(field: StationRouteListField, visible: boolean) {
    if (visible) return

    routeListFilterQueries.value[field] = ''
}

function getRouteFilterReferencedIds(field: StationRouteObjectFilterField): string[] {
    if (field === 'startNodeIds') return stationRoutes.value.map((route) => route.startNodeID)
    if (field === 'endNodeIds') return stationRoutes.value.map((route) => route.endNodeID)
    if (field === 'nodeIds') {
        return stationRoutes.value.flatMap((route) => [
            route.startNodeID,
            route.endNodeID,
            ...parseRouteIdText(route.nodeList),
        ])
    }
    if (field === 'linkIds') return stationRoutes.value.flatMap((route) => parseRouteIdText(route.linkList))
    if (field === 'cellIds') return stationRoutes.value.flatMap((route) => parseRouteIdText(route.cellList))
    if (field === 'switchIds') return stationRoutes.value.flatMap((route) => parseRouteIdText(route.switchList))
    return stationRoutes.value.flatMap((route) => parseRouteIdText(route.signalList))
}

function getRouteFilterSelectOptions(control: RouteFilterControl): RouteListSelectOption[] {
    const optionsById = new Map<string, RouteListSelectOption>()

    for (const option of routeObjectOptions.value[control.optionField]) {
        if (!option.id || optionsById.has(option.id)) continue
        optionsById.set(option.id, option)
    }

    for (const id of normalizeRouteListValues([
        ...getRouteFilterReferencedIds(control.field),
        ...routeFilters.value[control.field],
    ])) {
        if (optionsById.has(id)) continue
        optionsById.set(id, getRouteListFallbackOption(id))
    }

    return sortRouteListOptions(Array.from(optionsById.values()))
}

function clearRouteFilters() {
    routeFilters.value = createEmptyRouteFilters()
    routeFilterQuery.value = ''
}

function clearRouteEndFilters() {
    selectedRouteEndTypeFilters.value = []
}

function routeMatchesScalarFilter(selectedIds: string[], value: string): boolean {
    if (selectedIds.length === 0) return true

    const normalizedValue = String(value || '').trim()
    return selectedIds.includes(normalizedValue)
}

function routeMatchesListFilter(selectedIds: string[], routeIds: string[]): boolean {
    if (selectedIds.length === 0) return true

    const routeIdSet = new Set(normalizeRouteListValues(routeIds))
    return selectedIds.some((id) => routeIdSet.has(id))
}

function routeMatchesFilters(route: StationRoute): boolean {
    const query = normalizedRouteFilterQuery.value
    if (query && !route.id.toLowerCase().includes(query) && !route.description.toLowerCase().includes(query)) return false
    const filters = routeFilters.value
    if (!routeMatchesScalarFilter(filters.types, route.type)) return false
    if (!routeMatchesScalarFilter(filters.startNodeIds, route.startNodeID)) return false
    if (!routeMatchesScalarFilter(filters.endNodeIds, route.endNodeID)) return false

    if (!routeMatchesListFilter(filters.nodeIds, [
        route.startNodeID,
        route.endNodeID,
        ...parseRouteIdText(route.nodeList),
    ])) {
        return false
    }
    if (!routeMatchesListFilter(filters.linkIds, parseRouteIdText(route.linkList))) return false
    if (!routeMatchesListFilter(filters.cellIds, parseRouteIdText(route.cellList))) return false
    if (!routeMatchesListFilter(filters.switchIds, parseRouteIdText(route.switchList))) return false
    return routeMatchesListFilter(filters.signalIds, parseRouteIdText(route.signalList))
}

function routeEndMatchesFilters(routeEnd: StationRouteEnd): boolean {
    return routeMatchesScalarFilter(selectedRouteEndTypeFilters.value, routeEnd.type)
}

function normalizeRouteIdList(route: any, keys: string[]): string[] {
    for (const key of keys) {
        const value = route?.[key]
        if (Array.isArray(value)) {
            return value.map((id) => String(id).trim()).filter(Boolean)
        }
    }

    return []
}

function normalizeEquipmentTypeKey(value: string): string {
    return String(value || '').trim().replace(/[\s_-]+/g, '').toLowerCase()
}

function getAutoRouteEndTypeForSignal(signalType: string): string {
    const key = normalizeEquipmentTypeKey(signalType)
    if (!key) return ''
    if (key === 'home' || key === '进站信号机' || key.startsWith('homesignal')) {
        return 'StationEntranceAndExit'
    }
    if (key === 'departure' || key === '出站信号机' || key.startsWith('departuresignal')) {
        return 'DepartureSignal'
    }
    if (key === 'shunting' || key === '调车信号机' || key.startsWith('shuntingsignal')) {
        return 'ShuntingSignal'
    }

    return ''
}

function getAutoRouteEndSidingTagForDepartureSignal(signalName: string): string {
    const name = String(signalName || '').trim()
    if (name.length < 2) return ''

    const directionKey = name.charAt(0).toUpperCase()
    const trackName = name.slice(1).trim()
    if (!trackName) return ''
    if (directionKey === 'X') return `${trackName}道下行`
    if (directionKey === 'S') return `${trackName}道上行`
    return ''
}

function getAutoRouteEndSegmentTagForStationEntrance(signalName: string): string {
    const name = String(signalName || '').trim()
    return name ? `${name}方向` : ''
}

function buildRouteEndAutoPlan(): RouteEndAutoPlan {
    const existingNodeIDs = new Set(routeEnds.value.map((routeEnd) => routeEnd.bindingNodeID.trim()).filter(Boolean))
    const candidateNodeIDs = new Set<string>()
    const plan: RouteEndAutoPlan = {
        candidates: [],
        scanned: 0,
        skippedExisting: 0,
        skippedDuplicate: 0,
        skippedUnbound: 0,
    }

    const addCandidate = (source: RouteEndAutoSource, type: string, sourceKind: RouteEndAutoCandidate['sourceKind']) => {
        plan.scanned++
        const bindingNodeID = source.bindingNodeID.trim()
        if (!bindingNodeID) {
            plan.skippedUnbound++
            return
        }
        if (existingNodeIDs.has(bindingNodeID)) {
            plan.skippedExisting++
            return
        }
        if (candidateNodeIDs.has(bindingNodeID)) {
            plan.skippedDuplicate++
            return
        }

        candidateNodeIDs.add(bindingNodeID)
        plan.candidates.push({
            bindingNodeID,
            type,
            segmentTag: type === 'StationEntranceAndExit'
                ? getAutoRouteEndSegmentTagForStationEntrance(source.name)
                : '',
            sidingTag: type === 'DepartureSignal'
                ? getAutoRouteEndSidingTagForDepartureSignal(source.name)
                : '',
            sourceId: source.id,
            sourceName: source.name || source.id,
            sourceKind,
        })
    }

    for (const signal of layoutSignals.value) {
        const routeEndType = getAutoRouteEndTypeForSignal(signal.type)
        if (!routeEndType) continue

        addCandidate(signal, routeEndType, 'signal')
    }

    for (const bufferStop of layoutBufferStops.value) {
        addCandidate(bufferStop, 'bufferStop', 'bufferStop')
    }

    return plan
}

function buildRouteEndPayloadFromAutoCandidate(candidate: RouteEndAutoCandidate) {
    return {
        instanceID: selectedInstanceId.value.trim(),
        stationSchemeID: currentStationSchemeId.value.trim(),
        originalID: '',
        id: '',
        bindingNodeID: candidate.bindingNodeID,
        type: candidate.type,
        segmentTag: candidate.segmentTag,
        sidingTag: candidate.sidingTag,
    }
}

function normalizeStationRouteSearchCandidate(
    route: any,
    index: number,
    fallbackStartNodeID: string,
    fallbackEndNodeID: string
): StationRouteSearchCandidate {
    const nodeIds = normalizeRouteIdList(route, ['nodeIds', 'nodeIDs', 'NodeIds', 'NodeIDs'])
    const linkIds = normalizeRouteIdList(route, ['linkIds', 'linkIDs', 'LinkIds', 'LinkIDs'])
    const switchIds = normalizeRouteIdList(route, ['switchIds', 'switchIDs', 'SwitchIds', 'SwitchIDs'])
    const cellIds = normalizeRouteIdList(route, ['cellIds', 'cellIDs', 'CellIds', 'CellIDs'])
    const signalIds = normalizeRouteIdList(route, ['signalIds', 'signalIDs', 'SignalIds', 'SignalIDs'])
    const startNodeID = nodeIds[0] || fallbackStartNodeID
    const endNodeID = nodeIds[nodeIds.length - 1] || fallbackEndNodeID

    return {
        index,
        type: readString(route, 'type', 'Type').trim(),
        direction: readString(route, 'direction', 'Direction').trim(),
        nodeIds,
        linkIds,
        switchIds,
        cellIds,
        signalIds,
        nodeList: serializeRouteIdList(nodeIds),
        linkList: serializeRouteIdList(linkIds),
        switchList: serializeRouteIdList(switchIds),
        cellList: serializeRouteIdList(cellIds),
        signalList: serializeRouteIdList(signalIds),
        startNodeID,
        endNodeID,
    }
}

function getRouteDirectionLabel(direction: string): string {
    if (direction === 'LeftToRight') return t('routeDesign.stationRoute.directions.leftToRight')
    if (direction === 'RightToLeft') return t('routeDesign.stationRoute.directions.rightToLeft')
    return direction || '-'
}

function getRouteIdsTooltip(ids: string[]): string {
    if (ids.length === 0) return ''

    return ids.join(', ')
}

function createEmptyStationRouteForm(): StationRoute {
    return {
        instanceID: selectedInstanceId.value,
        stationSchemeID: currentStationSchemeId.value.trim(),
        id: '',
        type: '',
        trainTypes: allowedRouteTrainTypes(''),
        description: '',
        nodeList: '',
        linkList: '',
        switchList: '',
        cellList: '',
        interruptCellList: '',
        signalList: '',
        allowanceTags: '',
        forbiddenTags: '',
        startNodeID: '',
        endNodeID: '',
    }
}

function normalizeStationRoute(item: any): StationRoute | null {
    const id = readString(item, 'id', 'ID').trim()
    if (!id) return null

    return {
        instanceID: readString(item, 'instanceID', 'InstanceID').trim(),
        stationSchemeID: readString(item, 'stationSchemeID', 'StationSchemeID').trim(),
        id,
        type: readString(item, 'type', 'Type').trim(),
        trainTypes: readRouteTrainTypes(item.trainTypes ?? item.TrainTypes, readString(item, 'type', 'Type')),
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
    }
}

function changeStationRouteType(value: string | null | undefined) {
    if (rematchingRoute.value) closeRouteSearchDialog()
    const type = value ?? ''
    routeForm.value.trainTypes = changeRouteTrainTypes(routeForm.value.trainTypes, routeForm.value.type, type)
    routeForm.value.type = type
}

function cloneStationRoute(route: StationRoute): StationRoute {
    return { ...route, trainTypes: [...route.trainTypes] }
}

function syncStationRouteFormScope() {
    routeForm.value.instanceID = selectedInstanceId.value
    routeForm.value.stationSchemeID = currentStationSchemeId.value.trim()
}

function clearRouteSearchCandidates() {
    clearRouteSearchNodeFilters()
    routeSearchCandidates.value = []
    selectedRouteCandidateIndex.value = -1
    closeRouteSearchDialog()
}

function swapAutoRouteEndpoints() {
    if (!canSwapAutoRouteEndpoints.value) return

    const startNodeIds = autoRouteStartNodeIds.value
    autoRouteStartNodeIds.value = autoRouteEndNodeIds.value
    autoRouteEndNodeIds.value = startNodeIds
    autoRouteGenerationStatus.value = ''
}

function clearAutoRouteGenerateForm() {
    autoRouteStartNodeIds.value = []
    autoRouteEndNodeIds.value = []
    autoRoutePickStage.value = 'none'
    autoRouteGenerationStatus.value = ''
}

function clearStationRoutes() {
    resetPendingRouteSave()
    validationReport.value = null
    validationDialogVisible.value = false
    validatingRoutes.value = false
    routeLoadVersion++
    stationRoutes.value = []
    selectedRouteId.value = ''
    selectedRouteSelectionIds.value = []
    routeOriginalId.value = ''
    routeEditMode.value = 'none'
    routeNodePickStage.value = 'none'
    routeSearchLoading.value = false
    autoRoutePickStage.value = 'none'
    autoRouteGenerationLoading.value = false
    clearAutoRouteGenerateForm()
    routeForm.value = createEmptyStationRouteForm()
    clearRouteFilters()
    clearRouteSearchCandidates()
}

function resetRouteFormScroll(panel: 'station-route' | 'route-end') {
    void nextTick(() => {
        const content = panel === 'station-route' ? stationRouteContentRef.value : routeEndContentRef.value
        const form = content?.querySelector<HTMLElement>(`.${panel}-form`)
        if (form) form.scrollTop = 0
    })
}

function handleStationRouteRowClick(row: StationRoute) {
    if (autoRouteGenerationLoading.value) return
    closeAutoRouteGenerateCard()
    selectStationRoute(row)
}

function selectStationRoute(row: StationRoute) {
    selectedRouteId.value = row.id
    routeOriginalId.value = row.id
    routeEditMode.value = 'edit'
    routeNodePickStage.value = 'none'
    clearRouteSearchCandidates()
    routeForm.value = cloneStationRoute(row)
    syncStationRouteFormScope()
    routeFormBaseline = JSON.stringify(routeForm.value)
    resetRouteFormScroll('station-route')
}

function handleStationRouteSelectionChange(rows: StationRoute[]) {
    selectedRouteSelectionIds.value = normalizeRouteListValues(rows.map((row) => row.id))
}

function selectStationRouteById(id: string) {
    const row = stationRoutes.value.find((item) => item.id === id)
    if (row) {
        selectStationRoute(row)
        return
    }

    const firstRoute = stationRoutes.value[0]
    if (firstRoute) {
        selectStationRoute(firstRoute)
        return
    }

    selectedRouteId.value = ''
    routeOriginalId.value = ''
    routeEditMode.value = 'none'
    routeNodePickStage.value = 'none'
    routeForm.value = createEmptyStationRouteForm()
}

function createEmptyRouteEndForm(bindingNodeID = ''): StationRouteEnd {
    return {
        instanceID: selectedInstanceId.value,
        stationSchemeID: currentStationSchemeId.value.trim(),
        id: '',
        bindingNodeID,
        type: '',
        segmentTag: '',
        sidingTag: '',
    }
}

function normalizeStationRouteEnd(item: any): StationRouteEnd | null {
    const id = readString(item, 'id', 'ID').trim()
    if (!id) return null

    return {
        instanceID: readString(item, 'instanceID', 'InstanceID').trim(),
        stationSchemeID: readString(item, 'stationSchemeID', 'StationSchemeID').trim(),
        id,
        bindingNodeID: readString(item, 'bindingNodeID', 'BindingNodeID').trim(),
        type: readString(item, 'type', 'Type').trim(),
        segmentTag: readString(item, 'segmentTag', 'SegmentTag').trim(),
        sidingTag: readString(item, 'sidingTag', 'SidingTag').trim(),
    }
}

function cloneRouteEnd(routeEnd: StationRouteEnd): StationRouteEnd {
    return { ...routeEnd }
}

function syncRouteEndFormScope() {
    routeEndForm.value.instanceID = selectedInstanceId.value
    routeEndForm.value.stationSchemeID = currentStationSchemeId.value.trim()
}

function clearRouteEnds() {
    routeEndLoadVersion++
    routeEnds.value = []
    selectedRouteEndId.value = ''
    selectedRouteEndSelectionIds.value = []
    clearRouteEndFilters()
    routeEndOriginalId.value = ''
    routeEndEditMode.value = 'none'
    routeEndPickingNode.value = false
    routeEndForm.value = createEmptyRouteEndForm()
}

function selectRouteEnd(row: StationRouteEnd) {
    selectedRouteEndId.value = row.id
    routeEndOriginalId.value = row.id
    routeEndEditMode.value = 'edit'
    routeEndPickingNode.value = false
    routeEndForm.value = cloneRouteEnd(row)
    syncRouteEndFormScope()
    routeEndFormBaseline = JSON.stringify(routeEndForm.value)
    resetRouteFormScroll('route-end')
}

function scrollRouteEndIntoView(id: string) {
    const normalizedId = String(id || '').trim()
    if (!normalizedId) return

    void nextTick(() => {
        const row = routeEnds.value.find((item) => item.id === normalizedId)
        const table = routeEndTableRef.value
        if (!row || !table) return

        table.setCurrentRow?.(row)

        const tableElement = table.$el as HTMLElement | undefined
        const scrollWrapper = tableElement?.querySelector('.el-table__body-wrapper .el-scrollbar__wrap') as HTMLElement | null
        const currentRow = tableElement?.querySelector('.el-table__body-wrapper .el-table__row.current-row') as HTMLElement | null
        if (scrollWrapper && currentRow) {
            const padding = 8
            const rowTop = currentRow.offsetTop
            const rowBottom = rowTop + currentRow.offsetHeight
            const visibleTop = scrollWrapper.scrollTop
            const visibleBottom = visibleTop + scrollWrapper.clientHeight

            if (rowTop < visibleTop) {
                scrollWrapper.scrollTop = Math.max(0, rowTop - padding)
            } else if (rowBottom > visibleBottom) {
                scrollWrapper.scrollTop = Math.max(0, rowBottom - scrollWrapper.clientHeight + padding)
            }
            return
        }

        const rowIndex = filteredRouteEnds.value.findIndex((item) => item.id === normalizedId)
        if (rowIndex >= 0) table.setScrollTop?.(Math.max(0, rowIndex * 36 - 36))
    })
}

function selectRouteEndById(id: string) {
    const row = routeEnds.value.find((item) => item.id === id)
    if (row) {
        selectRouteEnd(row)
        return
    }

    const firstRouteEnd = routeEnds.value[0]
    if (firstRouteEnd) {
        selectRouteEnd(firstRouteEnd)
        return
    }

    selectedRouteEndId.value = ''
    routeEndOriginalId.value = ''
    routeEndEditMode.value = 'none'
    routeEndPickingNode.value = false
    routeEndForm.value = createEmptyRouteEndForm()
}

function selectRouteEndByBindingNodeID(nodeID: string): boolean {
    const row = getRouteEndForNode(nodeID)
    if (!row) return false

    if (routeEndFiltersActive.value && !routeEndMatchesFilters(row)) {
        const rowType = row.type.trim()
        selectedRouteEndTypeFilters.value = rowType
            ? normalizeRouteListValues([...selectedRouteEndTypeFilters.value, rowType])
            : []
    }
    selectRouteEnd(row)
    scrollRouteEndIntoView(row.id)
    return true
}

function handleRouteEndSelectionChange(rows: StationRouteEnd[]) {
    selectedRouteEndSelectionIds.value = normalizeRouteListValues(rows.map((row) => row.id))
}

function getHttpErrorMessage(error: any, fallback: string): string {
    const data = error?.response?.data
    if (typeof data === 'string' && data.trim()) return data
    return error?.message || fallback
}

async function loadStationSchemes(options: { includeCurrent?: boolean; preserveDraft?: boolean } = {}) {
    const includeCurrent = options.includeCurrent !== false
    const preserveDraft = options.preserveDraft === true
    const instanceID = selectedInstanceId.value
    const requestedSchemeId = currentStationSchemeId.value
    if (!instanceID) {
        stationSchemeLoadVersion++
        stationSchemeOptions.value = []
        loadingStationSchemes.value = false
        return []
    }

    const loadVersion = ++stationSchemeLoadVersion
    loadingStationSchemes.value = true
    try {
        const response = await axios.get('/StationLayout/GetStationSchemes', {
            params: { instanceID },
        })
        if (loadVersion !== stationSchemeLoadVersion || instanceID !== selectedInstanceId.value) return []

        const options = (Array.isArray(response.data) ? response.data : [])
            .map((item: any) => normalizeStationSchemeOption(item))
            .filter((item: StationSchemeOption | null): item is StationSchemeOption => item !== null)
        // This selection is shared with hidden editors. A missing existing scheme
        // must not switch their scope and discard drafts in another tab.
        if (!requestedSchemeId && currentStationSchemeId.value === requestedSchemeId && options[0]) currentStationSchemeId.value = options[0].id
        setStationSchemeOptions(options, includeCurrent)
        return options
    } catch (error) {
        if (loadVersion !== stationSchemeLoadVersion || instanceID !== selectedInstanceId.value) return []

        console.error('Failed to load route design station schemes:', error)
        if (!preserveDraft) stationSchemeOptions.value = []
        ElMessage.error(t('stationLayout.messages.loadSchemesFailed'))
        return []
    } finally {
        if (loadVersion === stationSchemeLoadVersion && instanceID === selectedInstanceId.value) {
            loadingStationSchemes.value = false
        }
    }
}

async function loadStationRoutes(options: { preserveDraft?: boolean } = {}) {
    if (validatingRoutes.value) return stationRoutes.value
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    if (!instanceID || !stationSchemeID) {
        clearStationRoutes()
        return []
    }

    const loadVersion = ++routeLoadVersion
    loadingRoutes.value = true
    const previousSelectedId = selectedRouteId.value || routeForm.value.id.trim()
    try {
        const recheck = validationReport.value !== null
        const response = recheck ? await requestRouteValidation(instanceID, stationSchemeID) : await axios.get('/StationLayout/GetStationRoutes', {
            params: { instanceID, stationSchemeID },
        })
        if (
            loadVersion !== routeLoadVersion ||
            instanceID !== selectedInstanceId.value ||
            stationSchemeID !== currentStationSchemeId.value.trim()
        ) {
            return []
        }

        if (recheck) applyValidationReport(response.data, previousSelectedId, !!options.preserveDraft)
        else applyStationRouteRows(response.data, previousSelectedId, !!options.preserveDraft)
        return stationRoutes.value
    } catch (error) {
        if (
            loadVersion !== routeLoadVersion ||
            instanceID !== selectedInstanceId.value ||
            stationSchemeID !== currentStationSchemeId.value.trim()
        ) {
            return []
        }

        console.error('Failed to load station routes:', error)
        if (!options.preserveDraft) {
            stationRoutes.value = []
            selectStationRouteById('')
        }
        ElMessage.error(t('routeDesign.stationRoute.messages.loadFailed'))
        return []
    } finally {
        if (
            loadVersion === routeLoadVersion &&
            instanceID === selectedInstanceId.value &&
            stationSchemeID === currentStationSchemeId.value.trim()
        ) {
            loadingRoutes.value = false
        }
    }
}

async function loadRouteEnds(options: { preserveDraft?: boolean } = {}) {
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    if (!instanceID || !stationSchemeID) {
        clearRouteEnds()
        return []
    }

    const loadVersion = ++routeEndLoadVersion
    loadingRouteEnds.value = true
    const previousSelectedId = selectedRouteEndId.value || routeEndForm.value.id.trim()
    try {
        const response = await axios.get('/StationLayout/GetStationRouteEnds', {
            params: { instanceID, stationSchemeID },
        })
        if (
            loadVersion !== routeEndLoadVersion ||
            instanceID !== selectedInstanceId.value ||
            stationSchemeID !== currentStationSchemeId.value.trim()
        ) {
            return []
        }

        routeEnds.value = (Array.isArray(response.data) ? response.data : [])
            .map((item: any) => normalizeStationRouteEnd(item))
            .filter((item: StationRouteEnd | null): item is StationRouteEnd => item !== null)
        const routeEndIdSet = new Set(routeEnds.value.map((routeEnd) => routeEnd.id))
        selectedRouteEndSelectionIds.value = selectedRouteEndSelectionIds.value.filter((id) => routeEndIdSet.has(id))
        if (!options.preserveDraft || !hasRouteEndDraft()) {
            selectRouteEndById(options.preserveDraft ? selectedRouteEndId.value : previousSelectedId)
        }
        return routeEnds.value
    } catch (error) {
        if (
            loadVersion !== routeEndLoadVersion ||
            instanceID !== selectedInstanceId.value ||
            stationSchemeID !== currentStationSchemeId.value.trim()
        ) {
            return []
        }

        console.error('Failed to load station route ends:', error)
        if (!options.preserveDraft) {
            routeEnds.value = []
            selectRouteEndById('')
        }
        ElMessage.error(t('routeDesign.routeEnd.messages.loadFailed'))
        return []
    } finally {
        if (
            loadVersion === routeEndLoadVersion &&
            instanceID === selectedInstanceId.value &&
            stationSchemeID === currentStationSchemeId.value.trim()
        ) {
            loadingRouteEnds.value = false
        }
    }
}

function toggleAutoRouteGenerateCard() {
    if (!canEditRoutes.value) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectScheme'))
        return
    }

    showAutoRouteGenerateCard.value = !showAutoRouteGenerateCard.value
    if (showAutoRouteGenerateCard.value) {
        routeNodePickStage.value = 'none'
        routeEndPickingNode.value = false
        closeRouteSearchDialog()
    } else {
        autoRoutePickStage.value = 'none'
    }
}

function closeAutoRouteGenerateCard() {
    showAutoRouteGenerateCard.value = false
    autoRoutePickStage.value = 'none'
}

function startAutoRouteNodePick(stage: Exclude<AutoRouteNodePickStage, 'none'>) {
    if (!canEditRoutes.value) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectScheme'))
        return
    }

    showAutoRouteGenerateCard.value = true
    routeNodePickStage.value = 'none'
    routeEndPickingNode.value = false
    closeRouteSearchDialog()
    autoRoutePickStage.value = stage
    ElMessage.info(t(stage === 'start'
        ? 'routeDesign.autoRoute.messages.pickStart'
        : 'routeDesign.autoRoute.messages.pickEnd'))
}

function addAutoRouteNode(stage: Exclude<AutoRouteNodePickStage, 'none'>, nodeId: string) {
    const target = stage === 'start' ? autoRouteStartNodeIds.value : autoRouteEndNodeIds.value
    if (target.includes(nodeId)) {
        ElMessage.warning(t('routeDesign.autoRoute.messages.duplicateNode', { nodeId }))
        return
    }

    target.push(nodeId)
    autoRouteGenerationStatus.value = ''
    ElMessage.success(t(stage === 'start'
        ? 'routeDesign.autoRoute.messages.startPicked'
        : 'routeDesign.autoRoute.messages.endPicked', { nodeId }))
}

function startCreateStationRoute() {
    if (autoRouteGenerationLoading.value) return
    if (!canEditRoutes.value) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectScheme'))
        return
    }

    closeAutoRouteGenerateCard()
    selectedRouteId.value = ''
    routeOriginalId.value = ''
    routeEditMode.value = 'create'
    routeNodePickStage.value = 'start'
    routeEndPickingNode.value = false
    autoRoutePickStage.value = 'none'
    routeForm.value = createEmptyStationRouteForm()
    clearRouteSearchCandidates()
    resetRouteFormScroll('station-route')
    ElMessage.info(t('routeDesign.stationRoute.messages.pickStart'))
}

function startStationRouteNodePick(stage: Exclude<StationRouteNodePickStage, 'none'>) {
    if (!canEditRoutes.value) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectScheme'))
        return
    }

    if (routeEditMode.value === 'none') {
        routeEditMode.value = 'create'
        routeForm.value = createEmptyStationRouteForm()
        resetRouteFormScroll('station-route')
    } else {
        syncStationRouteFormScope()
    }

    closeRouteSearchDialog()
    routeEndPickingNode.value = false
    autoRoutePickStage.value = 'none'
    routeNodePickStage.value = stage
    ElMessage.info(t(stage === 'start'
        ? 'routeDesign.stationRoute.messages.pickStart'
        : 'routeDesign.stationRoute.messages.pickEnd'))
}

function setRouteSearchCandidates(candidates: StationRouteSearchCandidate[]) {
    clearRouteSearchNodeFilters()
    routeSearchCandidates.value = candidates
    const firstCandidate = candidates[0]
    selectedRouteCandidateIndex.value = firstCandidate ? firstCandidate.index : -1
    routeSearchDialogVisible.value = true
    routeSearchPickingNodes.value = candidates.length > 0
}

function readSearchRouteRows(responseData: any): any[] {
    return Array.isArray(responseData?.routes)
        ? responseData.routes
        : Array.isArray(responseData?.Routes)
            ? responseData.Routes
            : []
}

async function fetchStationRouteCandidates(startNodeID: string, endNodeID: string): Promise<StationRouteSearchCandidate[]> {
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    if (!instanceID || !stationSchemeID) {
        throw new Error(t('routeDesign.stationRoute.messages.selectScheme'))
    }

    const response = await axios.post('/StationLayout/SearchRoutes', {
        instanceID,
        stationSchemeID,
        startNodeId: startNodeID,
        endNodeId: endNodeID,
    }, {
        params: { instanceID, stationSchemeID },
    })

    return readSearchRouteRows(response.data).map((route: any, index: number) => (
        normalizeStationRouteSearchCandidate(route, index, startNodeID, endNodeID)
    ))
}

function getRematchCandidates(candidates: StationRouteSearchCandidate[], route: StationRoute) {
    const paths = candidates.filter(candidate => candidate.nodeIds.length > 0 &&
        candidate.startNodeID === route.startNodeID && candidate.endNodeID === route.endNodeID)
    if (!isDwellingRoute(route.type)) return paths

    const namedTracks = new Set(layoutTracks.value.filter(track => track.name).map(track => track.id))
    // Migrated dwelling routes may still use their original unnamed track.
    const saved = selectedStationRoute.value
    const savedLinks = saved && isDwellingRoute(saved.type) ? serializeRouteIdList(parseRouteIdText(saved.linkList)) : ''
    return paths.filter(candidate => candidate.linkIds.length === 1 &&
        (namedTracks.has(candidate.linkIds[0]!) || candidate.linkList === savedLinks))
}

async function searchStationRoutesForForm(mode: 'pick' | 'rematch' = 'pick') {
    const rematch = mode === 'rematch'
    if (rematch && !canRematchRoute.value) return
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()
    const startNodeID = routeForm.value.startNodeID.trim()
    const endNodeID = routeForm.value.endNodeID.trim()
    if (!instanceID || !stationSchemeID) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectScheme'))
        return
    }

    if (!startNodeID || !endNodeID) {
        ElMessage.warning(t('routeDesign.autoRoute.messages.startEndRequired'))
        return
    }

    clearRouteSearchCandidates()
    const version = routeSearchVersion
    routeSearchLoading.value = true
    rematchingRoute.value = rematch
    try {
        if (rematch && !await loadLayout({ preserveDraft: true, preserveViewport: true })) return
        if (version !== routeSearchVersion || disposed) return
        let candidates = await fetchStationRouteCandidates(startNodeID, endNodeID)
        if (version !== routeSearchVersion || disposed) return
        if (rematch) {
            const originalLinks = serializeRouteIdList(parseRouteIdText(routeForm.value.linkList))
            candidates = getRematchCandidates(candidates, routeForm.value)
            const match = candidates.find(candidate => candidate.linkList === originalLinks) ??
                (candidates.length === 1 ? candidates[0] : undefined)
            if (match) {
                await applyRematchedRoute(match)
                return
            }
            if (!candidates.length) {
                ElMessage.warning(t('routeDesign.stationRoute.messages.searchEmpty'))
                return
            }
        }
        setRouteSearchCandidates(candidates)
        if (rematch) {
            ElMessage.info(t('routeDesign.stationRoute.messages.chooseRematch', { count: candidates.length }))
        } else if (candidates.length > 0) {
            ElMessage.success(t('routeDesign.stationRoute.messages.searchSuccess', { count: candidates.length }))
        } else {
            ElMessage.warning(t('routeDesign.stationRoute.messages.searchEmpty'))
        }
    } catch (error) {
        if (version !== routeSearchVersion || disposed) return
        console.error('Failed to search station routes:', error)
        clearRouteSearchCandidates()
        ElMessage.error(getHttpErrorMessage(error, t('routeDesign.stationRoute.messages.searchFailed')))
    } finally {
        if (version === routeSearchVersion) {
            routeSearchLoading.value = false
            if (!routeSearchDialogVisible.value) rematchingRoute.value = false
        }
    }
}

function selectRouteSearchCandidate(row: StationRouteSearchCandidate) {
    if (!filteredRouteSearchCandidates.value.some(candidate => candidate.index === row.index)) return
    selectedRouteCandidateIndex.value = row.index
}

function toggleRouteSearchNodePicking() {
    if (!routeSearchDialogVisible.value || routeSearchCandidates.value.length === 0) return
    routeSearchPickingNodes.value = !routeSearchPickingNodes.value
}

function removeRouteSearchFilterNode(nodeId: string) {
    routeSearchFilterNodeIds.value = routeSearchFilterNodeIds.value.filter(id => id !== nodeId)
}

function clearRouteSearchNodeFilters() {
    routeSearchFilterNodeIds.value = []
}

function closeRouteSearchDialog() {
    routeSearchVersion++
    routeSearchLoading.value = false
    if (rematchingRoute.value) {
        rematchingRoute.value = false
        clearRouteSearchNodeFilters()
        routeSearchCandidates.value = []
        selectedRouteCandidateIndex.value = -1
    }
    stopRouteSearchPopoverDrag()
    routeSearchPickingNodes.value = false
    routeSearchDialogVisible.value = false
}

function applySelectedRouteCandidate() {
    if (routeSearchLoading.value) return
    const candidate = selectedRouteCandidate.value
    if (!candidate) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectCandidate'))
        return
    }

    if (rematchingRoute.value) return applyRematchedRoute(candidate)

    const existingRouteId = routeOriginalId.value.trim() || selectedRouteId.value.trim() || routeForm.value.id.trim()
    const isEditingExistingRoute = routeEditMode.value === 'edit' && Boolean(existingRouteId)
    if (isEditingExistingRoute) {
        routeEditMode.value = 'edit'
        routeOriginalId.value = existingRouteId
        if (!selectedRouteId.value) selectedRouteId.value = existingRouteId
    } else {
        routeEditMode.value = 'create'
        selectedRouteId.value = ''
        routeOriginalId.value = ''
    }

    routeNodePickStage.value = 'none'
    routeForm.value = {
        ...createEmptyStationRouteForm(),
        id: routeForm.value.id || existingRouteId,
        type: routeForm.value.type,
        trainTypes: [...routeForm.value.trainTypes],
        description: routeForm.value.description,
        startNodeID: candidate.startNodeID,
        endNodeID: candidate.endNodeID,
        nodeList: candidate.nodeList,
        linkList: candidate.linkList,
        switchList: candidate.switchList || routeForm.value.switchList,
        cellList: candidate.cellList || routeForm.value.cellList,
        signalList: candidate.signalList || routeForm.value.signalList,
        allowanceTags: routeForm.value.allowanceTags,
        forbiddenTags: routeForm.value.forbiddenTags,
    }
    syncStationRouteFormScope()
    closeRouteSearchDialog()
    ElMessage.success(t('routeDesign.stationRoute.messages.candidateApplied'))
}

async function applyRematchedRoute(candidate: StationRouteSearchCandidate) {
    const version = routeSearchVersion
    const route = routeForm.value
    const fields = routeCompositionFields(candidate)
    routeSearchLoading.value = true
    try {
        const description = await generateStationRouteDescriptionText({
            instanceID: route.instanceID,
            stationSchemeID: route.stationSchemeID,
            startNodeID: route.startNodeID,
            endNodeID: route.endNodeID,
            type: route.type || candidate.type,
            linkList: fields.linkList,
        })
        if (disposed || version !== routeSearchVersion || route !== routeForm.value) return
        routeForm.value = { ...route, ...fields, description }
        closeRouteSearchDialog()
        ElMessage.success(t('routeDesign.stationRoute.messages.compositionRematched'))
    } catch (error) {
        if (version === routeSearchVersion && !disposed) {
            ElMessage.error(getHttpErrorMessage(error, t('routeDesign.stationRoute.messages.descriptionGenerateFailed')))
        }
    } finally {
        if (version === routeSearchVersion) routeSearchLoading.value = false
    }
}

function buildStationRoutePayloadFromRoute(route: StationRoute, originalID = '') {
    return {
        instanceID: route.instanceID.trim(),
        stationSchemeID: route.stationSchemeID.trim(),
        originalID: originalID.trim(),
        id: route.id.trim(),
        type: route.type.trim(),
        trainTypes: JSON.stringify(route.trainTypes),
        description: route.description.trim(),
        nodeList: route.nodeList.trim(),
        linkList: route.linkList.trim(),
        switchList: route.switchList.trim(),
        cellList: route.cellList.trim(),
        interruptCellList: route.interruptCellList.trim(),
        signalList: route.signalList.trim(),
        allowanceTags: route.allowanceTags.trim(),
        forbiddenTags: route.forbiddenTags.trim(),
        startNodeID: route.startNodeID.trim(),
        endNodeID: route.endNodeID.trim(),
    }
}

function buildStationRoutePayload() {
    syncStationRouteFormScope()
    return buildStationRoutePayloadFromRoute(routeForm.value, routeOriginalId.value.trim())
}

async function generateStationRouteDescriptionText(payload: any): Promise<string> {
    const response = await axios.post('/StationLayout/GenerateStationRouteDescription', payload)
    const description = readString(response.data, 'description', 'Description').trim()
    if (!description) {
        throw new Error('Generated route description is empty.')
    }

    return description
}

async function generateStationRouteDescription() {
    if (!canEditRoutes.value) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectScheme'))
        return
    }

    const payload = buildStationRoutePayload()
    if (!payload.type) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.typeRequired'))
        return
    }

    if (!payload.startNodeID || !payload.endNodeID) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.startEndRequired'))
        return
    }

    generatingRouteDescription.value = true
    try {
        routeForm.value.description = await generateStationRouteDescriptionText(payload)
        ElMessage.success(t('routeDesign.stationRoute.messages.descriptionGenerated'))
    } catch (error) {
        console.error('Failed to generate station route description:', error)
        ElMessage.error(getHttpErrorMessage(
            error,
            t('routeDesign.stationRoute.messages.descriptionGenerateFailed')
        ))
    } finally {
        generatingRouteDescription.value = false
    }
}

function getRouteEndForNode(nodeID: string): StationRouteEnd | null {
    const normalizedNodeID = String(nodeID || '').trim()
    if (!normalizedNodeID) return null

    return routeEnds.value.find((routeEnd) => routeEnd.bindingNodeID.trim() === normalizedNodeID) || null
}

function getRouteEndTypeForNode(nodeID: string): string {
    const configured = getRouteEndForNode(nodeID)?.type || ''
    if (configured.trim()) return configured
    const signals = layoutSignals.value.filter(signal => signal.bindingNodeID.trim() === nodeID.trim())
    if (signals.some(signal => isHomeSignalType(signal.type))) return 'StationEntranceAndExit'
    if (signals.some(signal => getAutoRouteEndTypeForSignal(signal.type) === 'DepartureSignal')) return 'DepartureSignal'
    return ''
}

function getAutoGeneratedRouteType(startNodeID: string, endNodeID: string): string {
    return inferStationRouteType(getRouteEndTypeForNode(startNodeID), getRouteEndTypeForNode(endNodeID))
}

function getAutoRouteTypeDescription(routeType: string): string {
    const normalizedType = routeType.trim().toLowerCase()
    if (normalizedType === 'arrival') return t('routeDesign.autoRoute.typeDescriptions.arrival')
    if (normalizedType === 'departure') return t('routeDesign.autoRoute.typeDescriptions.departure')
    if (isThroughRouteType(normalizedType)) return t('routeDesign.autoRoute.typeDescriptions.through')
    if (normalizedType === 'locomotive') return t('routeDesign.autoRoute.typeDescriptions.locomotive')
    if (normalizedType === 'shunting') return t('routeDesign.autoRoute.typeDescriptions.shunting')
    return routeType
}

function getAutoRouteEndTag(nodeID: string): string {
    const routeEnd = getRouteEndForNode(nodeID)
    if (!routeEnd) return t('routeDesign.autoRoute.messages.missingRouteEndTag')

    const tag = `${routeEnd.segmentTag}${routeEnd.sidingTag}`.trim()
    return tag || t('routeDesign.autoRoute.messages.missingRouteEndTag')
}

function buildAutoRouteFallbackDescription(startNodeID: string, endNodeID: string, routeType: string): string {
    return t('routeDesign.autoRoute.generatedDescription', {
        start: getAutoRouteEndTag(startNodeID),
        end: getAutoRouteEndTag(endNodeID),
        type: getAutoRouteTypeDescription(routeType),
    })
}

function routeCompositionFields(candidate: StationRouteSearchCandidate) {
    return {
        nodeList: candidate.nodeList,
        linkList: candidate.linkList,
        switchList: candidate.switchList,
        cellList: candidate.cellList,
        signalList: candidate.signalList,
    }
}

function buildAutoGeneratedStationRoute(
    candidate: StationRouteSearchCandidate,
    routeType: string,
    description = ''
): StationRoute {
    return {
        ...createEmptyStationRouteForm(),
        type: routeType,
        trainTypes: inferRouteTrainTypes(routeType, candidate.linkIds, candidate.startNodeID, layoutTracks.value)
            ?? allowedRouteTrainTypes(routeType),
        description,
        startNodeID: candidate.startNodeID,
        endNodeID: candidate.endNodeID,
        ...routeCompositionFields(candidate),
    }
}

async function autoGenerateStationRoutes() {
    if (!canEditRoutes.value) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectScheme'))
        return
    }

    autoRouteStartNodeIds.value = normalizeRouteListValues(autoRouteStartNodeIds.value)
    autoRouteEndNodeIds.value = normalizeRouteListValues(autoRouteEndNodeIds.value)
    if (autoRouteStartNodeIds.value.length === 0 || autoRouteEndNodeIds.value.length === 0) {
        ElMessage.warning(t('routeDesign.autoRoute.messages.startEndRequired'))
        return
    }

    const pairs: Array<{ startNodeID: string; endNodeID: string }> = []
    let skipped = 0
    for (const startNodeID of autoRouteStartNodeIds.value) {
        for (const endNodeID of autoRouteEndNodeIds.value) {
            if (startNodeID === endNodeID) {
                skipped++
                continue
            }

            pairs.push({ startNodeID, endNodeID })
        }
    }

    if (pairs.length === 0) {
        ElMessage.warning(t('routeDesign.autoRoute.messages.noValidPairs'))
        return
    }

    autoRouteGenerationLoading.value = true
    autoRoutePickStage.value = 'none'
    let created = 0
    let noRoute = 0
    let failed = 0
    const createdRouteIds: string[] = []

    try {
        for (const [index, pair] of pairs.entries()) {
            autoRouteGenerationStatus.value = t('routeDesign.autoRoute.messages.generatingPair', {
                current: index + 1,
                total: pairs.length,
                start: pair.startNodeID,
                end: pair.endNodeID,
            })

            try {
                const candidates = await fetchStationRouteCandidates(pair.startNodeID, pair.endNodeID)
                const firstCandidate = candidates[0]
                if (!firstCandidate) {
                    noRoute++
                    continue
                }

                const routeType = getAutoGeneratedRouteType(pair.startNodeID, pair.endNodeID)
                const draft = buildAutoGeneratedStationRoute(firstCandidate, routeType)
                const payload = buildStationRoutePayloadFromRoute(draft)
                try {
                    payload.description = await generateStationRouteDescriptionText(payload)
                } catch (descriptionError) {
                    console.error('Failed to generate station route description for auto route:', descriptionError)
                    payload.description = buildAutoRouteFallbackDescription(pair.startNodeID, pair.endNodeID, routeType)
                }

                const response = await axios.post('/StationLayout/CreateStationRoute', payload)
                const saved = normalizeStationRoute(response.data)
                if (saved?.id) createdRouteIds.push(saved.id)
                created++
            } catch (error) {
                failed++
                console.error('Failed to auto-generate station route:', error)
            }
        }

        await loadStationRoutes()
        if (createdRouteIds[0]) selectStationRouteById(createdRouteIds[0])

        const finishMessage = t(created > 0
            ? 'routeDesign.autoRoute.messages.generateFinished'
            : 'routeDesign.autoRoute.messages.generateEmpty', {
            created,
            noRoute,
            failed,
            skipped,
        })
        autoRouteGenerationStatus.value = finishMessage
        if (created > 0) {
            ElMessage.success(finishMessage)
        } else {
            ElMessage.warning(finishMessage)
        }
    } finally {
        autoRouteGenerationLoading.value = false
    }
}

function applyStationRouteRows(rows: unknown, previousSelectedId: string, preserveDraft: boolean) {
    stationRoutes.value = (Array.isArray(rows) ? rows : []).map(normalizeStationRoute)
        .filter((route): route is StationRoute => route !== null)
    const ids = new Set(stationRoutes.value.map(route => route.id))
    selectedRouteSelectionIds.value = selectedRouteSelectionIds.value.filter(id => ids.has(id))
    if (!preserveDraft || !hasRouteDraft()) selectStationRouteById(preserveDraft ? selectedRouteId.value : previousSelectedId)
}

function validationRowClass({ row }: { row: StationRoute }) {
    return invalidRouteIds.value.has(row.id) ? 'invalid-station-route' : ''
}

function requestRouteValidation(instanceID: string, stationSchemeID: string, confirmationToken: string | null = null) {
    return axios.post<RouteValidationReport>('/StationLayout/ValidateStationRoutes', { instanceID, stationSchemeID, confirmationToken })
}

function applyValidationReport(report: RouteValidationReport, previousId: string, preserveDraft: boolean) {
    const form = routeForm.value
    applyStationRouteRows(report.routes, previousId, preserveDraft)
    const saved = selectedStationRoute.value
    if (form === routeForm.value && routeEditMode.value === 'edit' && saved?.id === form.id && routeFormBaseline) {
        // Rebase unsaved edits so a later Save cannot silently undo server-corrected fields.
        const baseline = JSON.parse(routeFormBaseline)
        const edits = Object.entries(form).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(baseline[key]))
        routeFormBaseline = JSON.stringify(saved)
        refreshingLayoutReferences = true
        routeForm.value = Object.assign(cloneStationRoute(saved), Object.fromEntries(edits))
        refreshingLayoutReferences = false
    }
    validationReport.value = report
}

async function validateStationRoutes(repair = false) {
    if (!canValidateRoutes.value) return
    const confirmationToken = repair ? validationReport.value?.confirmationToken ?? null : null
    if (repair && !confirmationToken) return
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value
    const version = ++routeLoadVersion
    const isCurrent = () => !disposed && version === routeLoadVersion && props.active &&
        instanceID === selectedInstanceId.value && stationSchemeID === currentStationSchemeId.value
    validatingRoutes.value = true
    try {
        const { data } = await requestRouteValidation(instanceID, stationSchemeID, confirmationToken)
        if (!isCurrent()) return
        applyValidationReport(data, selectedRouteId.value, true)
        validationDialogVisible.value = true
        showStationRouteCard.value = true
        showRouteEndCard.value = false
    } catch (error) {
        if (isCurrent()) ElMessage.error(getHttpErrorMessage(error, t('routeDesign.validation.failed')))
    } finally {
        if (isCurrent()) validatingRoutes.value = false
    }
}

async function generateStationDwellingRoutes() {
    if (!canGenerateDwellingRoutes.value) return

    const instanceID = selectedInstanceId.value.trim()
    const stationSchemeID = currentStationSchemeId.value.trim()
    generatingDwellingRoutes.value = true
    try {
        const response = await axios.post('/StationLayout/GenerateStationDwellingRoutes', { instanceID, stationSchemeID })
        if (instanceID !== selectedInstanceId.value.trim() || stationSchemeID !== currentStationSchemeId.value.trim()) return

        await loadStationRoutes()
        if (instanceID !== selectedInstanceId.value.trim() || stationSchemeID !== currentStationSchemeId.value.trim()) return
        const created = Number(response.data?.created ?? 0)
        if (created > 0) {
            showRouteEndCard.value = false
            showAutoRouteGenerateCard.value = false
            showStationRouteCard.value = true
            clearRouteFilters()
            const firstCreated = normalizeStationRoute(response.data?.routes?.[0])
            if (firstCreated) selectStationRouteById(firstCreated.id)
        }
        const message = t('routeDesign.stationRoute.messages.dwellingRoutesGenerated', {
            created,
            skipped: Number(response.data?.skipped ?? 0),
            invalid: Number(response.data?.invalid ?? 0),
        })
        if (Number(response.data?.invalid ?? 0) > 0) ElMessage.warning(message)
        else ElMessage.success(message)
    } catch (error) {
        ElMessage.error(getHttpErrorMessage(error, t('routeDesign.stationRoute.messages.dwellingRoutesGenerateFailed')))
    } finally {
        generatingDwellingRoutes.value = false
    }
}

async function generateStationRouteInterruptCells() {
    if (!canEditRoutes.value) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.selectScheme'))
        return
    }

    generatingInterruptCells.value = true
    try {
        const response = await axios.post('/StationLayout/GenerateStationRouteInterruptCells', {
            instanceID: selectedInstanceId.value.trim(),
            stationSchemeID: currentStationSchemeId.value.trim(),
        })
        const updated = Number(response.data?.updated ?? 0)
        await loadStationRoutes()
        ElMessage.success(t('routeDesign.stationRoute.messages.interruptCellsGenerated', { count: updated }))
    } catch (error) {
        console.error('Failed to generate station route interrupt cells:', error)
        ElMessage.error(t('routeDesign.stationRoute.messages.interruptCellsGenerateFailed'))
    } finally {
        generatingInterruptCells.value = false
    }
}

function resetPendingRouteSave() {
    routeSaveVersion++
    savingRoute.value = false
    if (saveReview.value) validationDialogVisible.value = false
    saveReview.value = null
}

watch(validationDialogVisible, visible => {
    if (!visible) saveReview.value = null
}, { flush: 'sync' })

watch(routeForm, () => {
    if (saveReview.value) validationDialogVisible.value = false
}, { flush: 'sync' })

async function saveStationRoute(correct = false) {
    if (!canSaveRoute.value) return
    const correctionToken = correct ? saveReview.value?.confirmationToken : null
    if (correct && !correctionToken) return
    const form = routeForm.value
    const payload = { ...buildStationRoutePayload(), correctionToken }
    const isCreate = routeEditMode.value === 'create' || !routeOriginalId.value
    const version = ++routeSaveVersion
    const isCurrent = () => !disposed && version === routeSaveVersion && props.active &&
        payload.instanceID === selectedInstanceId.value && payload.stationSchemeID === currentStationSchemeId.value
    // A validation report is a normal part of saving a draft. All other HTTP failures use the usual error handling.
    const config = { validateStatus: (status: number) => (status >= 200 && status < 300) || status === 422 }
    savingRoute.value = true
    try {
        const response = isCreate
            ? await axios.post('/StationLayout/CreateStationRoute', payload, config)
            : await axios.put('/StationLayout/EditStationRoute', payload, config)
        if (!isCurrent() || form !== routeForm.value) return
        if (response.status === 422) {
            saveReview.value = response.data
            validationDialogVisible.value = true
            return
        }
        if (saveReview.value) validationDialogVisible.value = false
        const saved = normalizeStationRoute(response.data)
        ElMessage.success(t(isCreate
            ? 'routeDesign.stationRoute.messages.createSuccess'
            : 'routeDesign.stationRoute.messages.updateSuccess'))
        await loadStationRoutes()
        if (isCurrent() && saved?.id) selectStationRouteById(saved.id)
    } catch (error) {
        if (isCurrent()) {
            ElMessage.error(getHttpErrorMessage(error, t(isCreate
                ? 'routeDesign.stationRoute.messages.createFailed'
                : 'routeDesign.stationRoute.messages.updateFailed')))
        }
    } finally {
        if (version === routeSaveVersion) savingRoute.value = false
    }
}

function cancelStationRouteEdit() {
    routeNodePickStage.value = 'none'
    closeRouteSearchDialog()
    if (selectedStationRoute.value) {
        selectStationRoute(selectedStationRoute.value)
        return
    }

    selectStationRouteById('')
}

async function deleteSelectedStationRoute() {
    const id = selectedRouteId.value
    if (!id || !canEditRoutes.value) return

    try {
        await ElMessageBox.confirm(
            t('routeDesign.stationRoute.messages.deleteConfirm', { id }),
            t('routeDesign.stationRoute.messages.deleteTitle'),
            {
                confirmButtonText: t('routeDesign.stationRoute.actions.delete'),
                cancelButtonText: t('routeDesign.stationRoute.actions.cancel'),
                type: 'warning',
            }
        )
    } catch {
        return
    }

    savingRoute.value = true
    try {
        await deleteStationRouteById(id)
        ElMessage.success(t('routeDesign.stationRoute.messages.deleteSuccess'))
        selectedRouteId.value = ''
        selectedRouteSelectionIds.value = selectedRouteSelectionIds.value.filter((selectedId) => selectedId !== id)
        routeOriginalId.value = ''
        await loadStationRoutes()
    } catch (error) {
        console.error('Failed to delete station route:', error)
        ElMessage.error(getHttpErrorMessage(error, t('routeDesign.stationRoute.messages.deleteFailed')))
    } finally {
        savingRoute.value = false
    }
}

async function deleteStationRouteById(id: string) {
    await axios.delete('/StationLayout/DeleteStationRoute', {
        params: {
            instanceID: selectedInstanceId.value,
            stationSchemeID: currentStationSchemeId.value.trim(),
            id,
        },
    })
}

async function deleteSelectedStationRoutes() {
    const ids = normalizeRouteListValues(selectedRouteSelectionIds.value)
    if (ids.length === 0 || !canEditRoutes.value) {
        ElMessage.warning(t('routeDesign.stationRoute.messages.batchDeleteRequired'))
        return
    }

    try {
        await ElMessageBox.confirm(
            t('routeDesign.stationRoute.messages.batchDeleteConfirm', { count: ids.length }),
            t('routeDesign.stationRoute.messages.batchDeleteTitle'),
            {
                confirmButtonText: t('routeDesign.stationRoute.actions.batchDelete'),
                cancelButtonText: t('routeDesign.stationRoute.actions.cancel'),
                type: 'warning',
            }
        )
    } catch {
        return
    }

    savingRoute.value = true
    let deleted = 0
    let failed = 0
    try {
        for (const id of ids) {
            try {
                await deleteStationRouteById(id)
                deleted++
            } catch (error) {
                failed++
                console.error('Failed to delete station route in batch:', error)
            }
        }

        if (ids.includes(selectedRouteId.value)) {
            selectedRouteId.value = ''
            routeOriginalId.value = ''
        }
        selectedRouteSelectionIds.value = []
        await loadStationRoutes()

        if (failed > 0) {
            ElMessage.warning(t('routeDesign.stationRoute.messages.batchDeletePartial', { deleted, failed }))
        } else {
            ElMessage.success(t('routeDesign.stationRoute.messages.batchDeleteSuccess', { count: deleted }))
        }
    } finally {
        savingRoute.value = false
    }
}

async function autoConfigureRouteEnds() {
    if (!canEditRouteEnds.value) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.selectScheme'))
        return
    }

    const plan = buildRouteEndAutoPlan()
    const skipped = plan.skippedExisting + plan.skippedDuplicate + plan.skippedUnbound
    if (plan.scanned === 0) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.autoConfigureNoEquipment'))
        return
    }
    if (plan.candidates.length === 0) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.autoConfigureNoCandidates', { skipped }))
        return
    }

    try {
        await ElMessageBox.confirm(
            t('routeDesign.routeEnd.messages.autoConfigureConfirm', {
                count: plan.candidates.length,
                skipped,
            }),
            t('routeDesign.routeEnd.messages.autoConfigureTitle'),
            {
                confirmButtonText: t('routeDesign.routeEnd.actions.autoConfigure'),
                cancelButtonText: t('routeDesign.routeEnd.actions.cancel'),
                type: 'warning',
            }
        )
    } catch {
        return
    }

    savingRouteEnd.value = true
    routeEndPickingNode.value = false
    routeNodePickStage.value = 'none'
    autoRoutePickStage.value = 'none'
    let created = 0
    let failed = 0
    const createdIds: string[] = []

    try {
        for (const candidate of plan.candidates) {
            try {
                const response = await axios.post('/StationLayout/CreateStationRouteEnd', buildRouteEndPayloadFromAutoCandidate(candidate))
                const saved = normalizeStationRouteEnd(response.data)
                if (saved?.id) createdIds.push(saved.id)
                created++
            } catch (error) {
                failed++
                console.error('Failed to auto-configure route end:', error)
            }
        }

        await loadRouteEnds()
        if (createdIds[0]) selectRouteEndById(createdIds[0])

        const message = t(failed > 0
            ? 'routeDesign.routeEnd.messages.autoConfigurePartial'
            : 'routeDesign.routeEnd.messages.autoConfigureSuccess', {
            created,
            failed,
            skipped,
        })
        if (failed > 0) {
            ElMessage.warning(message)
        } else {
            ElMessage.success(message)
        }
    } finally {
        savingRouteEnd.value = false
    }
}

function startCreateRouteEnd() {
    if (!canEditRouteEnds.value) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.selectScheme'))
        return
    }

    selectedRouteEndId.value = ''
    routeEndOriginalId.value = ''
    routeEndEditMode.value = 'create'
    routeEndPickingNode.value = true
    routeNodePickStage.value = 'none'
    autoRoutePickStage.value = 'none'
    closeRouteSearchDialog()
    routeEndForm.value = createEmptyRouteEndForm()
    resetRouteFormScroll('route-end')
    ElMessage.info(t('routeDesign.routeEnd.messages.pickNode'))
}

function startRouteEndNodePick() {
    if (!canEditRouteEnds.value) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.selectScheme'))
        return
    }

    if (routeEndEditMode.value === 'none') {
        routeEndEditMode.value = 'create'
        routeEndForm.value = createEmptyRouteEndForm()
        resetRouteFormScroll('route-end')
    } else {
        syncRouteEndFormScope()
    }

    routeEndPickingNode.value = true
    routeNodePickStage.value = 'none'
    autoRoutePickStage.value = 'none'
    closeRouteSearchDialog()
    ElMessage.info(t('routeDesign.routeEnd.messages.pickNode'))
}

async function handleRouteNodePick(payload: RouteNodePickPayload) {
    const nodeId = readString(payload, 'nodeId', 'nodeID').trim()
    if (!nodeId) return

    if (routeSearchDialogVisible.value) {
        if (routeSearchPickingNodes.value && payload?.target === 'routeSearchFilterNode'
            && !routeSearchFilterNodeIds.value.includes(nodeId)) {
            routeSearchFilterNodeIds.value = [...routeSearchFilterNodeIds.value, nodeId]
        }
        return
    }

    if (autoRoutePickStage.value !== 'none' && payload?.target === autoRoutePickTarget.value) {
        addAutoRouteNode(autoRoutePickStage.value, nodeId)
        return
    }

    if (routeNodePickStage.value !== 'none' && payload?.target === routeNodePickTarget.value) {
        if (routeNodePickStage.value === 'start') {
            routeForm.value.startNodeID = nodeId
            routeForm.value.nodeList = ''
            routeForm.value.linkList = ''
            syncStationRouteFormScope()
            routeNodePickStage.value = 'end'
            ElMessage.success(t('routeDesign.stationRoute.messages.startPicked', { nodeId }))
            ElMessage.info(t('routeDesign.stationRoute.messages.pickEnd'))
            return
        }

        routeForm.value.endNodeID = nodeId
        syncStationRouteFormScope()
        routeNodePickStage.value = 'none'
        ElMessage.success(t('routeDesign.stationRoute.messages.endPicked', { nodeId }))
        await searchStationRoutesForForm()
        return
    }

    if (routeEndPickingNode.value && payload?.target === routeEndPickTarget.value) {
        routeEndForm.value.bindingNodeID = nodeId
        syncRouteEndFormScope()
        routeEndPickingNode.value = false
        ElMessage.success(t('routeDesign.routeEnd.messages.nodePicked', { nodeId }))
        return
    }

    if (showRouteEndCard.value && payload?.target === routeEndPickTarget.value) {
        selectRouteEndByBindingNodeID(nodeId)
    }
}

function buildRouteEndPayload() {
    syncRouteEndFormScope()
    return {
        instanceID: routeEndForm.value.instanceID.trim(),
        stationSchemeID: routeEndForm.value.stationSchemeID.trim(),
        originalID: routeEndOriginalId.value.trim(),
        id: routeEndForm.value.id.trim(),
        bindingNodeID: routeEndForm.value.bindingNodeID.trim(),
        type: routeEndForm.value.type.trim(),
        segmentTag: routeEndForm.value.segmentTag.trim(),
        sidingTag: routeEndForm.value.sidingTag.trim(),
    }
}

async function saveRouteEnd() {
    if (!canEditRouteEnds.value) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.selectScheme'))
        return
    }

    const payload = buildRouteEndPayload()
    if (!payload.bindingNodeID) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.bindingNodeRequired'))
        return
    }

    const isCreate = routeEndEditMode.value === 'create' || !routeEndOriginalId.value
    if (!isCreate && !payload.id) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.idRequired'))
        return
    }

    savingRouteEnd.value = true
    try {
        const response = isCreate
            ? await axios.post('/StationLayout/CreateStationRouteEnd', payload)
            : await axios.put('/StationLayout/EditStationRouteEnd', payload)
        const saved = normalizeStationRouteEnd(response.data)
        ElMessage.success(t(isCreate
            ? 'routeDesign.routeEnd.messages.createSuccess'
            : 'routeDesign.routeEnd.messages.updateSuccess'))
        await loadRouteEnds()
        if (saved?.id) selectRouteEndById(saved.id)
    } catch (error) {
        console.error('Failed to save station route end:', error)
        ElMessage.error(getHttpErrorMessage(
            error,
            t(routeEndEditMode.value === 'create'
                ? 'routeDesign.routeEnd.messages.createFailed'
                : 'routeDesign.routeEnd.messages.updateFailed')
        ))
    } finally {
        savingRouteEnd.value = false
    }
}

function cancelRouteEndEdit() {
    routeEndPickingNode.value = false
    if (selectedRouteEnd.value) {
        selectRouteEnd(selectedRouteEnd.value)
        return
    }

    selectRouteEndById('')
}

async function deleteSelectedRouteEnd() {
    const id = selectedRouteEndId.value
    if (!id || !canEditRouteEnds.value) return

    try {
        await ElMessageBox.confirm(
            t('routeDesign.routeEnd.messages.deleteConfirm', { id }),
            t('routeDesign.routeEnd.messages.deleteTitle'),
            {
                confirmButtonText: t('routeDesign.routeEnd.actions.delete'),
                cancelButtonText: t('routeDesign.routeEnd.actions.cancel'),
                type: 'warning',
            }
        )
    } catch {
        return
    }

    savingRouteEnd.value = true
    try {
        await deleteRouteEndById(id)
        ElMessage.success(t('routeDesign.routeEnd.messages.deleteSuccess'))
        selectedRouteEndId.value = ''
        selectedRouteEndSelectionIds.value = selectedRouteEndSelectionIds.value.filter((selectedId) => selectedId !== id)
        routeEndOriginalId.value = ''
        await loadRouteEnds()
    } catch (error) {
        console.error('Failed to delete station route end:', error)
        ElMessage.error(getHttpErrorMessage(error, t('routeDesign.routeEnd.messages.deleteFailed')))
    } finally {
        savingRouteEnd.value = false
    }
}

async function deleteRouteEndById(id: string) {
    await axios.delete('/StationLayout/DeleteStationRouteEnd', {
        params: {
            instanceID: selectedInstanceId.value,
            stationSchemeID: currentStationSchemeId.value.trim(),
            id,
        },
    })
}

async function deleteSelectedRouteEnds() {
    const ids = normalizeRouteListValues(selectedRouteEndSelectionIds.value)
    if (ids.length === 0 || !canEditRouteEnds.value) {
        ElMessage.warning(t('routeDesign.routeEnd.messages.batchDeleteRequired'))
        return
    }

    try {
        await ElMessageBox.confirm(
            t('routeDesign.routeEnd.messages.batchDeleteConfirm', { count: ids.length }),
            t('routeDesign.routeEnd.messages.batchDeleteTitle'),
            {
                confirmButtonText: t('routeDesign.routeEnd.actions.batchDelete'),
                cancelButtonText: t('routeDesign.routeEnd.actions.cancel'),
                type: 'warning',
            }
        )
    } catch {
        return
    }

    savingRouteEnd.value = true
    let deleted = 0
    let failed = 0
    try {
        for (const id of ids) {
            try {
                await deleteRouteEndById(id)
                deleted++
            } catch (error) {
                failed++
                console.error('Failed to delete station route end in batch:', error)
            }
        }

        if (ids.includes(selectedRouteEndId.value)) {
            selectedRouteEndId.value = ''
            routeEndOriginalId.value = ''
        }
        selectedRouteEndSelectionIds.value = []
        await loadRouteEnds()

        if (failed > 0) {
            ElMessage.warning(t('routeDesign.routeEnd.messages.batchDeletePartial', { deleted, failed }))
        } else {
            ElMessage.success(t('routeDesign.routeEnd.messages.batchDeleteSuccess', { count: deleted }))
        }
    } finally {
        savingRouteEnd.value = false
    }
}

function getLayoutDisplayStyles(layoutData: any): Record<string, unknown> {
    const styles = layoutData?.metadata?.displayStyles
    return styles && typeof styles === 'object' && !Array.isArray(styles) ? styles : {}
}

function clearLayout() {
    pendingLayoutFit = false
    layoutDisplayStyles.value = {}
    layoutCells.value = []
    layoutTracks.value = []
    layoutSignals.value = []
    layoutBufferStops.value = []
    layoutGridSpacing.value = 20
    layoutScaleX.value = 1
    layoutScaleY.value = 1
    showLayoutGrid.value = true
    showLayoutNodes.value = true
    showLayoutCurveArc.value = true
    showLayoutCellNames.value = false
    routeObjectOptions.value = createEmptyRouteObjectOptions()
    routeListFilterQueries.value = createEmptyRouteListFilterQueries()
    stationLayoutEditorRef.value?.clearElements()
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

function fitLoadedLayoutIfVisible() {
    const viewport = layoutViewportRef.value
    if (!pendingLayoutFit || !props.active || disposed || !viewport || viewport.clientWidth <= 1 || viewport.clientHeight <= 1) return
    pendingLayoutFit = false
    fitFullLayout()
}

async function loadLayout(options: { preserveDraft?: boolean; preserveViewport?: boolean } = {}) {
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value.trim()

    if (!instanceID || !stationSchemeID) {
        layoutLoadVersion++
        clearLayout()
        loadingData.value = false
        return
    }

    const loadVersion = ++layoutLoadVersion
    if (!options.preserveViewport) pendingLayoutFit = false
    loadingData.value = true
    try {
        const params: Record<string, string> = { instanceID }
        if (stationSchemeID) params.stationSchemeID = stationSchemeID

        const response = await axios.post('/StationLayout/GetJson', null, {
            params,
        })
        if (loadVersion !== layoutLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return

        const resolvedStationSchemeId = readString(response.data?.metadata, 'stationSchemeID', 'StationSchemeID').trim()
        if (resolvedStationSchemeId) {
            currentStationSchemeId.value = resolvedStationSchemeId
            ensureCurrentStationSchemeOption()
        }

        layoutDisplayStyles.value = getLayoutDisplayStyles(response.data)
        layoutCells.value = getLayoutCells(response.data)
        const tracks = Array.isArray(response.data?.tracks) ? response.data.tracks : response.data?.links
        refreshingLayoutReferences = !!options.preserveDraft
        layoutTracks.value = (Array.isArray(tracks) ? tracks : []).map((track: any) => ({
            id: readString(track, 'id', 'ID').trim(),
            name: readString(track, 'name', 'Name').trim(),
            arrowType: readString(track, 'arrowType', 'ArrowType').trim(),
            fromNodeID: readString(track, 'fromNodeID', 'FromNodeID').trim(),
            toNodeID: readString(track, 'toNodeID', 'ToNodeID').trim(),
        }))
        refreshingLayoutReferences = false
        layoutSignals.value = getLayoutRouteEndAutoSources(response.data, 'signals')
        layoutBufferStops.value = getLayoutRouteEndAutoSources(response.data, 'bufferStops')
        layoutGridSpacing.value = getLayoutGridSpacing(response.data)
        showLayoutGrid.value = getLayoutGridVisible(response.data)
        routeObjectOptions.value = buildRouteObjectOptions(response.data)
        await nextTick()
        if (loadVersion !== layoutLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return
        stationLayoutEditorRef.value?.loadDataFromJson(response.data, { preserveViewport: !!options.preserveViewport })
        if (!options.preserveViewport) {
            pendingLayoutFit = true
            ensureSplitWidth()
        }
        return true
    } catch (error) {
        if (loadVersion !== layoutLoadVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return

        console.error('Failed to load route design layout:', error)
        if (!options.preserveDraft) clearLayout()
        ElMessage.error(t('routeDesign.messages.loadFailed'))
    } finally {
        if (loadVersion === layoutLoadVersion && instanceID === selectedInstanceId.value && stationSchemeID === currentStationSchemeId.value) {
            loadingData.value = false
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

async function handleStationSchemeChange() {
    const version = activationVersion
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value
    routeNodePickStage.value = 'none'
    closeRouteSearchDialog()
    routeEndPickingNode.value = false
    clearAutoRouteGenerateForm()
    clearRouteFilters()
    clearStationRoutes()
    clearRouteEnds()
    if (!props.active) { clearLayout(); return }
    await loadLayout()
    if (disposed || version !== activationVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return
    await loadStationRoutes()
    if (disposed || version !== activationVersion || instanceID !== selectedInstanceId.value || stationSchemeID !== currentStationSchemeId.value) return
    await loadRouteEnds()
}

async function refreshOnActivation() {
    const version = ++activationVersion
    const instanceID = selectedInstanceId.value
    const stationSchemeID = currentStationSchemeId.value
    await loadStationSchemes({ preserveDraft: true })
    if (disposed || !props.active || version !== activationVersion || instanceID !== selectedInstanceId.value) return
    if (stationSchemeID !== currentStationSchemeId.value) {
        await handleStationSchemeChange()
        return
    }
    await Promise.all([loadLayout({ preserveDraft: true }), loadStationRoutes({ preserveDraft: true }), loadRouteEnds({ preserveDraft: true })])
}

function invalidatePageLoads() {
    pendingLayoutFit = false
    resetPendingRouteSave()
    validationDialogVisible.value = false
    validatingRoutes.value = false
    activationVersion++
    stationSchemeLoadVersion++
    layoutLoadVersion++
    routeLoadVersion++
    routeEndLoadVersion++
    loadingStationSchemes.value = false
    loadingData.value = false
    loadingRoutes.value = false
    loadingRouteEnds.value = false
}

function getPaneLimits(containerWidth: number) {
    const compact = containerWidth < 700
    return {
        minLeft: compact ? 240 : 360,
        minRight: compact ? 220 : 300,
        resizerWidth: 8,
    }
}

function clampLeftPaneWidth(width: number) {
    const containerWidth = splitContainerWidth.value
    if (containerWidth <= 0) return Math.max(240, width)

    const { minLeft, minRight, resizerWidth } = getPaneLimits(containerWidth)
    const maxLeft = Math.max(minLeft, containerWidth - minRight - resizerWidth)
    return Math.min(maxLeft, Math.max(minLeft, width))
}

function ensureSplitWidth() {
    // The list also narrows when a wide route card places the form beside it.
    stationRouteListWidth.value = stationRouteListRef.value?.getBoundingClientRect().width || 0
    const containerWidth = splitContainerRef.value?.clientWidth || 0
    if (containerWidth <= 0) return
    splitContainerWidth.value = containerWidth
    stationRouteContentHeight.value = stationRouteContentRef.value?.clientHeight || 0
    routeEndContentHeight.value = routeEndContentRef.value?.clientHeight || 0
    const targetWidth = leftPaneWidth.value > 0
        ? leftPaneWidth.value
        : Math.round(containerWidth * 0.64)
    leftPaneWidth.value = clampLeftPaneWidth(targetWidth)
    if (stationRouteStackListHeight.value > 0 && stationRouteContentHeight.value > 0) {
        stationRouteStackListHeight.value = clampStationRouteStackListHeight(stationRouteStackListHeight.value)
    }
    if (routeEndStackListHeight.value > 0 && routeEndContentHeight.value > 0) {
        routeEndStackListHeight.value = clampRouteEndStackListHeight(routeEndStackListHeight.value)
    }
    // Measure the drawing pane after Vue applies its width and renders the loaded SVG.
    if (pendingLayoutFit) void nextTick(fitLoadedLayoutIfVisible)
}

function getStationRouteStackLimits(containerHeight: number) {
    return {
        minList: 120,
        minForm: 180,
        resizerHeight: 8,
        containerHeight,
    }
}

function clampStationRouteStackListHeight(height: number) {
    const containerHeight = stationRouteContentHeight.value
    const { minList, minForm, resizerHeight } = getStationRouteStackLimits(containerHeight)
    if (containerHeight <= 0) return Math.max(minList, height)

    const maxList = Math.max(minList, containerHeight - minForm - resizerHeight)
    return Math.round(Math.min(maxList, Math.max(minList, height)))
}

function getRouteEndStackLimits(containerHeight: number) {
    return {
        minList: 120,
        minForm: 180,
        resizerHeight: 8,
        containerHeight,
    }
}

function clampRouteEndStackListHeight(height: number) {
    const containerHeight = routeEndContentHeight.value
    const { minList, minForm, resizerHeight } = getRouteEndStackLimits(containerHeight)
    if (containerHeight <= 0) return Math.max(minList, height)

    const maxList = Math.max(minList, containerHeight - minForm - resizerHeight)
    return Math.round(Math.min(maxList, Math.max(minList, height)))
}

watch([
    () => routeForm.value.type,
    () => routeForm.value.linkList,
    () => routeForm.value.startNodeID,
    layoutTracks,
], () => {
    // Refreshing layout data or rematching composition preserves the selected train types.
    if (refreshingLayoutReferences || rematchingRoute.value && routeSearchLoading.value) return
    const inferred = inferRouteTrainTypes(
        routeForm.value.type,
        parseRouteIdText(routeForm.value.linkList),
        routeForm.value.startNodeID,
        layoutTracks.value,
    )
    if (inferred !== null) routeForm.value.trainTypes = inferred
}, { flush: 'sync' })

watch(() => props.active, active => {
    if (!active && rematchingRoute.value) closeRouteSearchDialog()
    invalidatePageLoads()
    if (active) void refreshOnActivation()
}, { flush: 'sync' })

watch(selectedInstanceId, () => {
    invalidatePageLoads()
    stationSchemeOptions.value = []
    clearStationRoutes()
    clearRouteEnds()
    if (props.active) void refreshForInstance()
    else clearLayout()
}, { immediate: true })

watch([selectedInstanceId, currentStationSchemeId], ([instanceID, schemeID], [previousInstanceID, previousSchemeID]) => {
    if (instanceID === previousInstanceID && schemeID !== previousSchemeID && !loadingStationSchemes.value) {
        void handleStationSchemeChange()
    }
}, { flush: 'sync' })

watch(showStationRouteCard, (visible) => {
    if (visible) return

    routeNodePickStage.value = 'none'
    closeRouteSearchDialog()
    showAutoRouteGenerateCard.value = false
    autoRoutePickStage.value = 'none'
})

watch(showRouteEndCard, (visible) => {
    if (visible) return

    routeEndPickingNode.value = false
})

watch(showAutoRouteGenerateCard, (visible) => {
    if (visible) return

    autoRoutePickStage.value = 'none'
})

onMounted(() => {
    nextTick(() => {
        ensureSplitWidth()
        if (typeof ResizeObserver !== 'undefined' && splitContainerRef.value) {
            resizeObserver = new ResizeObserver(() => ensureSplitWidth())
            resizeObserver.observe(splitContainerRef.value)
            if (layoutViewportRef.value) resizeObserver.observe(layoutViewportRef.value)
            if (stationRouteContentRef.value) resizeObserver.observe(stationRouteContentRef.value)
            if (stationRouteListRef.value) resizeObserver.observe(stationRouteListRef.value)
            if (routeEndContentRef.value) resizeObserver.observe(routeEndContentRef.value)
        } else {
            window.addEventListener('resize', ensureSplitWidth)
        }
    })
})

watch([layoutViewportRef, stationRouteContentRef, stationRouteListRef, routeEndContentRef], (current, previous) => {
    previous.forEach(element => { if (element) resizeObserver?.unobserve(element) })
    current.forEach(element => { if (element) resizeObserver?.observe(element) })
    ensureSplitWidth()
}, { flush: 'post' })

onBeforeUnmount(() => {
    disposed = true
    stationSchemeLoadVersion++
    layoutLoadVersion++
    routeLoadVersion++
    routeEndLoadVersion++
    resizeObserver?.disconnect()
    window.removeEventListener('resize', ensureSplitWidth)
})
</script>

<style scoped>
.route-design-panel-toggle { display: inline-flex; gap: 6px; }
.route-design-page {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
    border: 1px solid #d8e2ef;
    background: #ffffff;
    overflow: hidden;
}

.route-design-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    flex: 0 0 auto;
    min-height: 40px;
    padding: 6px 10px;
    border-bottom: 1px solid #d8e2ef;
    background: #f7fafc;
}

.route-design-toolbar-left,
.route-design-toolbar-right,
.route-design-display-toolbar,
.route-design-scheme-control,
.route-design-scale-control,
.route-design-switch-control {
    display: inline-flex;
    align-items: center;
    min-width: 0;
}

.route-design-toolbar-left {
    flex: 1 1 auto;
}

.route-design-toolbar-right {
    justify-content: flex-end;
    gap: 10px;
    flex-wrap: wrap;
    flex: 0 0 auto;
}

.route-design-scheme-control {
    gap: 6px;
}

.route-design-switch-control {
    gap: 6px;
    white-space: nowrap;
}

.route-design-display-toolbar {
    gap: 10px;
    flex-wrap: wrap;
    min-height: 28px;
    padding: 2px 8px;
    border: 1px solid #dbe5f0;
    border-radius: 6px;
    background: #ffffff;
}

.route-design-scale-control {
    gap: 5px;
    white-space: nowrap;
}

.route-design-scale-label {
    color: #627184;
    font-size: 12px;
    line-height: 1;
}

.route-design-scale-slider {
    width: 96px;
    flex: 0 0 96px;
}

.route-design-scale-value {
    width: 32px;
    color: #4c5968;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    text-align: right;
}

.route-design-control-label {
    flex: 0 0 auto;
    color: #4c5968;
    font-size: 12px;
    line-height: 1;
    white-space: nowrap;
}

.route-design-scheme-select {
    width: 220px;
}

.route-design-body {
    position: relative;
    display: flex;
    align-items: stretch;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    background: #ffffff;
}

.route-design-editor-pane {
    position: relative;
    flex: 0 0 auto;
    min-width: 240px;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: #31363f;
}

.route-design-editor-scroll {
    width: 100%;
    height: 100%;
    overflow: auto;
    background: #31363f;
}

.route-design-layout-empty {
    height: 100%;
    background: var(--el-bg-color);
}


.route-design-data-pane {
    display: flex;
    flex-direction: row;
    gap: 0;
    flex: 1 1 auto;
    min-width: 220px;
    min-height: 0;
    padding: 0;
    background: var(--el-bg-color);
    overflow: hidden;
}

.route-design-data-pane.is-single-card {
    gap: 0;
}

.route-search-result-popover {
    position: absolute;
    left: 14px;
    bottom: 14px;
    z-index: 10;
    display: flex;
    flex-direction: column;
    width: min(520px, calc(100% - 28px));
    max-height: min(460px, calc(100% - 28px));
    border: 1px solid #cfdbea;
    border-radius: 8px;
    background: #ffffff;
    box-shadow: 0 10px 28px rgba(15, 23, 42, 0.22);
    overflow: hidden;
}

.route-search-result-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex: 0 0 auto;
    padding: 9px 10px;
    border-bottom: 1px solid var(--sy-border);
    background: var(--el-bg-color);
    cursor: grab;
    touch-action: none;
    user-select: none;
}

.route-search-result-popover.is-dragging .route-search-result-header {
    cursor: grabbing;
}

.route-search-result-header h3 {
    margin: 0;
    color: #1f2d3d;
    font-size: 14px;
    font-weight: 650;
    line-height: 1.2;
}

.route-search-result-header span {
    display: block;
    margin-top: 2px;
    color: #718096;
    font-size: 12px;
    line-height: 1.2;
}

.route-search-result-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    flex: 0 0 auto;
    padding: 8px 10px;
    border-top: 1px solid var(--sy-border);
    background: #ffffff;
}

.route-search-node-filter {
    display: flex;
    flex-direction: column;
    flex: 0 1 auto;
    min-height: 0;
    gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--sy-border);
    overflow-y: auto;
}

.route-search-node-filter > label {
    color: var(--el-text-color-regular);
    font-size: 12px;
}

.route-search-node-filter .station-route-node-control {
    grid-template-columns: minmax(0, 1fr) 32px 32px;
    align-items: start;
}

.route-search-node-selection {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    min-width: 0;
    min-height: 32px;
    max-height: 84px;
    gap: 4px;
    padding: 4px 8px;
    border: 1px solid var(--el-border-color);
    border-radius: var(--el-border-radius-base);
    background: var(--el-fill-color-light);
    overflow-y: auto;
}

.route-search-node-placeholder {
    color: var(--el-text-color-placeholder);
    font-size: 12px;
}

.route-search-node-filter p {
    margin: 0;
    color: #718096;
    font-size: 12px;
}

.route-search-result-table {
    flex: 1 1 220px;
    min-height: 80px;
}

.route-search-count {
    color: #2563eb;
    cursor: help;
    text-decoration: underline;
    text-decoration-style: dotted;
    text-underline-offset: 3px;
}

.station-route-card {
    container-type: inline-size;
    container-name: route-card;
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    border: 1px solid var(--sy-border);
    border-radius: 0;
    box-shadow: none;
    background: #ffffff;
    overflow: hidden;
}

.station-route-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    min-height: 40px;
    padding: 8px 10px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--sy-border);
    background: var(--el-bg-color);
}

.station-route-title-group {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
}

.station-route-title-group h2 {
    margin: 0;
    color: #1f2d3d;
    font-size: 13px;
    font-weight: 650;
    line-height: 1.2;
}

.station-route-subtitle {
    color: #718096;
    font-size: 12px;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.station-route-card-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
}

.station-route-content {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: clamp(120px, var(--station-route-list-height, 34%), calc(100% - 188px)) 8px minmax(0, 1fr);
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
}

.station-route-list-panel {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
}

.station-route-divider {
    display: flex;
}

.station-route-list-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    min-height: 38px;
    padding: 6px 8px;
    border-bottom: 1px solid var(--sy-border);
    background: var(--el-bg-color);
}

.station-route-list-summary {
    min-width: 0;
    color: #536273;
    font-size: 12px;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.station-route-list-search {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 140px), 1fr));
    gap: 6px;
    flex: 0 0 auto;
    padding: 6px 8px;
    border-bottom: 1px solid var(--sy-border);
}

.station-route-list-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
}

.station-route-filter-panel {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    min-width: 0;
}

.station-route-filter-control {
    width: 100%;
}

.station-route-filter-control :deep(.el-select__wrapper) {
    min-height: 28px;
}

.station-route-filter-control :deep(.el-select__tags-text) {
    display: inline-block;
    max-width: 82px;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: bottom;
    white-space: nowrap;
}

.station-route-filter-clear {
    justify-self: end;
    grid-column: 1 / -1;
}

:global(.station-route-filter-popover) {
    max-width: calc(100vw - 24px);
}

.station-route-table-wrap {
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
}

.station-route-table-wrap :deep(.el-table) {
    font-size: 12px;
}

.station-route-table-wrap :deep(.invalid-station-route) {
    --el-table-tr-bg-color: #fee2e2;
    --el-table-row-hover-bg-color: #fecaca;
    --el-table-current-row-bg-color: #fecaca;
}

.validation-difference { overflow-wrap: anywhere; }
.validation-difference + .validation-difference { margin-top: 6px; }

.station-route-form-panel {
    container-type: inline-size;
    container-name: route-form;
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    padding: 0;
    overflow: hidden;
}

.station-route-form-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    min-height: 42px;
    padding: 8px 10px;
    border-bottom: 1px solid #e8edf4;
    background: #f8fafd;
}

.station-route-form-title {
    color: #35465a;
    font-size: 13px;
    font-weight: 650;
    line-height: 1.2;
}

.station-route-form {
    display: flex;
    flex-direction: column;
    gap: 18px;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 14px;
}

.station-route-form :deep(.el-form-item) {
    margin-bottom: 0;
    min-width: 0;
}

.station-route-form :deep(.el-form-item__label) {
    margin-bottom: 6px;
    color: #536273;
    font-size: 12px;
    line-height: 1.4;
}

.station-route-node-control {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 32px;
    gap: 6px;
    width: 100%;
}

.station-route-description-control {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: flex-start;
    gap: 6px;
    width: 100%;
}

.station-route-full-control {
    width: 100%;
}

.station-route-input-tag {
    width: 100%;
}

.station-route-input-tag :deep(.el-select__wrapper) {
    align-items: center;
    min-height: 32px;
    padding-top: 2px;
    padding-bottom: 2px;
}

.station-route-input-tag :deep(.el-select__selection) {
    flex-wrap: wrap;
    row-gap: 4px;
}

.station-route-input-tag :deep(.el-tag) {
    max-width: 100%;
}

.station-route-input-tag :deep(.el-select__tags-text) {
    display: inline-block;
    max-width: 170px;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: bottom;
    white-space: nowrap;
}

.station-route-select-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    min-width: 0;
}

.station-route-select-option-name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.station-route-select-option-id {
    flex: 0 0 auto;
    color: #8a98a8;
    font-size: 12px;
}

.station-route-form-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 auto;
    min-height: 46px;
    padding: 8px 10px;
    border-top: 1px solid var(--sy-border);
    background: var(--sy-surface-muted);
    flex-wrap: wrap;
}

.auto-route-card {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    background: #ffffff;
    overflow: hidden;
}

.auto-route-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    flex-wrap: wrap;
    min-height: 42px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--sy-border);
    background: var(--el-bg-color);
}

.auto-route-title-group {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
}

.auto-route-title-group h2 {
    margin: 0;
    color: #1f2d3d;
    font-size: 13px;
    font-weight: 650;
    line-height: 1.2;
}

.auto-route-subtitle {
    color: #718096;
    font-size: 12px;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.auto-route-card-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
}

.auto-route-form-panel {
    display: flex;
    flex-direction: column;
    gap: 0;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    padding: 0;
    overflow: auto;
}

.auto-route-form {
    flex: 0 0 auto;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
    padding: 16px 14px 0;
    min-height: 0;
    overflow: auto;
}

.auto-route-form :deep(.el-form-item) {
    margin-bottom: 9px;
}

.auto-route-form :deep(.el-form-item__label) {
    margin-bottom: 3px;
    color: #536273;
    font-size: 12px;
    line-height: 1.2;
}

.auto-route-node-control {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 32px;
    gap: 6px;
    width: 100%;
}

.auto-route-node-select {
    width: 100%;
}

.auto-route-node-select :deep(.el-select__wrapper) {
    align-items: center;
    min-height: 32px;
    padding-top: 2px;
    padding-bottom: 2px;
}

.auto-route-node-select :deep(.el-select__selection) {
    flex-wrap: wrap;
    row-gap: 4px;
}

.auto-route-node-select :deep(.el-tag) {
    max-width: 100%;
}

.auto-route-node-select :deep(.el-select__tags-text) {
    display: inline-block;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: bottom;
    white-space: nowrap;
}

.auto-route-summary,
.auto-route-status {
    flex: 0 0 auto;
    overflow-wrap: anywhere;
    margin: 0 14px;
    color: #536273;
    font-size: 12px;
    line-height: 1.35;
}

.auto-route-status {
    padding: 7px 8px;
    border: 1px solid #dbe5f0;
    border-radius: 6px;
    background: var(--sy-surface-muted);
}

.auto-route-form-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 auto;
    padding: 12px 14px;
    margin-top: auto;
    border-top: 1px solid #edf2f7;
    flex-wrap: wrap;
}

.route-end-card {
    container-type: inline-size;
    container-name: route-end-card;
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    height: auto;
    min-height: 0;
    min-width: 0;
    border: 1px solid var(--sy-border);
    border-radius: 0;
    box-shadow: none;
    background: #ffffff;
    overflow: hidden;
}

.route-end-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    min-height: 40px;
    padding: 8px 10px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--sy-border);
    background: var(--el-bg-color);
}

.route-end-title-group {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
}

.route-end-title-group h2 {
    margin: 0;
    color: #1f2d3d;
    font-size: 13px;
    font-weight: 650;
    line-height: 1.2;
}

.route-end-subtitle {
    color: #718096;
    font-size: 12px;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.route-end-card-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
}

.route-end-filter-panel {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    min-width: 0;
}

.route-end-filter-control {
    width: 100%;
}

.route-end-filter-control :deep(.el-select__wrapper) {
    min-height: 28px;
}

.route-end-filter-control :deep(.el-select__tags-text) {
    display: inline-block;
    max-width: 128px;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: bottom;
    white-space: nowrap;
}

.route-end-filter-clear {
    justify-self: end;
}

:global(.route-end-filter-popover) {
    max-width: calc(100vw - 24px);
}

.route-end-content {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: clamp(120px, var(--route-end-list-height, 34%), calc(100% - 188px)) 8px minmax(0, 1fr);
    flex: 1 1 auto;
    min-height: 0;
}

.route-end-table-wrap {
    min-height: 0;
    min-width: 0;
    overflow: hidden;
}

.route-end-table-wrap :deep(.el-table) {
    font-size: 12px;
}


.route-end-form-panel {
    container-type: inline-size;
    container-name: route-form;
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    padding: 0;
    overflow: hidden;
}

.route-end-form-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex: 0 0 auto;
    min-height: 42px;
    padding: 8px 10px;
    border-bottom: 1px solid #e8edf4;
    background: #f8fafd;
}

.route-end-form-title {
    color: #35465a;
    font-size: 13px;
    font-weight: 650;
    line-height: 1.2;
}

.route-end-form {
    display: flex;
    flex-direction: column;
    gap: 18px;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 14px;
}

.route-end-form :deep(.el-form-item) {
    margin-bottom: 0;
    min-width: 0;
}

.route-end-form :deep(.el-form-item__label) {
    margin-bottom: 6px;
    color: #536273;
    font-size: 12px;
    line-height: 1.4;
}

.route-end-binding-control {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 32px;
    gap: 6px;
    width: 100%;
}

.route-end-full-control {
    width: 100%;
}

.route-end-form-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 auto;
    min-height: 46px;
    padding: 8px 10px;
    border-top: 1px solid var(--sy-border);
    background: var(--sy-surface-muted);
    flex-wrap: wrap;
}

.route-field-section {
    flex: 0 0 auto;
    min-width: 0;
}

.route-field-section h3 {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0 0 12px;
    color: #334b67;
    font-size: 12px;
    font-weight: 650;
    line-height: 1.5;
}

.route-field-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 12px;
}

.route-field-heading h3 { margin: 0; }

.route-field-section + .route-field-section {
    padding-top: 16px;
    border-top: 1px solid #edf1f6;
}

.route-field-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    min-width: 0;
}

.route-field-grid .is-wide {
    grid-column: 1 / -1;
}

.route-object-grid {
    grid-template-columns: minmax(0, 1fr);
}

.route-field-grid :deep(.el-form-item__label) {
    display: flex;
    align-items: center;
    width: 100%;
    height: auto;
    min-width: 0;
}

.route-field-count {
    margin-left: auto;
    padding: 0 6px;
    border-radius: 4px;
    color: #6e7e91;
    background: #f0f4f8;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
}

.route-design-data-pane :deep(.el-input__wrapper),
.route-design-data-pane :deep(.el-select__wrapper) {
    min-height: 30px;
    border-radius: 6px;
}

.route-design-data-pane :deep(.el-textarea__inner) {
    border-radius: 6px;
    line-height: 1.6;
}

.route-design-data-pane :deep(.el-button + .el-button) {
    margin-left: 0;
}

.route-design-data-pane :deep(.el-button--small:not(.is-circle)) {
    min-height: 28px;
    border-radius: 6px;
}

.station-route-card-actions,
.route-end-card-actions {
    flex-wrap: wrap;
    margin-left: auto;
}

.station-route-form-title,
.route-end-form-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.station-route-form-actions > .el-button,
.route-end-form-actions > .el-button {
    min-width: 64px;
    height: 30px;
    padding: 0 12px;
    margin-left: 0;
    border-radius: 6px;
    font-size: 13px;
}

.route-action-delete {
    margin-right: auto;
}

.route-list-identity {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 7px;
    min-width: 0;
}

.route-list-identity strong {
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #294968;
    font-weight: 600;
}

.route-type-badge {
    max-width: 100%;
    padding: 0 5px;
    border-radius: 4px;
    background: #eef4fb;
    color: #5b7699;
    font-size: 11px;
    line-height: 19px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.route-list-description {
    margin-top: 3px;
    color: #7b8999;
    font-size: 11px;
    line-height: 18px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.route-list-endpoint {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11px;
    line-height: 21px;
    color: #536579;
}



.station-route-table-wrap :deep(.el-table__cell),
.route-end-table-wrap :deep(.el-table__cell) {
    padding: 7px 0;
}

.station-route-table-wrap :deep(.el-table__header th),
.route-end-table-wrap :deep(.el-table__header th) {
    background: #f8fafd;
    color: #65778e;
    font-weight: 500;
}

.station-route-table-wrap.is-compact :deep(.el-table__cell) {
    padding: 4px 0;
}

.station-route-table-wrap.is-compact :deep(.cell) {
    padding-left: 4px;
    padding-right: 4px;
}

.route-list-compact-type {
    display: block;
    box-sizing: border-box;
}

@container route-form (max-width: 180px) {
    .route-field-grid {
        grid-template-columns: minmax(0, 1fr);
    }

    .station-route-description-control {
        grid-template-columns: minmax(0, 1fr);
        justify-items: start;
    }
}

@container route-form (min-width: 400px) {
    .route-object-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}

@container route-card (min-width: 400px) {
    .station-route-content {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
        grid-template-rows: minmax(0, 1fr);
    }

    .station-route-list-panel {
        border-right: 1px solid var(--sy-border);
    }

    .station-route-divider { display: none; }
}

@container route-end-card (min-width: 701px) {
    .route-end-content {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
        grid-template-rows: minmax(0, 1fr);
    }

    .route-end-table-wrap {
        border-right: 1px solid var(--sy-border);
    }

    .route-end-divider { display: none; }
}

@media (max-width: 768px) {
    .route-design-toolbar {
        align-items: flex-start;
        flex-direction: column;
    }

    .route-design-toolbar-left,
    .route-design-toolbar-right {
        width: 100%;
    }

    .route-design-toolbar-right {
        justify-content: flex-start;
        flex-wrap: wrap;
    }

    .route-design-display-toolbar {
        width: 100%;
    }

    .route-design-scheme-select {
        width: min(220px, 56vw);
    }

    .route-design-data-pane {
        padding: 8px;
        gap: 8px;
        overflow-x: auto;
    }

    .station-route-card,
    .route-end-card {
        min-width: 260px;
    }

    .route-end-table-wrap {
        min-height: 0;
    }

    .route-search-result-popover {
        left: 8px;
        bottom: 8px;
        width: calc(100% - 16px);
    }
}
</style>
