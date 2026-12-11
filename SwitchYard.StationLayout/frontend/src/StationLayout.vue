<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
    DEFAULT_BUFFER_STOP_DIRECTION,
    DEFAULT_BUFFER_STOP_TYPE,
    bufferStopDirectionOptions as baseBufferStopDirectionOptions,
    bufferStopTypeOptions as baseBufferStopTypeOptions,
} from "./assets/stationLayoutBufferStopStyles";
import { DEFAULT_SIGNAL_TYPE, normalizeSignalType, signalTypeMenuOptions, signalTypeOptions } from "./assets/stationLayoutSignalStyles";
import StationLayoutEditor from "./components/StationLayoutEditor.vue";
import StationLayoutEditToolbar from "./components/StationLayoutEditToolbar.vue";
import OsmHelperDialog from "./components/OsmHelperDialog.vue";
import CellPanelResizer from "./components/CellPanelResizer.vue";
import { createStationLayoutTranslator } from "./messages";
import { useProjectClipboard } from "./projectClipboard";
import { isStationLayoutArchive, parseStationLayoutJson, serializeStationLayoutJson, validateStationLayoutJson, remapStationLayoutIds } from "./layoutJson";
import {
    Download, Upload, Aim, ZoomIn, Search, Connection, Scissor,
    Share, SetUp, MapLocation,
    Pointer, EditPen,
    Minus, Location, Bell, Switch, Filter, Guide, Stopwatch, Platform,
    Grid, Magnet, Compass,
    RefreshLeft, RefreshRight, CopyDocument, DocumentAdd,
    CircleClose, Delete, ArrowDown
} from '@element-plus/icons-vue';

// Numeric editors commit on change; temporary empty values must not enter layout data.
function commitNumber(value, apply) {
    if (typeof value === "number" && Number.isFinite(value)) apply(value);
}

const DEFAULT_GRID_SPACING = 20;
const MAX_GRID_SPACING = 500;
const TEMP_CELL_ID_PREFIX = "TEMP_CELL_";
const BOUND_EQUIPMENT_KINDS = ["signal", "switch", "insulationJoint", "bufferStop"];
const crossPointLegendLabels = {
    0: "sharedEndpoint",
    1: "endpointOnTrack",
    2: "interiorCrossing",
    3: "nearEndpoint",
    4: "nearMiss",
    5: "unsharedEndpoint",
};
const props = defineProps({
    active: { type: Boolean, default: true },
    selectedInstanceId: {
        type: String,
        default: "",
    },
    clipboardOwner: { type: String, default: "" },
    stationSchemeId: {
        type: String,
        default: undefined,
    },
    gateway: {
        type: Object,
        required: true,
    },
    translate: {
        type: Function,
        default: null,
    },
    formatError: {
        type: Function,
        default: null,
    },
    readonly: {
        type: Boolean,
        default: false,
    },
});
const emit = defineEmits(['update:stationSchemeId']);
const fallbackTranslate = createStationLayoutTranslator("zh");
const t = (key, parameters) => props.translate?.(key, parameters) ?? fallbackTranslate(key, parameters);

function stringifyErrorValue(value, seen = new Set()) {
    if (typeof value === "string") return value.trim();
    if (value instanceof Error && value.message) return String(value.message).trim();
    if (!value || typeof value !== "object") return "";
    if (seen.has(value)) return "";
    seen.add(value);

    if (Array.isArray(value)) {
        for (const item of value) {
            const message = stringifyErrorValue(item, seen);
            if (message) return message;
        }
        return "";
    }

    for (const key of ["message", "detail", "title", "error", "errors", "data", "body", "payload", "response", "cause"]) {
        const message = stringifyErrorValue(value[key], seen);
        if (message) return message;
    }

    try {
        const serialized = JSON.stringify(value);
        return serialized && serialized !== "{}" ? serialized : "";
    } catch {
        return "";
    }
}

function defaultFormatError(error, fallback) {
    return stringifyErrorValue(error) || fallback;
}

function getHttpErrorMessage(error, fallback) {
    try {
        const customMessage = props.formatError?.(error, fallback);
        if (typeof customMessage === "string" && customMessage.trim()) {
            return customMessage.trim();
        }
    } catch (formatError) {
        console.warn("StationLayout formatError failed:", formatError);
    }
    return defaultFormatError(error, fallback);
}

function ensureWritable(options = {}) {
    if (!props.readonly && (!actualCoordinatePreview.value || options.allowPreview)) return true;
    if (options?.silent !== true) {
        ElMessage.warning(t(props.readonly ? "stationLayout.messages.readonly" : "stationLayout.coordinates.previewHint"));
    }
    return false;
}
const stationLayoutEditorRef = ref(null);
const stationLayoutPageRef = ref(null);
const stationLayoutEditorFrameRef = ref(null);
const signalDropdownRef = ref(null);
const extractDwgDialogVisible = ref(false);
const osmHelperVisible = ref(false);
const dwgFileInputRef = ref(null);
const importJsonFileInputRef = ref(null);
const selectedDwgFile = ref(null);
const dwgLayerName = ref("0");
const extractingDwg = ref(false);
const loadingData = ref(false);
const importingData = ref(false);
let layoutLoadVersion = 0;
let schemeListLoadVersion = 0;
let activationVersion = 0;
let activationRefreshPending = false;
let persistedLayout = null;
let unloadedLayout = null;
let pendingLoadedLayoutFit = false;
let loadedLayoutResizeObserver = null;
const savingData = ref(false);
let pendingLayoutSave = null;
const leaveDialogVisible = ref(false);
let resolveLeaveChoice = null;
let pendingLeave = null;
const editToolbarDensity = ref("compact");
const currentStationSchemeId = ref(props.stationSchemeId || "");
const loadingStationSchemes = ref(false);
const stationSchemeOptions = ref([]);
const unavailableStationSchemeId = ref('');
const stationSchemeManagerVisible = ref(false);
const stationSchemeManagerSaving = ref(false);
const stationSchemeDraft = ref(null);
const stationSchemeDraftInputRef = ref(null);
const stationSchemeManagerRows = computed(() => stationSchemeDraft.value
    ? [stationSchemeDraft.value, ...stationSchemeOptions.value]
    : stationSchemeOptions.value);
const editingStationSchemeOriginalId = ref("");
const editingStationSchemeForm = ref({ name: "" });
const layoutScaleX = ref(1);
const layoutScaleY = ref(1);
const coordinatePanelVisible = ref(false);
const focusedCoordinateNodeId = ref("");
const nodeCoordinateInputs = new Map();
let coordinateFocusVersion = 0;
let pendingNodeCoordinateFocus = null;
const actualCoordinatePreview = ref(false);
const layoutReadonly = computed(() => props.readonly || actualCoordinatePreview.value);
const canImportOsm = computed(() => props.active && !layoutReadonly.value && !!currentStationSchemeId.value
    && !!stationLayoutEditorRef.value && !loadingData.value && !savingData.value && !importingData.value);
watch([() => props.selectedInstanceId, currentStationSchemeId, canImportOsm], () => {
    osmHelperVisible.value = false;
}, { flush: 'sync' });
const showCrossPoints = computed({
    get: () => !actualCoordinatePreview.value && Boolean(stationLayoutEditorRef.value?.crossPointsVisible),
    set(visible) {
        if (!ensureWritable()) return;
        const editor = stationLayoutEditorRef.value;
        if (visible) editor?.markCrossPoint();
        else editor?.removeCrossPoint();
    },
});
const nodeCoordinateRows = computed(() => stationLayoutEditorRef.value?.nodeCoordinateRows || layoutSnapshot.value.nodes);
const calibratedNodeCount = computed(() => nodeCoordinateRows.value.filter(node =>
    typeof node.actualX === "number" && Number.isFinite(node.actualX)).length);
const showCurveArc = ref(true);
const showNodes = ref(true);
const showCellNames = ref(true);
const objectSearchVisible = ref(false);
const objectSearchInput = ref(null);
const searchObjectId = ref("");
const objectSearchMatches = ref([]);
const objectSearchError = ref("");
const showGrid = ref(true);
const gridSpacing = ref(DEFAULT_GRID_SPACING);
const layoutStyleDialogVisible = ref(false);
const bindingCorrectionDialogVisible = ref(false);
const bindingCorrectionTableRef = ref(null);
const bindingCorrectionPlan = ref(null);
const bindingCorrectionRows = ref([]);
const selectedBindingCorrectionRows = ref([]);
const layoutScaleXDisplay = computed(() => layoutScaleX.value.toFixed(2));
const layoutScaleYDisplay = computed(() => layoutScaleY.value.toFixed(2));

function toggleLayoutFreeZoom() {
    return stationLayoutEditorRef.value?.toggleFreeZoom?.(stationLayoutEditorFrameRef.value, (scaleX, scaleY) => {
        layoutScaleX.value = scaleX;
        layoutScaleY.value = scaleY;
    }) ?? false;
}

function fitFullLayout() {
    return stationLayoutEditorRef.value?.fitFullView?.(stationLayoutEditorFrameRef.value, scale => {
        layoutScaleX.value = scale;
        layoutScaleY.value = scale;
    }) ?? false;
}

function cancelLoadedLayoutFit() {
    pendingLoadedLayoutFit = false;
    loadedLayoutResizeObserver?.disconnect();
    loadedLayoutResizeObserver = null;
}

function tryFitLoadedLayout() {
    const viewport = stationLayoutEditorFrameRef.value;
    if (!pendingLoadedLayoutFit || !viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) return;
    if (fitFullLayout()) cancelLoadedLayoutFit();
}

function scheduleLoadedLayoutFit() {
    pendingLoadedLayoutFit = true;
    tryFitLoadedLayout();
    const viewport = stationLayoutEditorFrameRef.value;
    // A hidden tab has no usable viewport yet. Fit once when it becomes visible,
    // then disconnect so later resizing does not override the user's zoom.
    if (pendingLoadedLayoutFit && viewport && typeof ResizeObserver !== "undefined") {
        loadedLayoutResizeObserver = new ResizeObserver(tryFitLoadedLayout);
        loadedLayoutResizeObserver.observe(viewport);
    }
}

const selectedAnnotation = ref(null);
const selectedEquipment = ref(null);
const equipmentDrawerVisible = ref(false);
const equipmentForm = ref({});
const equipmentFormBaseline = ref({});
const equipmentSaving = ref(false);
const activeEditMode = ref(0);
const topologyGenerationMode = ref("auto");
const isSelectMode = computed(() => activeEditMode.value === 0);
const isEquipmentBatchMode = computed(() => Boolean(selectedEquipment.value?.batch));
let f4HoldPreviousEditMode = null;
const routeTesterVisible = ref(false);
const routeSearchLoading = ref(false);
const routeNodePickTarget = ref("");
const routeSearchForm = ref({
    startNodeId: "",
    endNodeId: "",
});
const routeSearchRoutes = ref([]);
const selectedRouteIndex = ref(-1);
const cellPanelVisible = ref(false);
const cellPanelRef = ref(null);
const cellPanelWidth = ref(null);
const cells = ref([]);
const cellLinksBeforeTopologyEdit = new Map();
const selectedCellId = ref("");
const selectedCellLinkId = ref("");
const cellLinkHighlightScope = ref("cell");
const cellLinkPickMode = ref(false);
const { entry: projectClipboard, write: writeProjectClipboard } = useProjectClipboard(
    () => props.selectedInstanceId, () => props.clipboardOwner, () => props.gateway,
);
const drawingLoaded = ref(false);
const clipboardVisible = ref(false);
const drawingToolsReady = computed(() => drawingLoaded.value && props.active && props.selectedInstanceId
    && currentStationSchemeId.value && !actualCoordinatePreview.value && !routeNodePickTarget.value && !cellLinkPickMode.value
    && !loadingData.value && !importingData.value && !savingData.value && !extractingDwg.value);
const canCopyElements = computed(() => !!(drawingToolsReady.value && stationLayoutEditorRef.value?.canCopySelection));
const canPasteElements = computed(() => !!(drawingToolsReady.value && !layoutReadonly.value && projectClipboard.value));

const canStartFineRotation = computed(() => !!(drawingToolsReady.value && !layoutReadonly.value
    && stationLayoutEditorRef.value?.canFineRotate));
const fineRotationAngle = ref(0);
const fineScalePercent = ref({ x: 100, y: 100 });
const fineRotationVisible = computed({
    get: () => !!stationLayoutEditorRef.value?.fineRotationActive,
    set(visible) {
        if (!visible) {
            cancelFineRotation();
        } else if (canStartFineRotation.value && !fineRotationVisible.value) {
            fineRotationAngle.value = 0;
            fineScalePercent.value = { x: 100, y: 100 };
            stationLayoutEditorRef.value.beginFineRotation();
        }
    },
});

function cancelFineRotation() {
    if (fineRotationVisible.value) stationLayoutEditorRef.value.cancelFineRotation();
}

function previewFineRotation(degrees) {
    if (!fineRotationVisible.value || !Number.isFinite(degrees)) return;
    fineRotationAngle.value = degrees;
    previewFineTransform();
}

function previewFineScale(axis, percent) {
    if (!fineRotationVisible.value || !Number.isFinite(percent)) return;
    fineScalePercent.value[axis] = percent;
    previewFineTransform();
}

function previewFineTransform() {
    const { x, y } = fineScalePercent.value;
    stationLayoutEditorRef.value.previewFineRotation(fineRotationAngle.value, x / 100, y / 100);
}

function formatFineScalePercent(percent) {
    return `${percent.toFixed(2)}%`;
}

function formatFineRotationAngle(degrees) {
    return `${degrees > 0 ? "+" : ""}${degrees.toFixed(2)}°`;
}

watch([() => props.selectedInstanceId, currentStationSchemeId, () => props.gateway], () => {
    drawingLoaded.value = false;
    clipboardVisible.value = false;
}, { flush: "sync" });
watch([drawingToolsReady, () => props.clipboardOwner, layoutReadonly, activeEditMode], () => {
    clipboardVisible.value = false;
    stationLayoutEditorRef.value?.cancelPaste?.();
    cancelFineRotation();
}, { flush: "sync" });

function copySelectedElements() {
    if (!canCopyElements.value) return;
    const payload = stationLayoutEditorRef.value.copySelectedElements();
    if (payload && writeProjectClipboard(payload)) ElMessage.success(t('stationLayout.clipboard.copied'));
}

function pasteFromProjectClipboard() {
    if (!canPasteElements.value) return;
    clipboardVisible.value = false;
    if (!isSelectMode.value) setSelectMode();
    stationLayoutEditorRef.value.beginPaste(projectClipboard.value);
}
const cellForm = ref(createEmptyCellForm());
const topologyRepairPending = ref(false);
const layoutSnapshot = ref({
    tracks: [],
    nodes: [],
    insulationJoints: [],
});
const currentLayoutNodeById = computed(() => new Map((layoutSnapshot.value.nodes || [])
    .map((node) => [String(node.id ?? "").trim(), node])));
const equipmentBindingNodeOptions = computed(() => [...currentLayoutNodeById.value]
    .filter(([id]) => id)
    .map(([id, node]) => ({ value: id, label: node.name ? `${id} (${node.name})` : id })));
const isEquipmentNodePositionLocked = computed(() =>
    BOUND_EQUIPMENT_KINDS.includes(equipmentForm.value.kind));
watch([() => equipmentForm.value.bindingNodeID, currentLayoutNodeById], () => {
    syncEquipmentFormPositionToBindingNode(equipmentForm.value);
});
const selectedRoute = computed(() => {
    if (selectedRouteIndex.value < 0) return null;
    return routeSearchRoutes.value[selectedRouteIndex.value] || null;
});
const highlightedRouteLinkIds = computed(() => selectedRoute.value?.linkIds || []);
const highlightedRouteNodeIds = computed(() => selectedRoute.value?.nodeIds || []);
const currentLayoutLinks = computed(() => layoutSnapshot.value.tracks || []);
const currentLayoutLinkById = computed(() => {
    const linkById = new Map();
    for (const link of currentLayoutLinks.value) {
        const id = String(link?.id ?? "").trim();
        if (id) linkById.set(id, link);
    }
    return linkById;
});
const stationLayoutEditorState = computed(() => cellPanelVisible.value ? "cell_editing" : "");
const cellFormLinkIds = computed(() => parseLinkIdList(cellForm.value.linkIDList));
const layoutEditorCells = computed(() => cells.value.map((cell) => {
    if (cell.id !== selectedCellId.value) return cell;

    const selectedCellIsNew = isCellPendingBackendId(cellForm.value) || isCellPendingBackendId(cell);
    const selectedCellName = String(cellForm.value.name || "").trim();
    return {
        ...cell,
        id: String(cell.id ?? cellForm.value.id ?? "").trim(),
        isNew: selectedCellIsNew,
        name: selectedCellName || (selectedCellIsNew ? "" : String(cell.id || "").trim()),
        linkIDList: normalizeLinkIdListString(cellForm.value.linkIDList) === normalizeLinkIdListString(cell.linkIDList)
            ? cell.linkIDList : normalizeLinkIdListString(cellForm.value.linkIDList),
    };
}));
const cellLinkMembershipCounts = computed(() => {
    const counts = {};
    for (const cell of cells.value) {
        const linkIDList = cell.id === selectedCellId.value
            ? cellForm.value.linkIDList
            : cell.linkIDList;
        for (const linkId of new Set(parseLinkIdList(linkIDList))) {
            counts[linkId] = (counts[linkId] || 0) + 1;
        }
    }
    return counts;
});
const highlightedCellLinkIds = computed(() => {
    if (!cellPanelVisible.value || selectedCellId.value === "") return [];
    const selectedLinkId = String(selectedCellLinkId.value || "").trim();
    return cellLinkHighlightScope.value === "link" && selectedLinkId
        ? [selectedLinkId]
        : cellFormLinkIds.value;
});
const highlightedEditorLinkIds = computed(() => {
    const ids = new Set();
    for (const id of highlightedRouteLinkIds.value) {
        const normalizedId = String(id ?? "").trim();
        if (normalizedId) ids.add(normalizedId);
    }
    for (const id of highlightedCellLinkIds.value) {
        const normalizedId = String(id ?? "").trim();
        if (normalizedId) ids.add(normalizedId);
    }
    return [...ids];
});
const bufferStopDirectionOptions = computed(() => baseBufferStopDirectionOptions.map(option => ({
    ...option,
    label: t(`stationLayout.bufferStop.directions.${option.value}`),
})));
const bufferStopTypeOptions = computed(() => baseBufferStopTypeOptions.map(option => ({
    ...option,
    label: t(`stationLayout.bufferStop.types.${option.value}`),
})));
function signalOptionLabel(option) {
    const match = String(option.value || '').match(/^(DepartureSignal|HomeSignal|ShuntingSignal|HumpSignal)(?:(\d+)Aspect)?(High|Low)?$/);
    if (!match) return option.label;
    return [
        t(`stationLayout.signal.types.${match[1]}`),
        match[2] ? t('stationLayout.signal.aspects', { count: match[2] }) : '',
        match[3] ? t(`stationLayout.signal.poles.${match[3]}`) : '',
    ].filter(Boolean).join(' ');
}
const equipmentSignalTypeOptions = computed(() => signalTypeOptions.map((option) => ({
    value: option.value,
    label: signalOptionLabel(option),
})));
const signalDirectionOptions = computed(() => ["w", "e", "s", "d"].map((value) => ({
    value,
    label: `${value} - ${t(`stationLayout.signal.directions.${value}`)}`,
})));
const insulationJointTypeOptions = computed(() => ["normal", "oversize"].map((value) => ({
    value,
    label: `${value} - ${t(`stationLayout.insulationJoint.types.${value}`)}`,
})));
const switchTypeOptions = computed(() => ["single", "slip", "diamond", "symmetric"].map((value) => ({
    value,
    label: `${value} - ${t(`stationLayout.switch.types.${value}`)}`,
})));
const selectedDrawingBufferStopDirection = ref(DEFAULT_BUFFER_STOP_DIRECTION);
const selectedDrawingBufferStopType = ref(DEFAULT_BUFFER_STOP_TYPE);
const selectedDrawingSignalType = ref(DEFAULT_SIGNAL_TYPE);
const activeDrawingObject = ref("l");
const drawingObjectCodes = new Set(["l", "n", "s", "w", "i", "r", "e", "p", "a"]);
const drawingSignalMenuGroups = computed(() => signalTypeMenuOptions.map((option) => {
    const children = Array.isArray(option.children) && option.children.length > 0
        ? option.children
        : [{ label: option.label, value: option.value }];

    return {
        label: signalOptionLabel(option),
        value: option.value,
        showLabel: children.length > 1,
        options: children.map((child) => ({
            label: signalOptionLabel(child),
            value: child.value,
        })),
    };
}));
const selectedDrawingSignalTypeLabel = computed(() => {
    const selectedValue = String(selectedDrawingSignalType.value || "");
    for (const group of drawingSignalMenuGroups.value) {
        const option = group.options.find((item) => item.value === selectedValue);
        if (option) return option.label;
    }
    return signalOptionLabel({ value: selectedValue, label: selectedValue || t("stationLayout.draw.signal") });
});
const selectedDrawingBufferStopTypeLabel = computed(() =>
    getOptionLabel(bufferStopTypeOptions.value, selectedDrawingBufferStopType.value, t("stationLayout.draw.buffer"))
);
const selectedDrawingBufferStopDirectionLabel = computed(() =>
    getOptionLabel(bufferStopDirectionOptions.value, selectedDrawingBufferStopDirection.value, "")
);
const drawingSignalButtonLabel = computed(() =>
    selectedDrawingSignalTypeLabel.value
);
const drawingBufferStopButtonLabel = computed(() =>
    `${t("stationLayout.draw.buffer")} ${selectedDrawingBufferStopTypeLabel.value}/${selectedDrawingBufferStopDirectionLabel.value}`
);

function getOptionLabel(options, value, fallback = "") {
    const selectedValue = String(value || "");
    return options.find((option) => option.value === selectedValue)?.label || selectedValue || fallback;
}

function getDrawingButtonType(drawingObj) {
    return !isSelectMode.value && activeDrawingObject.value === drawingObj ? "primary" : "default";
}

const annotationFontFamilyOptions = ["Arial", "Microsoft YaHei", "SimSun", "SimHei", "Times New Roman", "Consolas"];
const annotationFontWeightOptions = computed(() => [
    { label: t('stationLayout.editor.common.normal'), value: "normal" },
    { label: t('stationLayout.editor.common.bold'), value: "bold" },
]);
const annotationFontStyleOptions = computed(() => [
    { label: t('stationLayout.editor.common.normal'), value: "normal" },
    { label: t('stationLayout.editor.common.italic'), value: "italic" },
]);
const layoutTextStyleRows = computed(() => [
    { key: "switchName", label: t('stationLayout.editor.styles.switchName') },
    { key: "platformName", label: t('stationLayout.editor.styles.platformName') },
    { key: "signalName", label: t('stationLayout.editor.styles.signalName') },
    { key: "lineName", label: t('stationLayout.editor.styles.lineName') },
    { key: "cellName", label: t('stationLayout.editor.styles.cellName') },
]);
const defaultLayoutDisplayStyles = {
    switchName: { fontSize: 8, fontFamily: "Arial", fontWeight: "normal", fontStyle: "normal", color: "#ffffff" },
    platformName: { fontSize: 10, fontFamily: "Arial", fontWeight: "normal", fontStyle: "normal", color: "#ffffff" },
    signalName: { fontSize: 8, fontFamily: "Arial", fontWeight: "normal", fontStyle: "normal", color: "#ffffff" },
    lineName: { fontSize: 10, fontFamily: "Arial", fontWeight: "normal", fontStyle: "normal", color: "#ffffff" },
    cellName: { fontSize: 13, fontFamily: "Arial", fontWeight: "bold", fontStyle: "normal", color: "#ffd600" },
    track: { strokeWidth: 2, color: "#fefded" },
    curve: { strokeWidth: 4, color: "#ffb347" },
    platform: { strokeWidth: 1, color: "#87ceeb" },
    signal: { scale: 0.5 },
    switch: { strokeWidth: 5, color: "#00ffff" },
    node: { radius: 5, color: "#ffffff" },
};
const layoutDisplayStyles = ref(createDefaultLayoutDisplayStyles());
const linkArrowDirectionOptions = computed(() => [
    { label: t('stationLayout.editor.arrows.none'), value: "" },
    { label: t('stationLayout.editor.arrows.left'), value: "L" },
    { label: t('stationLayout.editor.arrows.right'), value: "R" },
    { label: t('stationLayout.editor.arrows.both'), value: "LR" },
]);
const linkArrowTypeOptions = computed(() => [
    { label: t('stationLayout.editor.arrows.none'), value: "" },
    { label: t('stationLayout.editor.arrows.passenger'), value: "P" },
    { label: t('stationLayout.editor.arrows.freight'), value: "F" },
    { label: t('stationLayout.editor.arrows.mixed'), value: "PF" },
    { label: t('stationLayout.editor.arrows.outbound'), value: "LO" },
    { label: t('stationLayout.editor.arrows.inbound'), value: "LI" },
    { label: t('stationLayout.editor.arrows.leftInRightOut'), value: "LIRO" },
    { label: t('stationLayout.editor.arrows.leftOutRightIn'), value: "LORI" },
    { label: t('stationLayout.editor.arrows.oversize'), value: "OF" },
]);
const equipmentKindLabels = computed(() => ({
    link: t('stationLayout.draw.line'),
    signal: t('stationLayout.draw.signal'),
    switch: t('stationLayout.draw.switch'),
    platform: t('stationLayout.draw.platform'),
    insulationJoint: t('stationLayout.draw.insulation'),
    bufferStop: t('stationLayout.draw.buffer'),
}));
const searchKindLabels = computed(() => ({
    ...equipmentKindLabels.value,
    node: t('stationLayout.draw.node'),
    curve: t('stationLayout.objectSearch.curve'),
    annotation: t('stationLayout.draw.annotation'),
    cell: t('stationLayout.panels.trackCircuits'),
}));
const clipboardKinds = {
    nodes: "node", tracks: "link", curves: "curve", signals: "signal", switches: "switch",
    insulationJoints: "insulationJoint", bufferStops: "bufferStop", platforms: "platform", annotations: "annotation",
};
const clipboardCounts = computed(() => Object.entries(clipboardKinds)
    .map(([collection, kind]) => ({
        kind, label: searchKindLabels.value[kind], count: projectClipboard.value?.elements[collection].length ?? 0,
    }))
    .filter(row => row.count > 0));

function clearObjectSearchResults() {
    objectSearchMatches.value = [];
    objectSearchError.value = "";
}

function openObjectSearch() {
    searchObjectId.value = "";
    clearObjectSearchResults();
    objectSearchVisible.value = true;
}

function searchObjectById() {
    clearObjectSearchResults();
    const id = String(searchObjectId.value ?? "").trim();
    if (!id) {
        objectSearchError.value = "required";
        return;
    }
    const matches = stationLayoutEditorRef.value?.findObjectsById(id) || [];
    if (matches.length === 0) objectSearchError.value = "notFound";
    else if (matches.length === 1) selectSearchResult(matches[0]);
    else objectSearchMatches.value = matches;
}

function selectSearchResult({ kind, id }) {
    const editor = stationLayoutEditorRef.value;
    if (!editor || loadingData.value || importingData.value || savingData.value) return;
    // A new selection refreshes the equipment panel. Commit any edited fields to
    // the local layout first, just as switching Cells commits the current form.
    if (JSON.stringify(equipmentForm.value) !== JSON.stringify(equipmentFormBaseline.value)
        && !applyEquipmentForm({ changedOnly: true })) return;
    if (kind === "cell" && !applyCellFormToSelected({ showWarning: true })) return;

    // Selecting a search result must not add a track to a Cell or pick a route endpoint.
    cellLinkPickMode.value = false;
    routeNodePickTarget.value = "";
    if (!editor.selectFoundObject(kind, id)) {
        clearObjectSearchResults();
        objectSearchError.value = "notFound";
        return;
    }
    if (!editor.hasUnfinishedDrawing()) setSelectMode();
    if (kind === "node") showNodes.value = true;
    if (kind === "curve") showCurveArc.value = true;
    if (kind === "cell") {
        selectCell(cells.value.find(cell => readStringField(cell, "id", "ID").trim() === String(id)));
        cellPanelVisible.value = true;
    }
    objectSearchVisible.value = false;
}

const equipmentDrawerTitle = computed(() => {
    if (!selectedEquipment.value) return t('stationLayout.panels.equipment');
    const label = equipmentKindLabels.value[selectedEquipment.value.kind] || t('stationLayout.equipment.generic');
    if (isEquipmentBatchMode.value) {
        return t('stationLayout.equipment.batch', { type: label, count: selectedEquipment.value.count || 0 });
    }
    return `${label} ${selectedEquipment.value.id || ""}`;
});

function setSelectMode() {
    activeEditMode.value = 0;
    stationLayoutEditorRef.value?.setEditMode(0);
}
function setDrawMode() {
    if (!ensureWritable()) {
        setSelectMode();
        return;
    }
    activeEditMode.value = 1;
    stationLayoutEditorRef.value?.setEditMode(1);
    stationLayoutEditorRef.value?.setDrawingObject(activeDrawingObject.value);
}
function handleEditModeChange(mode) {
    if (Number(mode) === 0) {
        setSelectMode();
    } else {
        routeNodePickTarget.value = "";
        setDrawMode();
    }
}

function isStationLayoutVisible() {
    const frame = stationLayoutEditorFrameRef.value;
    return Boolean(frame?.isConnected && frame.getClientRects().length > 0);
}

function isEditableShortcutTarget(target) {
    if (!(target instanceof HTMLElement)) return false;
    return Boolean(target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']"));
}

function isPlainF4Event(event) {
    return event.key === "F4" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

function handleStationLayoutKeydown(event) {
    if (fineRotationVisible.value) {
        if (event.key === "Escape") {
            event.preventDefault();
            cancelFineRotation();
        }
        return;
    }
    if (!isPlainF4Event(event) || leaveDialogVisible.value || osmHelperVisible.value || savingData.value) return;
    if (!isStationLayoutVisible() || isEditableShortcutTarget(event.target)) return;

    event.preventDefault();
    if (f4HoldPreviousEditMode != null) return;

    f4HoldPreviousEditMode = activeEditMode.value;
    if (activeEditMode.value === 1) {
        setSelectMode();
    }
}

function restoreF4HoldEditMode() {
    const previousEditMode = f4HoldPreviousEditMode;
    f4HoldPreviousEditMode = null;
    if (previousEditMode === 1) {
        setDrawMode();
    }
}

function handleStationLayoutKeyup(event) {
    if (event.key !== "F4" || f4HoldPreviousEditMode == null) return;

    event.preventDefault();
    restoreF4HoldEditMode();
}

function toggleRouteTester() {
    routeTesterVisible.value = !routeTesterVisible.value;
    if (!routeTesterVisible.value) {
        routeNodePickTarget.value = "";
        clearSelectedRoute();
    } else {
        setSelectMode();
    }
}

function setRouteNodePickTarget(target) {
    routeNodePickTarget.value = routeNodePickTarget.value === target ? "" : target;
    if (routeNodePickTarget.value) {
        setSelectMode();
    }
}

function handleRouteNodePick(payload) {
    const nodeId = String(payload?.nodeId ?? "").trim();
    const target = payload?.target || routeNodePickTarget.value;
    if (!nodeId) return;

    if (target === "start") {
        routeSearchForm.value.startNodeId = nodeId;
    } else if (target === "end") {
        routeSearchForm.value.endNodeId = nodeId;
    }

    routeNodePickTarget.value = "";
}

function clearSelectedRoute() {
    selectedRouteIndex.value = -1;
}

function selectStationRoute(row) {
    selectedRouteIndex.value = Number(row?.index ?? -1);
}

function clearRouteSearchResult() {
    routeSearchRoutes.value = [];
    clearSelectedRoute();
}

function handleCellLinksChange(updates) {
    const byID = new Map(updates.map((update) => [update.id, update.fields]));
    cells.value = cells.value.map((cell) => {
        const fields = byID.get(String(cell.id));
        return fields ? updateCellLinksFromTopology(cell, fields) : cell;
    });
    const selected = cells.value.find((cell) => cell.id === selectedCellId.value);
    if (selected && byID.has(String(selected.id))) {
        cellForm.value.linkIDList = normalizeLinkIdListString(selected.linkIDList ?? selected.LinkIDList);
        if (!parseLinkIdList(cellForm.value.linkIDList).includes(selectedCellLinkId.value)) selectedCellLinkId.value = "";
    }
}

function handleTopologyRebuilt(impact) {
    if (!impact?.requiresRepair) return;

    topologyRepairPending.value = true;
    refreshLayoutSnapshot();
    clearRouteSearchResult();
}

function showTopologyRepairReminderAfterSave() {
    if (!topologyRepairPending.value) return;

    topologyRepairPending.value = false;
    ElMessage.warning({
        message: t('stationLayout.editor.topology.recheck'),
        duration: 8000,
        showClose: true,
    });
}

function createEmptyCellForm() {
    return {
        instanceID: props.selectedInstanceId || "",
        stationSchemeID: currentStationSchemeId.value || "",
        id: "",
        isNew: false,
        name: "",
        linkIDList: "",
    };
}

function readStringField(source, ...keys) {
    for (const key of keys) {
        const value = source?.[key];
        if (value != null) return String(value);
    }
    return "";
}

function parseLinkIdList(value) {
    if (Array.isArray(value)) {
        return value
            .map((id) => String(id ?? "").trim())
            .filter((id) => id !== "");
    }

    return String(value ?? "")
        .split(/[\s,，;；]+/)
        .map((id) => id.trim())
        .filter((id) => id !== "");
}

function normalizeLinkIdListString(value) {
    return [...new Set(parseLinkIdList(value))].join(",");
}

function cellLinkSetKey(linkIds) {
    return JSON.stringify([...new Set(parseLinkIdList(linkIds))].sort());
}

function updateCellLinksFromTopology(cell, fields) {
    const updated = { ...cell };
    delete updated.linkIDList;
    delete updated.LinkIDList;
    Object.assign(updated, fields);
    const previousKey = cellLinkSetKey(cell.linkIDList ?? cell.LinkIDList);
    const nextKey = cellLinkSetKey(updated.linkIDList ?? updated.LinkIDList);
    // The canvas keeps its Link references valid before auto-generation compares compositions.
    const originalKey = cellLinksBeforeTopologyEdit.get(cell.id);
    if (originalKey === nextKey) {
        cellLinksBeforeTopologyEdit.delete(cell.id);
    } else if (originalKey === undefined && previousKey !== nextKey) {
        cellLinksBeforeTopologyEdit.set(cell.id, previousKey);
    }
    return updated;
}

function compareNaturalId(a, b) {
    return String(a ?? "").localeCompare(String(b ?? ""), undefined, {
        numeric: true,
        sensitivity: "base",
    });
}

function isTemporaryCellId(id) {
    return String(id ?? "").trim().startsWith(TEMP_CELL_ID_PREFIX);
}

function isCellPendingBackendId(cell) {
    return Boolean(cell?.isNew || cell?.IsNew) || isTemporaryCellId(cell?.id ?? cell?.ID);
}

function generateTemporaryCellId(reservedIds = new Set()) {
    const existingIds = new Set(cells.value.map((cell) => cell.id));
    for (const id of reservedIds) {
        existingIds.add(id);
    }

    let index = 1;
    let candidate = `${TEMP_CELL_ID_PREFIX}${index}`;
    while (existingIds.has(candidate)) {
        index++;
        candidate = `${TEMP_CELL_ID_PREFIX}${index}`;
    }
    return candidate;
}

function getCellDisplayId(cell) {
    const id = String(cell?.id ?? cell?.ID ?? "").trim();
    return !id || isCellPendingBackendId(cell) ? t('stationLayout.editor.cells.idPending') : id;
}

function normalizeCell(cell, reservedIds = new Set()) {
    let id = readStringField(cell, "id", "ID").trim();
    const name = readStringField(cell, "name", "Name").trim();
    const isNew = Boolean(cell?.isNew || cell?.IsNew) || isTemporaryCellId(id) || !id;
    if (!id) {
        id = generateTemporaryCellId(reservedIds);
    }

    return {
        ...cell,
        instanceID: readStringField(cell, "instanceID", "InstanceID").trim() || props.selectedInstanceId || "",
        stationSchemeID: readStringField(cell, "stationSchemeID", "StationSchemeID").trim() || currentStationSchemeId.value || "",
        id,
        isNew,
        name: name || (isNew ? "" : id),
        linkIDList: normalizeLinkIdListString(readStringField(cell, "linkIDList", "LinkIDList")),
    };
}

function normalizeCells(cellList) {
    if (!Array.isArray(cellList)) return [];

    const seenIds = new Set();
    const normalizedCells = [];
    for (const sourceCell of cellList) {
        const cell = normalizeCell(sourceCell, seenIds);
        if (!cell.id || seenIds.has(cell.id)) continue;
        seenIds.add(cell.id);
        normalizedCells.push(cell);
    }

    return normalizedCells.sort((left, right) => compareNaturalId(left.id, right.id));
}

function resetCells() {
    cellLinksBeforeTopologyEdit.clear();
    cells.value = [];
    selectedCellId.value = "";
    selectedCellLinkId.value = "";
    cellLinkHighlightScope.value = "cell";
    cellLinkPickMode.value = false;
    cellForm.value = createEmptyCellForm();
}

function setCellsFromLayout(jsonObj) {
    setLayoutCells(isStationLayoutArchive(jsonObj)
        ? JSON.parse(JSON.stringify(jsonObj.cells || []))
        : normalizeCells(jsonObj?.cells || []));
}

function setLayoutCells(nextCells) {
    cellLinksBeforeTopologyEdit.clear();
    cells.value = nextCells;
    const nextSelectedCell = cells.value.find((cell) => cell.id === selectedCellId.value) || cells.value[0] || null;
    if (nextSelectedCell) {
        selectCell(nextSelectedCell);
    } else {
        selectedCellId.value = "";
        selectedCellLinkId.value = "";
        cellLinkHighlightScope.value = "cell";
        cellForm.value = createEmptyCellForm();
    }
}

function buildCellForm(cell) {
    return {
        instanceID: cell?.instanceID || props.selectedInstanceId || "",
        stationSchemeID: cell?.stationSchemeID || currentStationSchemeId.value || "",
        id: cell?.id ?? "",
        isNew: isCellPendingBackendId(cell),
        name: cell?.name ?? (isCellPendingBackendId(cell) ? "" : cell?.id) ?? "",
        linkIDList: normalizeLinkIdListString(cell?.linkIDList),
    };
}

function selectCell(cell) {
    if (!cell) return;
    selectedCellId.value = cell.id;
    cellForm.value = buildCellForm(cell);
    const linkIds = parseLinkIdList(cellForm.value.linkIDList);
    selectedCellLinkId.value = linkIds[0] || "";
    cellLinkHighlightScope.value = "cell";
}

function selectCellRow(row) {
    applyCellFormToSelected();
    selectCell(row);
}

function handleCellNameClick(cellName) {
    if (!cellName?.id) return;
    if (!applyCellFormToSelected({ showWarning: true })) return;

    const cell = cells.value.find((item) => item.id === cellName.id);
    if (!cell) return;

    selectCell(cell);
    if (!cellPanelVisible.value) {
        cellPanelVisible.value = true;
        refreshLayoutSnapshot();
    }
}

function handleCellRename(payload) {
    if (!ensureWritable() || loadingData.value || savingData.value) return;
    const id = String(payload?.id ?? "").trim();
    if (!id || typeof payload?.name !== "string" || !cells.value.some((cell) => cell.id === id)) return;
    if (!applyCellFormToSelected({ showWarning: true })) return;

    const index = cells.value.findIndex((cell) => cell.id === id);
    if (index < 0) return;
    const renamedCell = normalizeCell({ ...cells.value[index], name: payload.name });
    cells.value[index] = renamedCell;
    if (selectedCellId.value === id) {
        cellForm.value = buildCellForm(renamedCell);
    }
}

function getCellLinkCount(cell) {
    return parseLinkIdList(cell?.linkIDList).length;
}

function applyCellFormToSelected(options = {}) {
    if (props.readonly) return true;
    const previousId = selectedCellId.value;
    if (!previousId) return true;

    const original = cells.value.find((cell) => cell.id === previousId);
    if (original && JSON.stringify(cellForm.value) === JSON.stringify(buildCellForm(original))) return true;

    const nextCell = normalizeCell({ ...original, ...cellForm.value });
    if (!nextCell.id) {
        if (options.showWarning) ElMessage.warning(t('stationLayout.editor.cells.idRequired'));
        return false;
    }

    const duplicated = cells.value.some((cell) => cell.id === nextCell.id && cell.id !== previousId);
    if (duplicated) {
        if (options.showWarning) ElMessage.warning(t('stationLayout.editor.cells.idExists', { id: nextCell.id }));
        return false;
    }

    const index = cells.value.findIndex((cell) => cell.id === previousId);
    if (index < 0) return false;

    cells.value[index] = nextCell;
    selectedCellId.value = nextCell.id;
    cellForm.value = buildCellForm(nextCell);
    return true;
}

function buildCellsForJson(options = {}) {
    applyCellFormToSelected();
    return cells.value.map((cell) => {
        const result = {
            ...cell,
            instanceID: props.selectedInstanceId || "",
            stationSchemeID: currentStationSchemeId.value || "",
            id: !options.forFile && !options.forSave && isCellPendingBackendId(cell) ? "" : cell.id,
        };
        if (!options.forFile && isCellPendingBackendId(cell)) {
            delete result.isNew;
            delete result.IsNew;
        }
        return result;
    });
}

function createCell() {
    if (!ensureWritable()) return;
    if (!applyCellFormToSelected({ showWarning: true })) return;
    const id = generateTemporaryCellId();
    const cell = {
        instanceID: props.selectedInstanceId || "",
        stationSchemeID: currentStationSchemeId.value || "",
        id,
        isNew: true,
        name: `Cell ${cells.value.length + 1}`,
        linkIDList: "",
    };
    cells.value = [...cells.value, cell];
    selectCell(cell);
}

async function deleteSelectedCell() {
    if (!ensureWritable()) return;
    if (!selectedCellId.value) return;
    const selectedCell = cells.value.find((cell) => cell.id === selectedCellId.value);
    const cellLabel = selectedCell?.name || getCellDisplayId(selectedCell);

    try {
        await ElMessageBox.confirm(
            t('stationLayout.editor.cells.deleteConfirm', { name: cellLabel }),
            t('stationLayout.editor.cells.deleteTitle'),
            {
                confirmButtonText: t('stationLayout.editor.common.delete'),
                cancelButtonText: t('stationLayout.editor.common.cancel'),
                type: "warning",
            }
        );
    } catch (err) {
        return;
    }

    cellLinksBeforeTopologyEdit.delete(selectedCellId.value);
    cells.value = cells.value.filter((cell) => cell.id !== selectedCellId.value);
    const nextCell = cells.value[0] || null;
    if (nextCell) {
        selectCell(nextCell);
    } else {
        selectedCellId.value = "";
        selectedCellLinkId.value = "";
        cellLinkHighlightScope.value = "cell";
        cellForm.value = createEmptyCellForm();
    }
}

function setCellFormLinkIds(linkIds) {
    if (!ensureWritable()) return;
    const normalizedLinkIds = [...new Set(linkIds.map((id) => String(id ?? "").trim()).filter((id) => id !== ""))];
    cellForm.value.linkIDList = normalizedLinkIds.join(",");
    cellLinkHighlightScope.value = "cell";
    if (selectedCellLinkId.value && !normalizedLinkIds.includes(selectedCellLinkId.value)) {
        selectedCellLinkId.value = normalizedLinkIds[0] || "";
    }
    if (!selectedCellLinkId.value) {
        selectedCellLinkId.value = normalizedLinkIds[0] || "";
    }
    applyCellFormToSelected();
}

function addLinkToCell(linkId) {
    if (!ensureWritable()) return;
    if (!selectedCellId.value) {
        ElMessage.warning(t('stationLayout.editor.cells.selectFirst'));
        return;
    }

    const normalizedLinkId = String(linkId ?? "").trim();
    if (!normalizedLinkId) return;

    const linkIds = parseLinkIdList(cellForm.value.linkIDList);
    if (linkIds.includes(normalizedLinkId)) {
        selectedCellLinkId.value = normalizedLinkId;
        cellLinkHighlightScope.value = "link";
        ElMessage.info(t('stationLayout.editor.cells.linkExists', { id: normalizedLinkId }));
        return;
    }

    setCellFormLinkIds([...linkIds, normalizedLinkId]);
    selectedCellLinkId.value = normalizedLinkId;
    cellLinkHighlightScope.value = "link";
    ElMessage.success(t('stationLayout.editor.cells.linkAdded', { id: normalizedLinkId }));
}

function removeSelectedCellLink() {
    if (!ensureWritable()) return;
    const removingLinkId = String(selectedCellLinkId.value || "").trim();
    if (!removingLinkId) return;

    setCellFormLinkIds(parseLinkIdList(cellForm.value.linkIDList).filter((id) => id !== removingLinkId));
    cellLinkHighlightScope.value = "cell";
}

function clearCellLinks() {
    if (!ensureWritable()) return;
    setCellFormLinkIds([]);
    cellLinkHighlightScope.value = "cell";
}

function handleCellLinkTabClick() {
    refreshLayoutSnapshot();
    cellLinkHighlightScope.value = "link";
}

function toggleCellLinkPickMode() {
    if (!ensureWritable()) return;
    if (!selectedCellId.value) {
        ElMessage.warning(t('stationLayout.editor.cells.selectFirst'));
        return;
    }

    cellLinkPickMode.value = !cellLinkPickMode.value;
    if (cellLinkPickMode.value) {
        setSelectMode();
    }
}

function toggleCellPanel() {
    cellPanelVisible.value = !cellPanelVisible.value;
    if (cellPanelVisible.value) {
        refreshLayoutSnapshot();
        if (!selectedCellId.value && cells.value.length > 0) {
            selectCell(cells.value[0]);
        }
    } else {
        cellLinkPickMode.value = false;
        selectedCellLinkId.value = "";
        cellLinkHighlightScope.value = "cell";
    }
}

function openCoordinatePanel() {
    coordinatePanelVisible.value = true;
    refreshLayoutSnapshot();
    cellPanelVisible.value = false;
    cellLinkPickMode.value = false;
    equipmentDrawerVisible.value = false;
    routeTesterVisible.value = false;
}

function toggleCoordinatePanel() {
    coordinateFocusVersion += 1;
    if (coordinatePanelVisible.value) {
        coordinatePanelVisible.value = false;
    } else {
        openCoordinatePanel();
    }
}

function setNodeCoordinateInputRef(nodeId, input) {
    const key = String(nodeId);
    if (input) {
        nodeCoordinateInputs.set(key, input);
        // Element Plus may mount table cells after the panel's first render.
        if (pendingNodeCoordinateFocus?.key === key) void focusPendingNodeCoordinateInput(pendingNodeCoordinateFocus);
    } else {
        nodeCoordinateInputs.delete(key);
    }
}

async function focusNodeActualX(nodeId) {
    if (!coordinatePanelVisible.value || loadingData.value || savingData.value || importingData.value || cellLinkPickMode.value) return;
    const key = String(nodeId ?? "").trim();
    const row = nodeCoordinateRows.value.find(node => String(node.id) === key);
    if (!row) return;
    const request = { key, focusVersion: ++coordinateFocusVersion, loadVersion: layoutLoadVersion };
    pendingNodeCoordinateFocus = request;
    focusedCoordinateNodeId.value = row.id;
    await focusPendingNodeCoordinateInput(request);
}

async function focusPendingNodeCoordinateInput(request) {
    await nextTick();
    if (pendingNodeCoordinateFocus !== request) return;
    if (!coordinatePanelVisible.value || request.focusVersion !== coordinateFocusVersion || request.loadVersion !== layoutLoadVersion) {
        pendingNodeCoordinateFocus = null;
        return;
    }
    const input = nodeCoordinateInputs.get(request.key)?.$el?.querySelector("input");
    if (!input) return;
    pendingNodeCoordinateFocus = null;
    input.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (input.disabled) return;
    input.focus({ preventScroll: true });
    input.select();
}

function updateNodeActualX(nodeId, value) {
    if (!ensureWritable({ allowPreview: true }) || loadingData.value || savingData.value || importingData.value) return;
    const actualX = value == null || value === "" ? null : value;
    if (actualX !== null && (typeof actualX !== "number" || !Number.isFinite(actualX))) {
        ElMessage.warning(t("stationLayout.coordinates.invalid"));
        return;
    }
    stationLayoutEditorRef.value?.updateNodeActualX?.(nodeId, actualX);
    refreshLayoutSnapshot();
}

async function toggleActualCoordinatePreview() {
    if (!currentStationSchemeId.value || loadingData.value || savingData.value || importingData.value) return;
    setSelectMode();
    cellLinkPickMode.value = false;
    actualCoordinatePreview.value = !actualCoordinatePreview.value;
    await nextTick();
    fitFullLayout();
}

function snapshotText(value) {
    return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function normalizeSnapshotTrack(track) {
    return {
        ...track,
        id: snapshotText(track?.id ?? track?.ID),
        name: snapshotText(track?.name ?? track?.Name),
        fromNodeID: snapshotText(track?.fromNodeID ?? track?.FromNodeID),
        toNodeID: snapshotText(track?.toNodeID ?? track?.ToNodeID),
    };
}

function normalizeSnapshotInsulationJoint(insulationJoint) {
    return {
        ...insulationJoint,
        id: snapshotText(insulationJoint?.id ?? insulationJoint?.ID),
        bindingNodeID: snapshotText(insulationJoint?.bindingNodeID ?? insulationJoint?.BindingNodeID),
    };
}

function setLayoutSnapshotFromJson(jsonObj) {
    layoutSnapshot.value = {
        tracks: Array.isArray(jsonObj?.tracks) ? jsonObj.tracks.map(normalizeSnapshotTrack) : [],
        nodes: Array.isArray(jsonObj?.nodes) ? jsonObj.nodes.map((node) => ({ ...node })) : [],
        insulationJoints: Array.isArray(jsonObj?.insulationJoints)
            ? jsonObj.insulationJoints.map(normalizeSnapshotInsulationJoint)
            : [],
    };
}

function refreshLayoutSnapshot() {
    const dataStr = stationLayoutEditorRef.value?.buildJsonData?.();
    if (!dataStr) return;

    try {
        setLayoutSnapshotFromJson(JSON.parse(dataStr));
    } catch (err) {
        console.error("Failed to refresh station layout snapshot:", err);
    }
}

function pruneCellLinksToExistingTracks() {
    const existingLinkIds = new Set(currentLayoutLinks.value.map((link) => link.id).filter(Boolean));
    if (existingLinkIds.size === 0) return;

    const updates = [];
    for (const cell of cells.value) {
        const linkIds = parseLinkIdList(cell.linkIDList ?? cell.LinkIDList);
        const remainingIds = linkIds.filter((id) => existingLinkIds.has(id));
        if (remainingIds.length !== linkIds.length) {
            updates.push({ id: String(cell.id), fields: { linkIDList: remainingIds.join(",") } });
        }
    }
    if (updates.length > 0) handleCellLinksChange(updates);
}

function updateCellLinkReferences(previousId, nextId) {
    const oldId = String(previousId ?? "").trim();
    const newId = String(nextId ?? "").trim();
    if (!oldId || !newId || oldId === newId) return;

    cells.value = cells.value.map((cell) => ({
        ...cell,
        linkIDList: parseLinkIdList(cell.linkIDList)
            .map((id) => id === oldId ? newId : id)
            .join(","),
    }));
    if (selectedCellLinkId.value === oldId) {
        selectedCellLinkId.value = newId;
    }
    if (selectedCellId.value) {
        const selectedCell = cells.value.find((cell) => cell.id === selectedCellId.value);
        if (selectedCell) cellForm.value = buildCellForm(selectedCell);
    }
}

function getLinkLabel(linkId) {
    const normalizedLinkId = String(linkId ?? "").trim();
    const link = currentLayoutLinkById.value.get(normalizedLinkId);
    if (link?.name) return `${link.name} (${normalizedLinkId})`;
    return `Link ${normalizedLinkId}`;
}

function getLinkEndpointSummary(linkId) {
    const link = currentLayoutLinkById.value.get(String(linkId ?? "").trim());
    if (!link) return t('stationLayout.editor.cells.linkNotFound');
    const fromNode = link.fromNodeID || "-";
    const toNode = link.toNodeID || "-";
    return `${fromNode} -> ${toNode}`;
}

function buildCellComponentsFromCurrentLayout() {
    refreshLayoutSnapshot();
    const tracks = currentLayoutLinks.value.filter((link) => link.id);
    const insulatedNodeIds = new Set(
        (layoutSnapshot.value.insulationJoints || [])
            .map((ij) => String(ij.bindingNodeID || "").trim())
            .filter((id) => id !== "")
    );
    const linkIdsByNodeId = new Map();
    const adjacency = new Map(tracks.map((link) => [link.id, new Set()]));

    for (const link of tracks) {
        for (const nodeId of [link.fromNodeID, link.toNodeID]) {
            const normalizedNodeId = String(nodeId || "").trim();
            if (!normalizedNodeId) continue;
            if (!linkIdsByNodeId.has(normalizedNodeId)) {
                linkIdsByNodeId.set(normalizedNodeId, []);
            }
            linkIdsByNodeId.get(normalizedNodeId).push(link.id);
        }
    }

    for (const [nodeId, linkIds] of linkIdsByNodeId.entries()) {
        if (insulatedNodeIds.has(nodeId)) continue;
        for (const linkId of linkIds) {
            const adjacentLinks = adjacency.get(linkId);
            for (const adjacentLinkId of linkIds) {
                if (adjacentLinkId !== linkId) adjacentLinks.add(adjacentLinkId);
            }
        }
    }

    const visited = new Set();
    const components = [];
    for (const link of [...tracks].sort((left, right) => compareNaturalId(left.id, right.id))) {
        if (visited.has(link.id)) continue;

        const queue = [link.id];
        const component = [];
        visited.add(link.id);
        while (queue.length > 0) {
            const currentLinkId = queue.shift();
            component.push(currentLinkId);
            for (const adjacentLinkId of adjacency.get(currentLinkId) || []) {
                if (visited.has(adjacentLinkId)) continue;
                visited.add(adjacentLinkId);
                queue.push(adjacentLinkId);
            }
        }
        components.push(component.sort(compareNaturalId));
    }

    return components;
}

async function autoGenerateCells() {
    if (!ensureWritable() || loadingData.value || savingData.value || importingData.value) return;
    const components = buildCellComponentsFromCurrentLayout();
    if (components.length === 0) {
        ElMessage.warning(t('stationLayout.editor.cells.noLinks'));
        return;
    }

    const existingCells = cells.value;
    const selectedId = selectedCellId.value;
    const remainingComponents = new Map(components.map((linkIds) => [cellLinkSetKey(linkIds), linkIds]));
    const retainedIndexes = [];
    for (const [index, cell] of existingCells.entries()) {
        const linkIds = cell.id === selectedId ? cellForm.value.linkIDList : (cell.linkIDList ?? cell.LinkIDList);
        const key = cellLinkSetKey(linkIds);
        const previousKey = cellLinksBeforeTopologyEdit.get(cell.id) ?? key;
        if (previousKey === key && remainingComponents.delete(key)) retainedIndexes.push(index);
    }
    const counts = {
        retained: retainedIndexes.length,
        created: remainingComponents.size,
        removed: existingCells.length - retainedIndexes.length,
    };
    if (counts.removed > 0) {
        const loadVersion = layoutLoadVersion;
        const draftBeforeConfirmation = layoutDraftFingerprint();
        const cellFormBeforeConfirmation = JSON.stringify(cellForm.value);
        try {
            await ElMessageBox.confirm(
                t('stationLayout.editor.cells.overwriteConfirm', counts),
                t('stationLayout.editor.cells.generateTitle'),
                {
                    confirmButtonText: t('stationLayout.editor.common.generate'),
                    cancelButtonText: t('stationLayout.editor.common.cancel'),
                    type: "warning",
                }
            );
        } catch (err) {
            return;
        }
        if (loadVersion !== layoutLoadVersion || existingCells !== cells.value || layoutReadonly.value
            || loadingData.value || savingData.value || importingData.value
            || selectedCellId.value !== selectedId || cellFormBeforeConfirmation !== JSON.stringify(cellForm.value)
            || draftBeforeConfirmation !== layoutDraftFingerprint()) return;
    }

    if (!applyCellFormToSelected({ showWarning: true })) return;
    if (counts.created > 0 || counts.removed > 0) {
        const retainedCells = retainedIndexes.map((index) => existingCells[index]);
        const generatedIds = new Set();
        const retainedNames = new Set(retainedCells.map((cell) => cell.name));
        let number = 1;
        const newCells = [...remainingComponents.values()].map((linkIds) => {
            const id = generateTemporaryCellId(generatedIds);
            generatedIds.add(id);
            while (retainedNames.has(`Cell ${number}`)) number++;
            return {
                instanceID: props.selectedInstanceId || "",
                stationSchemeID: currentStationSchemeId.value || "",
                id,
                isNew: true,
                name: `Cell ${number++}`,
                linkIDList: linkIds.join(","),
            };
        });
        setLayoutCells([...retainedCells, ...newCells]);
    }
    cellPanelVisible.value = true;
    ElMessage.success(t('stationLayout.editor.cells.generated', counts));
}

async function saveCellForm() {
    if (!ensureWritable()) return;
    if (!applyCellFormToSelected({ showWarning: true })) return;

    await saveData({
        silent: true,
        successMessage: t('stationLayout.editor.cells.saved'),
        failurePrefix: t('stationLayout.editor.cells.saveFailed'),
    });
}

function normalizeRouteIdList(route, keys) {
    for (const key of keys) {
        const value = route?.[key];
        if (Array.isArray(value)) {
            return value.map((id) => String(id)).filter((id) => id !== "");
        }
    }
    return [];
}

function normalizeSearchRoute(route, index) {
    const nodeIds = normalizeRouteIdList(route, ["nodeIds", "nodeIDs", "NodeIds", "NodeIDs"]);
    const linkIds = normalizeRouteIdList(route, ["linkIds", "linkIDs", "LinkIds", "LinkIDs"]);
    const cellIds = normalizeRouteIdList(route, ["cellIds", "cellIDs", "CellIds", "CellIDs"]);
    return {
        ...route,
        index,
        direction: String(route?.direction ?? route?.Direction ?? ""),
        nodeIds,
        linkIds,
        cellIds,
    };
}

function getRouteDirectionLabel(direction) {
    if (direction === "LeftToRight") return t('stationLayout.editor.routes.leftToRight');
    if (direction === "RightToLeft") return t('stationLayout.editor.routes.rightToLeft');
    return direction || "-";
}

function getRouteSummary(route) {
    if (!route) return "";
    return route.nodeIds.length > 0
        ? route.nodeIds.join(" -> ")
        : `${route.linkIds.length} links`;
}

async function searchStationRoutes() {
    if (!props.selectedInstanceId) {
        ElMessage.warning(t('stationLayout.placeholders.selectInstance'));
        return;
    }

    const startNodeId = String(routeSearchForm.value.startNodeId || "").trim();
    const endNodeId = String(routeSearchForm.value.endNodeId || "").trim();
    if (!startNodeId || !endNodeId) {
        ElMessage.warning(t('stationLayout.editor.routes.endpointsRequired'));
        return;
    }
    routeSearchLoading.value = true;
    try {
        const response = await props.gateway.searchRoutes({
            instanceId: props.selectedInstanceId,
            stationSchemeId: currentStationSchemeId.value,
            startNodeId,
            endNodeId,
        });
        const routes = Array.isArray(response?.routes)
            ? response.routes
            : Array.isArray(response?.Routes)
                ? response.Routes
                : [];
        routeSearchRoutes.value = routes.map((route, index) => normalizeSearchRoute(route, index));
        selectedRouteIndex.value = routeSearchRoutes.value.length > 0 ? 0 : -1;
        ElMessage.success(t('stationLayout.editor.routes.found', { count: routeSearchRoutes.value.length }));
    } catch (err) {
        routeSearchRoutes.value = [];
        selectedRouteIndex.value = -1;
        ElMessage.error(getHttpErrorMessage(err, t('stationLayout.editor.routes.searchFailed')));
    } finally {
        routeSearchLoading.value = false;
    }
}
function createDefaultLayoutDisplayStyles() {
    return JSON.parse(JSON.stringify(defaultLayoutDisplayStyles));
}
function normalizeLayoutDisplayStyles(styles) {
    const source = styles && typeof styles === "object" && !Array.isArray(styles) ? styles : {};
    const normalized = { ...createDefaultLayoutDisplayStyles(), ...source };
    for (const row of layoutTextStyleRows.value) {
        if (source[row.key] && typeof source[row.key] === "object" && !Array.isArray(source[row.key])) {
            normalized[row.key] = { ...defaultLayoutDisplayStyles[row.key], ...source[row.key] };
        } else {
            normalized[row.key] = { ...defaultLayoutDisplayStyles[row.key] };
        }
    }

    for (const key of ["track", "curve", "platform", "signal", "switch", "node"]) {
        if (source[key] && typeof source[key] === "object" && !Array.isArray(source[key])) {
            normalized[key] = { ...defaultLayoutDisplayStyles[key], ...source[key] };
        } else {
            normalized[key] = { ...defaultLayoutDisplayStyles[key] };
        }
    }

    return normalized;
}
function applyLayoutDisplayStyles(styles) {
    layoutDisplayStyles.value = normalizeLayoutDisplayStyles(styles);
}
function normalizeGridSpacingValue(value) {
    const spacing = Number(value);
    if (!Number.isFinite(spacing) || spacing <= 0) return DEFAULT_GRID_SPACING;
    return Math.min(MAX_GRID_SPACING, Math.max(1, spacing));
}
function normalizeGridOriginValue(value) {
    const origin = Number(value);
    return Number.isFinite(origin) ? origin : 0;
}
function normalizeLayoutGridSettings(settings) {
    const source = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {};
    const rawShowGrid = source.showGrid ?? source.ShowGrid;
    return {
        showGrid: rawShowGrid == null ? true : rawShowGrid !== false,
        spacing: normalizeGridSpacingValue(source.spacing ?? source.Spacing ?? source.gridSpacing ?? source.GridSpacing),
        originX: normalizeGridOriginValue(source.originX ?? source.OriginX),
        originY: normalizeGridOriginValue(source.originY ?? source.OriginY),
    };
}
function buildCurrentLayoutGridSettings(settings) {
    const normalized = normalizeLayoutGridSettings(settings);
    return {
        ...normalized,
        ...settings,
        showGrid: normalized.showGrid === showGrid.value && settings?.showGrid !== undefined
            ? settings.showGrid : showGrid.value !== false,
        spacing: normalized.spacing === gridSpacing.value && settings?.spacing !== undefined
            ? settings.spacing : normalizeGridSpacingValue(gridSpacing.value),
    };
}
function applyLayoutGridSettings(settings) {
    const normalized = normalizeLayoutGridSettings(settings);
    showGrid.value = normalized.showGrid;
    gridSpacing.value = normalized.spacing;
    return normalized;
}
function resetLayoutGridSettings() {
    applyLayoutGridSettings();
}
function buildLayoutJsonWithDisplayStyles(dataStr, options = {}) {
    const jsonObj = JSON.parse(dataStr);
    jsonObj.cells = buildCellsForJson(options);
    const preserveDocument = isStationLayoutArchive(jsonObj);
    const originalStyles = jsonObj.metadata?.displayStyles;
    const displayStyles = (preserveDocument || originalStyles !== undefined)
        && JSON.stringify(normalizeLayoutDisplayStyles(originalStyles)) === JSON.stringify(layoutDisplayStyles.value)
        ? originalStyles : normalizeLayoutDisplayStyles(layoutDisplayStyles.value);
    jsonObj.metadata = {
        ...(jsonObj.metadata || {}),
        instanceID: props.selectedInstanceId || "",
        stationSchemeID: currentStationSchemeId.value || "",
        revision: getStationSchemeRevision(),
        displayStyles,
        // The editor owns grid precision and detects actual grid-property edits.
        gridSettings: preserveDocument ? jsonObj.metadata?.gridSettings
            : buildCurrentLayoutGridSettings(jsonObj.metadata?.gridSettings),
    };
    if (jsonObj.metadata.revision === undefined) delete jsonObj.metadata.revision;
    if (jsonObj.metadata.displayStyles === undefined) delete jsonObj.metadata.displayStyles;
    if (jsonObj.metadata.gridSettings === undefined) delete jsonObj.metadata.gridSettings;
    return serializeStationLayoutJson(jsonObj, {
        allowUnresolvedReferences: options.forSave === true && Boolean(props.gateway.repairJson),
    });
}

async function prepareLayoutInput(text, instanceId, stationSchemeId) {
    const document = JSON.parse(text.replace(/^\uFEFF/, ""));
    validateStationLayoutJson(document, { allowUnresolvedReferences: Boolean(props.gateway.repairJson) });
    if (!props.gateway.repairJson) return { document, repairCount: 0 };
    const result = await props.gateway.repairJson({ json: JSON.stringify(document), instanceId, stationSchemeId });
    return { document: parseStationLayoutJson(result.json), repairCount: result.repairCount || 0 };
}

function notifyLayoutRepair(repairCount, saved = false) {
    if (repairCount > 0) ElMessage.success(t(saved ? 'stationLayout.editor.topology.repairSaved' : 'stationLayout.editor.topology.repaired', { count: repairCount }));
}
function resetLayoutDisplayStyles() {
    layoutDisplayStyles.value = createDefaultLayoutDisplayStyles();
}
async function saveLayoutDisplayStyles() {
    if (!ensureWritable()) return;
    const saved = await saveData({
        silent: true,
        successMessage: t('stationLayout.editor.styles.saved'),
        failurePrefix: t('stationLayout.editor.styles.saveFailed'),
    });
    if (saved) {
        layoutStyleDialogVisible.value = false;
    }
}
function clearSelection() {
    stationLayoutEditorRef.value?.clearSelectedLines();
    stationLayoutEditorRef.value?.clearSelectedNodes();
    stationLayoutEditorRef.value?.clearSelectedEquipment();
}
const boundNodeEquipmentDeleteLabels = computed(() => ({
    signal: t('stationLayout.draw.signal'),
    insulationJoint: t('stationLayout.draw.insulation'),
    switch: t('stationLayout.draw.switch'),
    bufferStop: t('stationLayout.draw.buffer'),
}));

function formatBoundNodeEquipmentDeleteMessage(plan) {
    const countText = Object.entries(plan?.counts || {})
        .filter(([, count]) => Number(count) > 0)
        .map(([kind, count]) => t('stationLayout.editor.deleteNodes.count', { type: boundNodeEquipmentDeleteLabels.value[kind] || kind, count }))
        .join("、");
    const detailText = (plan?.boundEquipment || [])
        .slice(0, 8)
        .map((equipment) => {
            const label = boundNodeEquipmentDeleteLabels.value[equipment.kind] || equipment.kind;
            const name = equipment.name || equipment.id || "";
            return `${label}${name ? ` ${name}` : ""}`;
        })
        .join("、");
    const moreCount = Math.max(0, (plan?.boundEquipment?.length || 0) - 8);
    const detailSuffix = detailText
        ? t('stationLayout.editor.deleteNodes.details', { details: detailText, more: moreCount > 0 ? t('stationLayout.editor.deleteNodes.more', { count: plan.boundEquipment.length }) : '' })
        : "";

    return t('stationLayout.editor.deleteNodes.confirm', { count: plan?.nodeIds?.length || 0, equipment: countText || t('stationLayout.equipment.generic'), details: detailSuffix });
}

async function confirmDeleteNodesWithBoundEquipment(plan) {
    if (!plan?.requiresConfirmation) return true;

    try {
        await ElMessageBox.confirm(
            formatBoundNodeEquipmentDeleteMessage(plan),
            t('stationLayout.editor.deleteNodes.title'),
            {
                confirmButtonText: t('stationLayout.editor.common.delete'),
                cancelButtonText: t('stationLayout.editor.common.cancel'),
                type: "warning",
            }
        );
        return true;
    } catch (err) {
        return false;
    }
}

async function deleteSelection() {
    if (!ensureWritable()) return;
    const editor = stationLayoutEditorRef.value;
    if (!editor) return;

    const nodeDeletePlan = editor.getSelectedNodeDeletePlan?.();
    const canDeleteNodes = await confirmDeleteNodesWithBoundEquipment(nodeDeletePlan);
    if (!canDeleteNodes) return;

    editor.deleteLine();
    editor.deleteNode({ deleteBoundEquipment: true });
    editor.deleteEquipment();
    refreshLayoutSnapshot();
    pruneCellLinksToExistingTracks();
}
function revoke() {
    if (!ensureWritable({ allowPreview: true })) return;
    stationLayoutEditorRef.value?.revoke();
    refreshLayoutSnapshot();
}
function redo() {
    if (!ensureWritable({ allowPreview: true })) return;
    stationLayoutEditorRef.value?.redo();
    refreshLayoutSnapshot();
}
const mouseSnap = ref(true);
const objectSnap = ref(true);
const objectSnapDistance = ref(10);
const nodeMergeTolerance = ref(10);
function mouseGridSnapChange(e) {
    if (mouseSnap.value === false) {
        stationLayoutEditorRef.value?.setMouseGridSnapModeCode(0);
    } else {
        stationLayoutEditorRef.value?.setMouseGridSnapModeCode(1);
    }
}

function mouseObjectSnapChange() {
    stationLayoutEditorRef.value?.setMouseObjectSnapModeCode(objectSnap.value ? 1 : 0);
}

function normalizeStationSchemeOption(item) {
    const id = String(item?.id ?? item?.ID ?? "").trim();
    if (!id) return null;

    const name = String(item?.name ?? item?.Name ?? id).trim() || id;
    const rawRevision = item?.revision ?? item?.Revision;
    const revision = Number(rawRevision);
    return {
        id,
        name,
        ...(Number.isSafeInteger(revision) && revision >= 0 ? { revision } : {}),
    };
}

function getStationSchemeRevision(stationSchemeId = currentStationSchemeId.value) {
    if (persistedLayout?.instanceId === props.selectedInstanceId && persistedLayout?.stationSchemeId === stationSchemeId) {
        return persistedLayout.revision;
    }
    const option = stationSchemeOptions.value.find((item) => item.id === stationSchemeId);
    const revision = Number(option?.revision);
    return Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
}

function updateStationSchemeRevision(stationSchemeId, revisionValue) {
    const revision = Number(revisionValue);
    if (!stationSchemeId || !Number.isSafeInteger(revision) || revision < 0) return;
    stationSchemeOptions.value = stationSchemeOptions.value.map((option) => {
        if (option.id !== stationSchemeId) return option;
        const currentRevision = Number(option.revision);
        const nextRevision = Number.isSafeInteger(currentRevision) && currentRevision >= 0
            ? Math.max(currentRevision, revision)
            : revision;
        return { ...option, revision: nextRevision };
    });
}

function setStationSchemeOptions(options, includeCurrent = true) {
    const previousOptionsById = new Map(
        stationSchemeOptions.value.map((option) => [option.id, option])
    );
    const optionsById = new Map();
    for (const option of options) {
        if (!option?.id || optionsById.has(option.id)) continue;
        const previousOption = previousOptionsById.get(option.id);
        const revisions = [option.revision, previousOption?.revision]
            .map(Number)
            .filter((revision) => Number.isSafeInteger(revision) && revision >= 0);
        const revision = revisions.length > 0 ? Math.max(...revisions) : undefined;
        optionsById.set(option.id, {
            ...option,
            ...(revision !== undefined ? { revision } : {}),
        });
    }

    stationSchemeOptions.value = Array.from(optionsById.values());
    unavailableStationSchemeId.value = currentStationSchemeId.value && !optionsById.has(currentStationSchemeId.value)
        ? currentStationSchemeId.value : '';
    if (includeCurrent) {
        ensureCurrentStationSchemeOption(previousOptionsById.get(currentStationSchemeId.value)?.name);
    }
}

function ensureCurrentStationSchemeOption(name, revisionValue) {
    const id = currentStationSchemeId.value?.trim();
    if (!id) return;
    if (stationSchemeOptions.value.some((option) => option.id === id)) {
        updateStationSchemeRevision(id, revisionValue);
        return;
    }

    const revision = Number(revisionValue);

    stationSchemeOptions.value = [
        ...stationSchemeOptions.value,
        {
            id,
            name: name || id,
            ...(Number.isSafeInteger(revision) && revision >= 0 ? { revision } : {}),
        },
    ];
}

function formatStationSchemeLabel(option) {
    if (!option?.id) return "";
    return option.name || option.id;
}

function loadStationSchemes(options = {}) {
    const version = ++schemeListLoadVersion;
    const includeCurrent = options?.includeCurrent !== false;
    const instanceId = props.selectedInstanceId;
    if (!instanceId) {
        stationSchemeOptions.value = [];
        loadingStationSchemes.value = false;
        return Promise.resolve([]);
    }

    loadingStationSchemes.value = true;
    return props.gateway
        .getStationSchemes({ instanceId })
        .then((result) => {
            if (version !== schemeListLoadVersion || props.selectedInstanceId !== instanceId) {
                return [];
            }

            const options = (result || [])
                .map(normalizeStationSchemeOption)
                .filter(Boolean);
            setStationSchemeOptions(options, includeCurrent);
            return options;
        })
        .catch((err) => {
            if (version !== schemeListLoadVersion || props.selectedInstanceId !== instanceId) {
                return [];
            }

            console.error("Failed to load station schemes:", err);
            ElMessage.error(getHttpErrorMessage(err, t('stationLayout.messages.loadSchemesFailed')));
            return stationSchemeOptions.value;
        })
        .finally(() => {
            if (version === schemeListLoadVersion && props.selectedInstanceId === instanceId) {
                loadingStationSchemes.value = false;
            }
        });
}

function resetStationSchemeDraft() {
    stationSchemeDraft.value = null;
}

function cancelStationSchemeEdit() {
    editingStationSchemeOriginalId.value = "";
    editingStationSchemeForm.value = { name: "" };
}

async function openStationSchemeManager() {
    if (!props.selectedInstanceId) {
        ElMessage.warning(t('stationLayout.placeholders.selectInstance'));
        return;
    }

    stationSchemeManagerVisible.value = true;
    resetStationSchemeDraft();
    cancelStationSchemeEdit();
    await loadStationSchemes();
}

async function startNewStationScheme() {
    if (!ensureWritable() || stationSchemeManagerSaving.value || stationSchemeDraft.value) return;
    cancelStationSchemeEdit();
    stationSchemeDraft.value = { id: "", name: "", isDraft: true };
    await nextTick();
    stationSchemeDraftInputRef.value?.focus();
}

async function openNewStationScheme() {
    if (!props.selectedInstanceId || !ensureWritable()) return;
    const instanceId = props.selectedInstanceId;
    await openStationSchemeManager();
    if (props.selectedInstanceId === instanceId && stationSchemeManagerVisible.value) {
        await startNewStationScheme();
    }
}

async function activateSavedStationScheme(result, instanceId) {
    const option = normalizeStationSchemeOption(result);
    if (!option?.id) throw new Error(t('stationLayout.schemeManager.invalidResponse'));
    if (props.selectedInstanceId !== instanceId) return;
    currentStationSchemeId.value = option.id;
    ensureCurrentStationSchemeOption(option.name, option.revision);
    await loadStationSchemes();
    if (props.selectedInstanceId === instanceId) {
        getData({ stationSchemeId: option.id });
    }
}

async function createStationScheme() {
    if (!ensureWritable() || stationSchemeManagerSaving.value || !stationSchemeDraft.value) return;
    const name = stationSchemeDraft.value.name.trim();
    if (!name) {
        ElMessage.warning(t('stationLayout.schemeManager.nameRequired'));
        return;
    }

    const instanceId = props.selectedInstanceId;
    if (!await confirmLeave() || instanceId !== props.selectedInstanceId || stationSchemeManagerSaving.value) return;
    stationSchemeManagerSaving.value = true;
    try {
        const result = await props.gateway.createStationScheme({
            instanceId,
            name,
        });
        await activateSavedStationScheme(result, instanceId);
        if (props.selectedInstanceId !== instanceId) return;
        resetStationSchemeDraft();
        ElMessage.success(t('stationLayout.schemeManager.createSuccess'));
    } catch (err) {
        ElMessage.error(getHttpErrorMessage(err, t('stationLayout.schemeManager.createFailed')));
    } finally {
        stationSchemeManagerSaving.value = false;
    }
}

async function copyStationScheme(row) {
    if (!ensureWritable() || stationSchemeManagerSaving.value || !row?.id) return;
    const instanceId = props.selectedInstanceId;
    if (!await confirmLeave() || instanceId !== props.selectedInstanceId || stationSchemeManagerSaving.value) return;
    stationSchemeManagerSaving.value = true;
    try {
        const result = await props.gateway.copyStationScheme({
            instanceId,
            sourceStationSchemeId: row.id,
            name: t('stationLayout.schemeManager.copyName', { name: formatStationSchemeLabel(row) }).slice(0, 100),
        });
        await activateSavedStationScheme(result, instanceId);
        if (props.selectedInstanceId === instanceId) {
            ElMessage.success(t('stationLayout.schemeManager.copySuccess'));
        }
    } catch (err) {
        ElMessage.error(getHttpErrorMessage(err, t('stationLayout.schemeManager.copyFailed')));
    } finally {
        stationSchemeManagerSaving.value = false;
    }
}

function startEditStationScheme(row) {
    if (!ensureWritable()) return;
    editingStationSchemeOriginalId.value = row.id;
    editingStationSchemeForm.value = {
        name: row.name || row.id,
    };
}

async function saveStationSchemeEdit() {
    if (!ensureWritable()) return;
    const originalID = editingStationSchemeOriginalId.value;
    const name = editingStationSchemeForm.value.name.trim();
    if (!originalID) {
        ElMessage.warning(t('stationLayout.schemeManager.idRequired'));
        return;
    }
    if (!name) {
        ElMessage.warning(t('stationLayout.schemeManager.nameRequired'));
        return;
    }

    const wasCurrent = currentStationSchemeId.value === originalID;
    stationSchemeManagerSaving.value = true;
    try {
        await props.gateway.editStationScheme({
            instanceId: props.selectedInstanceId,
            originalId: originalID,
            name,
        });
        cancelStationSchemeEdit();
        await loadStationSchemes();
        if (wasCurrent) {
            getData({ stationSchemeId: originalID });
        }
        ElMessage.success(t('stationLayout.schemeManager.updateSuccess'));
    } catch (err) {
        ElMessage.error(getHttpErrorMessage(err, t('stationLayout.schemeManager.updateFailed')));
    } finally {
        stationSchemeManagerSaving.value = false;
    }
}

async function deleteStationScheme(row) {
    if (!ensureWritable()) return;
    const instanceId = props.selectedInstanceId;
    try {
        await ElMessageBox.confirm(
            t('stationLayout.schemeManager.deleteConfirm', { name: formatStationSchemeLabel(row) }),
            t('stationLayout.schemeManager.deleteTitle'),
            {
                confirmButtonText: t('stationLayout.schemeManager.confirm'),
                cancelButtonText: t('stationLayout.schemeManager.cancel'),
                type: 'warning',
            }
        );
    } catch (err) {
        return;
    }

    if (props.selectedInstanceId !== instanceId) return;
    stationSchemeManagerSaving.value = true;
    try {
        await props.gateway.deleteStationScheme({
            instanceId,
            stationSchemeId: row.id,
        });
        if (props.selectedInstanceId !== instanceId) return;

        const deletedCurrent = currentStationSchemeId.value === row.id;
        if (deletedCurrent) {
            currentStationSchemeId.value = "";
        }
        cancelStationSchemeEdit();
        await loadStationSchemes({ includeCurrent: !deletedCurrent });

        if (props.selectedInstanceId !== instanceId) return;
        if (deletedCurrent && !currentStationSchemeId.value) {
            const nextStationSchemeId = stationSchemeOptions.value[0]?.id || "";
            currentStationSchemeId.value = nextStationSchemeId;
            if (nextStationSchemeId) {
                getData({ stationSchemeId: nextStationSchemeId });
            } else {
                stationLayoutEditorRef.value?.clearElements();
            }
        }

        ElMessage.success(t('stationLayout.schemeManager.deleteSuccess'));
    } catch (err) {
        ElMessage.error(getHttpErrorMessage(err, t('stationLayout.schemeManager.deleteFailed')));
    } finally {
        stationSchemeManagerSaving.value = false;
    }
}

// Compare the editable document, not undo history (which also contains view operations).
function layoutDraftFingerprint() {
    const raw = stationLayoutEditorRef.value?.buildJsonData();
    if (!raw) return null;
    try {
        const document = JSON.parse(raw);
        if (document.metadata) delete document.metadata.revision;
        return JSON.stringify({ document, cells: cells.value, displayStyles: layoutDisplayStyles.value,
            showGrid: showGrid.value, gridSpacing: gridSpacing.value });
    } catch { return null; }
}
function hasPendingLayoutChanges() {
    const selected = cells.value.find(cell => cell.id === selectedCellId.value);
    return Boolean((selected && JSON.stringify(cellForm.value) !== JSON.stringify(buildCellForm(selected)))
        || JSON.stringify(equipmentForm.value) !== JSON.stringify(equipmentFormBaseline.value)
        || stationLayoutEditorRef.value?.hasEditedInlineText?.()
        || stationLayoutEditorRef.value?.hasUnfinishedDrawing?.());
}
function hasPendingLayoutForms() {
    return hasPendingLayoutChanges() || stationLayoutEditorRef.value?.hasPendingEdits?.()
        || cellLinkPickMode.value || bindingCorrectionDialogVisible.value || extractingDwg.value;
}

function prepareLayoutForSave() {
    const editor = stationLayoutEditorRef.value;
    if (!editor || props.readonly) return false;
    if (editor.hasUnfinishedDrawing?.()) {
        ElMessage.warning(t('stationLayout.leave.finishDrawing'));
        return false;
    }
    if (!applyCellFormToSelected({ showWarning: true })) return false;
    if (JSON.stringify(equipmentForm.value) !== JSON.stringify(equipmentFormBaseline.value)) {
        if (!ensureWritable() || !applyEquipmentForm({ changedOnly: true })) return false;
    }
    if (editor.hasEditedInlineText?.()) editor.commitInlineRename();
    return true;
}

async function discardLayoutDraft() {
    const editor = stationLayoutEditorRef.value;
    const baseline = persistedLayout;
    const instanceId = props.selectedInstanceId;
    const stationSchemeId = currentStationSchemeId.value;
    if (!editor || !instanceId || !stationSchemeId) return false;
    if (loadingData.value || savingData.value || importingData.value || extractingDwg.value) {
        ElMessage.warning(t('stationLayout.editor.json.busy'));
        return false;
    }
    const sameScheme = baseline?.instanceId === instanceId && baseline.stationSchemeId === stationSchemeId;
    const saved = sameScheme && baseline.fingerprint ? JSON.parse(baseline.fingerprint) : null;
    const acknowledgedJson = sameScheme && baseline.acknowledgedJson;
    const oldStyles = layoutDisplayStyles.value;
    const oldGrid = { showGrid: showGrid.value, spacing: gridSpacing.value };
    try {
        const document = saved?.document ?? (acknowledgedJson ? JSON.parse(acknowledgedJson) : { tracks: [] });
        if ((saved || acknowledgedJson) && baseline.revision !== undefined) {
            document.metadata = { ...document.metadata, revision: baseline.revision };
        }
        layoutDisplayStyles.value = saved?.displayStyles ?? normalizeLayoutDisplayStyles(document.metadata?.displayStyles);
        applyLayoutGridSettings(saved ? { showGrid: saved.showGrid, spacing: saved.gridSpacing } : document.metadata?.gridSettings);
        await nextTick();
        if (editor !== stationLayoutEditorRef.value || instanceId !== props.selectedInstanceId
            || stationSchemeId !== currentStationSchemeId.value) return false;
        editor.loadDataFromJson(document, {
            preserveDocument: saved ? (baseline.preserveDocument ?? isStationLayoutArchive(document)) : isStationLayoutArchive(document),
            resetHistory: true, restoreSnapshot: Boolean(saved),
        });
        setLayoutSnapshotFromJson(document);
        if (saved) setLayoutCells(saved.cells);
        else setCellsFromLayout(document);
    } catch (err) {
        layoutDisplayStyles.value = oldStyles;
        applyLayoutGridSettings(oldGrid);
        ElMessage.error(t('stationLayout.messages.loadFailed') + getHttpErrorMessage(err, ''));
        return false;
    }
    cellLinkPickMode.value = false;
    routeNodePickTarget.value = "";
    bindingCorrectionDialogVisible.value = false;
    equipmentDrawerVisible.value = false;
    topologyRepairPending.value = false;
    editor.discardPendingEdits?.();
    handleSelectedEquipmentChange(null);
    clearRouteSearchResult();
    if (saved || acknowledgedJson) {
        rememberPersistedLayout(baseline.revision);
    } else {
        // The initial read failed. Re-entering can retry it without treating this empty canvas as persisted.
        if (sameScheme) persistedLayout = null;
        unloadedLayout = { instanceId, stationSchemeId, fingerprint: layoutDraftFingerprint() };
    }
    return true;
}
function hasUnsavedLayout(checkForms = hasPendingLayoutForms) {
    const baseline = persistedLayout?.instanceId === props.selectedInstanceId
        && persistedLayout.stationSchemeId === currentStationSchemeId.value ? persistedLayout : unloadedLayout;
    return !baseline || baseline.instanceId !== props.selectedInstanceId
        || baseline.stationSchemeId !== currentStationSchemeId.value
        || layoutDraftFingerprint() !== baseline.fingerprint || checkForms();
}

function needsLayoutLeavePrompt() {
    return !props.readonly && Boolean(props.selectedInstanceId && currentStationSchemeId.value
        && stationLayoutEditorRef.value) && hasUnsavedLayout(hasPendingLayoutChanges);
}

function commitFocusedLayoutInput() {
    // A keyboard shortcut can leave the page before a numeric field fires change.
    const page = stationLayoutPageRef.value;
    const field = page?.ownerDocument.activeElement;
    if (field?.matches('input, textarea') && page.contains(field)) field.blur();
}

function handleLayoutBeforeUnload(event) {
    commitFocusedLayoutInput();
    if (!needsLayoutLeavePrompt()) return;
    event.preventDefault();
    event.returnValue = true;
}

function chooseLayoutLeave(action) {
    leaveDialogVisible.value = false;
    resolveLeaveChoice?.(action);
    resolveLeaveChoice = null;
}

async function decideLayoutLeave() {
    const instanceId = props.selectedInstanceId;
    const schemeId = currentStationSchemeId.value;
    const sameLayout = () => props.selectedInstanceId === instanceId && currentStationSchemeId.value === schemeId;

    let save = pendingLayoutSave;
    if (!save) {
        if (!needsLayoutLeavePrompt()) return true;
        const action = await new Promise(resolve => {
            resolveLeaveChoice = resolve;
            leaveDialogVisible.value = true;
        });
        if (action === 'cancel' || !sameLayout()) return false;
        if (action === 'discard') return discardLayoutDraft();
        save = saveData();
    }
    if (!await save || !sameLayout()) return false;
    if (needsLayoutLeavePrompt()) {
        ElMessage.warning(t('stationLayout.leave.newChanges'));
        return false;
    }
    return true;
}

function confirmLeave() {
    cancelFineRotation();
    if (!pendingLeave) {
        commitFocusedLayoutInput();
        pendingLeave = decideLayoutLeave().finally(() => { pendingLeave = null; });
    }
    return pendingLeave;
}
function rememberPersistedLayout(revisionValue, unchanged = true, acknowledgedJson = null) {
    drawingLoaded.value = true;
    const revision = Number(revisionValue);
    persistedLayout = {
        instanceId: props.selectedInstanceId, stationSchemeId: currentStationSchemeId.value,
        revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : getStationSchemeRevision(),
        // An older acknowledgement is still a valid restore point if newer edits are later discarded.
        fingerprint: unchanged ? layoutDraftFingerprint() : null,
        acknowledgedJson: unchanged ? null : acknowledgedJson,
        preserveDocument: stationLayoutEditorRef.value?.preservesLayoutDocument?.(),
    };
}
async function refreshOnActivation() {
    activationRefreshPending = false;
    const version = ++activationVersion;
    const instanceId = props.selectedInstanceId;
    const stationSchemeId = currentStationSchemeId.value;
    await loadStationSchemes({ includeCurrent: false });
    if (version !== activationVersion || !props.active || props.selectedInstanceId !== instanceId
        || currentStationSchemeId.value !== stationSchemeId) return;
    if (loadingData.value || savingData.value || importingData.value || hasUnsavedLayout()) {
        activationRefreshPending = loadingData.value || savingData.value || importingData.value;
        // Keep the draft's identity and revision even if another client deleted the scheme.
        ensureCurrentStationSchemeOption();
        return;
    }
    // Shared selection changes can clear drafts in other retained tabs. A
    // missing nonempty selection is reconciled only by an explicit user choice.
    if (stationSchemeId && !stationSchemeOptions.value.some(item => item.id === stationSchemeId)) {
        ensureCurrentStationSchemeOption();
        return;
    }
    const chosen = stationSchemeId || stationSchemeOptions.value[0]?.id || '';
    if (chosen !== stationSchemeId) {
        currentStationSchemeId.value = chosen;
        await getData({ stationSchemeId: chosen });
    } else await getData({ stationSchemeId: chosen, preserveDraft: true, activationVersion: version });
}

function buildLayoutSaveJson(editor) {
    try {
        return buildLayoutJsonWithDisplayStyles(editor.buildJsonData(), { forSave: true });
    } catch (err) {
        console.error("Failed to validate station layout before saving:", err);
        ElMessage.error(`${t('stationLayout.editor.styles.invalidLayout')} ${getHttpErrorMessage(err, '')}`);
        return null;
    }
}

function confirmZeroLengthTrackCleanup(count) {
    return ElMessageBox.confirm(
        t('stationLayout.editor.zeroLengthTracks.confirm', { count }),
        t('stationLayout.editor.zeroLengthTracks.title'),
        {
            confirmButtonText: t('stationLayout.editor.zeroLengthTracks.deleteAndSave'),
            cancelButtonText: t('stationLayout.editor.zeroLengthTracks.keepAndSave'),
            distinguishCancelAndClose: true,
            closeOnClickModal: false,
            autofocus: false,
            type: "warning",
        }
    ).then(() => true, action => action === "cancel" ? false : null);
}

function saveData(options = {}) {
    cancelFineRotation();
    const silent = options?.silent === true;
    if (loadingData.value || savingData.value || importingData.value) return Promise.resolve(false);
    if (!ensureWritable({ silent, allowPreview: true })) {
        return Promise.resolve(false);
    }
    if (!props.selectedInstanceId) {
        ElMessage.warning(t('stationLayout.placeholders.selectInstance'));
        return Promise.resolve(false);
    }

    const editor = stationLayoutEditorRef.value;
    if (!editor) {
        ElMessage.warning(t('stationLayout.editor.equipment.noLayout'));
        return Promise.resolve(false);
    }

    // Background equipment operations already applied their own fields. An
    // explicit Save also commits the active form before taking the snapshot.
    const ready = silent ? applyCellFormToSelected({ showWarning: true }) : prepareLayoutForSave();
    if (!ready) return Promise.resolve(false);

    const dataStr = buildLayoutSaveJson(editor);
    if (!dataStr) return Promise.resolve(false);

    const zeroLengthTrackCount = editor.getZeroLengthTrackCount?.() ?? 0;
    const draftBeforeConfirmation = zeroLengthTrackCount > 0 ? layoutDraftFingerprint() : null;
    const silentSuccessMessage = options?.successMessage || t('stationLayout.editor.equipment.saved');
    const silentFailurePrefix = options?.failurePrefix || t('stationLayout.editor.equipment.saveFailed');
    const shouldReloadGeneratedCellIds = cells.value.some(isCellPendingBackendId);
    const saveLoadVersion = layoutLoadVersion;
    savingData.value = true;
    const saveRequest = {
        json: dataStr,
        instanceId: props.selectedInstanceId,
        stationSchemeId: currentStationSchemeId.value,
    };
    const expectedRevision = getStationSchemeRevision();
    if (expectedRevision !== undefined) {
        saveRequest.expectedRevision = expectedRevision;
    }

    const sameScope = () => props.selectedInstanceId === saveRequest.instanceId
        && currentStationSchemeId.value === saveRequest.stationSchemeId && layoutLoadVersion === saveLoadVersion
        && stationLayoutEditorRef.value === editor;
    pendingLayoutSave = Promise.resolve()
        .then(async () => {
            if (!sameScope() || props.readonly) return false;
            if (zeroLengthTrackCount > 0) {
                const removeTracks = await confirmZeroLengthTrackCleanup(zeroLengthTrackCount);
                if (removeTracks === null || !sameScope() || props.readonly) return false;
                if (layoutDraftFingerprint() !== draftBeforeConfirmation) {
                    ElMessage.warning(t('stationLayout.editor.zeroLengthTracks.draftChanged'));
                    return false;
                }
                if (removeTracks) {
                    editor.deleteZeroLengthTracks();
                    saveRequest.json = buildLayoutSaveJson(editor);
                    if (!saveRequest.json) return false;
                }
            }

            const result = await props.gateway.saveJson(saveRequest);
            const repairCount = result?.repairCount || 0;
            if (!sameScope()) return true;
            let unchanged = false;
            try {
                unchanged = (!selectedCellId.value || applyCellFormToSelected())
                    && !hasPendingLayoutChanges()
                    && buildLayoutJsonWithDisplayStyles(editor.buildJsonData(), { forSave: true }) === saveRequest.json;
            } catch { /* Preserve any new, incomplete edits. */ }
            const mappings = result?.idMappings || {};
            const mapped = (kind, value) => Object.hasOwn(mappings[kind] || {}, String(value)) ? mappings[kind][String(value)] : value;
            // IDs are acknowledged even when the user kept editing during the request.
            cells.value = remapStationLayoutIds({ cells: cells.value }, mappings).cells;
            cellForm.value = remapStationLayoutIds({ cells: [cellForm.value] }, mappings).cells[0];
            selectedCellId.value = mapped("cells", selectedCellId.value);
            selectedCellLinkId.value = mapped("tracks", selectedCellLinkId.value);
            routeSearchForm.value.startNodeId = mapped("nodes", routeSearchForm.value.startNodeId);
            routeSearchForm.value.endNodeId = mapped("nodes", routeSearchForm.value.endNodeId);
            editor.applyPersistedIds?.(mappings);
            const savedJson = result?.savedJson || result?.repairedJson;
            let appliedSaved = false;
            if (savedJson && unchanged) {
                const saved = parseStationLayoutJson(savedJson);
                if (repairCount > 0 || !editor.applySavedLayout) {
                    editor.loadDataFromJson(saved, { preserveDocument: isStationLayoutArchive(saved), resetHistory: true });
                } else {
                    editor.applySavedLayout(saved);
                }
                setLayoutSnapshotFromJson(saved);
                setCellsFromLayout(saved);
                appliedSaved = true;
            } else {
                refreshLayoutSnapshot();
                if (repairCount > 0) ElMessage.warning(t('stationLayout.editor.topology.repairNewEdits'));
            }
            clearRouteSearchResult();
            const savedStationSchemeId = result?.stationSchemeId || result?.stationSchemeID || currentStationSchemeId.value;
            currentStationSchemeId.value = savedStationSchemeId;
            ensureCurrentStationSchemeOption(undefined, result?.revision ?? result?.Revision);
            updateStationSchemeRevision(savedStationSchemeId, result?.revision ?? result?.Revision);
            const acknowledgedJson = unchanged ? null : savedJson || JSON.stringify(remapStationLayoutIds(JSON.parse(saveRequest.json), mappings));
            rememberPersistedLayout(result?.revision ?? result?.Revision, unchanged, acknowledgedJson);
            void loadStationSchemes();
            if (repairCount > 0) {
                notifyLayoutRepair(repairCount, true);
            } else if (silent) {
                ElMessage.success(silentSuccessMessage);
            } else {
                ElMessage.success(t('stationLayout.messages.saveSuccess') + (result?.message || result));
            }
            if (unchanged && shouldReloadGeneratedCellIds && !result?.savedJson && (repairCount === 0 || appliedSaved)) {
                getData({ stationSchemeId: savedStationSchemeId });
            }
            showTopologyRepairReminderAfterSave();
            return true;
        })
        .catch((err) => {
            const serverMsg = getHttpErrorMessage(err, t('stationLayout.messages.saveFailed'));
            if (silent) {
                ElMessage.error(silentFailurePrefix + serverMsg);
            } else {
                ElMessage.error(t('stationLayout.messages.saveFailed') + serverMsg);
            }
            return false;
        })
        .finally(() => {
            savingData.value = false;
            pendingLayoutSave = null;
        });
    return pendingLayoutSave;
}
function getData(options = {}) {
    const preserveDraft = options?.preserveDraft === true;
    const sameScope = baseline => baseline && baseline.instanceId === props.selectedInstanceId
        && baseline.stationSchemeId === currentStationSchemeId.value;
    if (!preserveDraft && !sameScope(persistedLayout) && !sameScope(unloadedLayout)) {
        // A failed initial load has no saved baseline, but an untouched canvas
        // must still be retryable on the next visit.
        unloadedLayout = { instanceId: props.selectedInstanceId, stationSchemeId: currentStationSchemeId.value,
            fingerprint: layoutDraftFingerprint() };
    }
    if (preserveDraft && (savingData.value || importingData.value || hasUnsavedLayout())) return Promise.resolve();
    const fingerprint = layoutDraftFingerprint();
    const loadVersion = ++layoutLoadVersion;
    if (!preserveDraft) {
        focusedCoordinateNodeId.value = "";
        actualCoordinatePreview.value = false;
    }
    cancelLoadedLayoutFit();
    if (!props.selectedInstanceId) {
        loadingData.value = false;
        currentStationSchemeId.value = "";
        stationSchemeOptions.value = [];
        resetLayoutDisplayStyles();
        resetLayoutGridSettings();
        stationLayoutEditorRef.value?.clearElements();
        routeNodePickTarget.value = "";
        clearRouteSearchResult();
        resetCells();
        setLayoutSnapshotFromJson({});
        return;
    }

    const instanceId = props.selectedInstanceId;
    const requestedStationSchemeId = options?.stationSchemeId ?? currentStationSchemeId.value;
    let expectedSelection = currentStationSchemeId.value;
    const isCurrentRequest = () => loadVersion === layoutLoadVersion && props.selectedInstanceId === instanceId
        && currentStationSchemeId.value === expectedSelection
        && (props.stationSchemeId === undefined || props.stationSchemeId === expectedSelection)
        && (!preserveDraft || (props.active && options.activationVersion === activationVersion));
    const mayReplaceDraft = () => !preserveDraft || (!hasUnsavedLayout() && layoutDraftFingerprint() === fingerprint);
    loadingData.value = true;
    return props.gateway
        .getJson({
            instanceId,
            stationSchemeId: requestedStationSchemeId,
        })
        .then(async (layout) => {
            if (!isCurrentRequest() || !mayReplaceDraft()) {
                return;
            }

            const prepared = props.gateway.repairJson
                ? await prepareLayoutInput(JSON.stringify(layout), instanceId, requestedStationSchemeId)
                : { document: layout, repairCount: 0 };
            if (!isCurrentRequest() || !mayReplaceDraft()) return;
            layout = prepared.document;

            currentStationSchemeId.value = layout?.metadata?.stationSchemeID || requestedStationSchemeId || "";
            expectedSelection = currentStationSchemeId.value;
            // Choosing the first scheme mounts the v-if canvas. Wait for its
            // template ref and the shared selection to update before loading it.
            await nextTick();
            if (!isCurrentRequest() || !mayReplaceDraft()) return;

            applyLayoutDisplayStyles(layout?.metadata?.displayStyles);
            applyLayoutGridSettings(layout?.metadata?.gridSettings);
            ensureCurrentStationSchemeOption(undefined, layout?.metadata?.revision ?? layout?.metadata?.Revision);
            stationLayoutEditorRef.value?.loadDataFromJson(layout, {
                preserveDocument: isStationLayoutArchive(layout), resetHistory: true,
                preserveViewport: preserveDraft,
            });
            setLayoutSnapshotFromJson(layout);
            setCellsFromLayout(layout);
            notifyLayoutRepair(prepared.repairCount);
            routeNodePickTarget.value = "";
            clearRouteSearchResult();
            // Fit only after the loaded geometry and surrounding panels render.
            await nextTick();
            if (isCurrentRequest()) {
                rememberPersistedLayout(layout?.metadata?.revision ?? layout?.metadata?.Revision);
                if (!preserveDraft) scheduleLoadedLayoutFit();
            }
        })
        .catch((err) => {
            if (!isCurrentRequest()) {
                return;
            }

            const serverMsg = getHttpErrorMessage(err, t('stationLayout.messages.loadFailed'));
            ElMessage.error(t('stationLayout.messages.loadFailed') + serverMsg);
        })
        .finally(() => {
            if (loadVersion === layoutLoadVersion) {
                loadingData.value = false;
                if (activationRefreshPending && props.active) void refreshOnActivation();
            }
        });
}

function handleStationSchemeChange(stationSchemeId) {
    if (!stationSchemeId) return;
    routeNodePickTarget.value = "";
    clearRouteSearchResult();
    topologyRepairPending.value = false;
    getData({ stationSchemeId });
}

async function selectStationScheme(stationSchemeId) {
    if (!stationSchemeId || stationSchemeId === currentStationSchemeId.value) return;
    if (!await confirmLeave()) return;
    currentStationSchemeId.value = stationSchemeId;
    handleStationSchemeChange(stationSchemeId);
}

function exportJson() {
    cancelFineRotation();
    if (loadingData.value || savingData.value || importingData.value) {
        throw new Error(t('stationLayout.editor.json.busy'));
    }
    const dataStr = stationLayoutEditorRef.value?.buildJsonData();
    if (!dataStr) throw new Error(t('stationLayout.editor.json.noLayout'));
    if (!applyCellFormToSelected({ showWarning: true })) {
        throw new Error(t('stationLayout.editor.json.invalidCell'));
    }
    return buildLayoutJsonWithDisplayStyles(dataStr, { forFile: true });
}

function exportJsonFile() {
    try {
        const prettyJson = exportJson();
        const jsonObj = JSON.parse(prettyJson);
        const blob = new Blob([prettyJson], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = buildExportJsonFileName(jsonObj);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        ElMessage.success(t('stationLayout.editor.json.exported'));
    } catch (err) {
        console.error("Failed to export station layout JSON:", err);
        ElMessage.error(`${t('stationLayout.editor.json.exportFailed')} ${getHttpErrorMessage(err, '')}`);
    }
}

function handleSelectedAnnotationChange(annotation) {
    selectedAnnotation.value = annotation;
}

function handleSelectedEquipmentChange(equipment) {
    refreshLayoutSnapshot();
    if (cellLinkPickMode.value) {
        if (equipment?.kind === "link") {
            addLinkToCell(equipment.id);
        }
        equipmentForm.value = {};
        equipmentFormBaseline.value = {};
        selectedEquipment.value = null;
        return;
    }

    selectedEquipment.value = equipment;
    if (!equipment) {
        equipmentForm.value = {};
        equipmentFormBaseline.value = {};
        return;
    }

    equipmentForm.value = buildEquipmentForm(equipment);
    equipmentFormBaseline.value = clonePlainObject(equipmentForm.value);
}

function clonePlainObject(value) {
    return JSON.parse(JSON.stringify(value || {}));
}

function readSignalType(data) {
    return data?.type || data?.SignalType || data?.signalType || "";
}

function readEquipmentDirection(data) {
    return data?.direction || data?.Direction || "";
}

function readEquipmentType(data) {
    return data?.type || data?.Type || "";
}

function buildEquipmentForm(equipment) {
    if (equipment?.batch) return buildBatchEquipmentForm(equipment);

    return buildSingleEquipmentForm(equipment);
}

function syncEquipmentFormPositionToBindingNode(form) {
    if (!BOUND_EQUIPMENT_KINDS.includes(form.kind)) return;
    const node = currentLayoutNodeById.value.get(normalizedString(form.bindingNodeID));
    if (!node) return;
    form.x = toNumber(node.x);
    form.y = toNumber(node.y);
}

function handleEquipmentBindingDropdownVisible(visible) {
    if (visible) refreshLayoutSnapshot();
}

function buildSingleEquipmentForm(equipment) {
    const data = equipment?.data || {};
    const shouldFallbackNameToId = ["signal", "switch", "platform"].includes(equipment?.kind);
    const equipmentType = equipment?.kind === "signal"
        ? normalizeSignalType(readSignalType(data) || DEFAULT_SIGNAL_TYPE)
        : equipment?.kind === "bufferStop"
            ? readEquipmentType(data) || DEFAULT_BUFFER_STOP_TYPE
            : equipment?.kind === "insulationJoint"
                ? normalizedString(readEquipmentType(data) || "normal").toLowerCase()
                : equipment?.kind === "switch"
                    ? normalizedString(readEquipmentType(data) || "single").toLowerCase()
                    : readEquipmentType(data);
    const form = {
        kind: equipment?.kind || "",
        originalId: data.id || equipment?.id || "",
        id: data.id || "",
        name: data.name ?? (shouldFallbackNameToId ? data.id || "" : ""),
        type: equipmentType,
        direction: equipment?.kind === "signal"
            ? normalizedString(readEquipmentDirection(data) || "e").toLowerCase()
            : readEquipmentDirection(data),
        bindingNodeID: normalizedString(data.bindingNodeID ?? data.BindingNodeID ?? ""),
        x: Number(data.x ?? data.position?.x ?? 0),
        y: Number(data.y ?? data.position?.y ?? 0),
        x1: Number(data.x1 ?? 0),
        y1: Number(data.y1 ?? 0),
        x2: Number(data.x2 ?? 0),
        y2: Number(data.y2 ?? 0),
        width: Number(data.width ?? 0),
        height: Number(data.height ?? 0),
        fromNodeID: data.fromNodeID || "",
        toNodeID: data.toNodeID || "",
        arrowDirection: String(data.arrowDirection ?? data.ArrowDirection ?? "").trim().toUpperCase(),
        arrowType: String(data.arrowType ?? data.ArrowType ?? "").trim().toUpperCase(),
        branchVectorListText: "",
    };

    if (equipment?.kind === "switch") {
        form.branchVectorListText = JSON.stringify(data.branchVectorList || [], null, 2);
    }

    syncEquipmentFormPositionToBindingNode(form);
    return form;
}

function getEmptyBatchEquipmentValue(field) {
    return ["x", "y", "x1", "y1", "x2", "y2", "width", "height"].includes(field) ? null : "";
}

function areEquipmentFormValuesEqual(a, b) {
    return Object.is(a, b);
}

function getCommonEquipmentFormValue(forms, field) {
    if (!Array.isArray(forms) || forms.length === 0) return getEmptyBatchEquipmentValue(field);

    const firstValue = forms[0]?.[field];
    return forms.every((form) => areEquipmentFormValuesEqual(form?.[field], firstValue))
        ? firstValue
        : getEmptyBatchEquipmentValue(field);
}

function buildBatchEquipmentForm(equipment) {
    const itemForms = (Array.isArray(equipment?.items) ? equipment.items : [])
        .map((item) => buildSingleEquipmentForm({
            kind: equipment.kind,
            id: item?.id,
            data: item?.data || {},
        }));

    const representativeForm = buildSingleEquipmentForm(equipment);
    if (itemForms.length === 0) {
        return {
            ...representativeForm,
            originalId: "",
            id: "",
        };
    }

    const batchForm = {
        ...representativeForm,
        originalId: "",
    };

    for (const field of Object.keys(batchForm)) {
        if (field === "kind" || field === "originalId") continue;
        batchForm[field] = getCommonEquipmentFormValue(itemForms, field);
    }

    return batchForm;
}

function toNumber(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function normalizedString(value) {
    return String(value ?? "").trim();
}

function normalizedUpperString(value) {
    return normalizedString(value).toUpperCase();
}

function shouldApplyEquipmentField(field, currentValue, options = {}) {
    if (options.changedOnly !== true) return true;

    const baselineValue = options.baseline?.[field];
    if ((baselineValue === null || baselineValue === undefined) && currentValue !== baselineValue) return true;

    const normalize = options.normalize || ((value) => value);
    return normalize(currentValue) !== normalize(baselineValue);
}

function assignEquipmentPatchField(patch, patchKey, formField, value, options = {}) {
    if (shouldApplyEquipmentField(formField, value, options)) {
        patch[patchKey] = options.normalize ? options.normalize(value) : value;
    }
}

function assignEquipmentPositionPatch(patch, form, options = {}) {
    const positionPatch = {};
    assignEquipmentPatchField(positionPatch, "x", "x", form.x, { ...options, normalize: toNumber });
    assignEquipmentPatchField(positionPatch, "y", "y", form.y, { ...options, normalize: toNumber });
    if (Object.keys(positionPatch).length > 0) {
        patch.position = positionPatch;
    }
}

function buildEquipmentPatchFromForm() {
    const form = equipmentForm.value;
    const patch = {
        id: normalizedString(BOUND_EQUIPMENT_KINDS.includes(form.kind) ? form.originalId : form.id),
    };

    if (form.kind === "signal") {
        patch.name = String(form.name || "").trim();
        patch.type = String(form.type || "").trim();
        patch.direction = String(form.direction || "").trim();
        patch.bindingNodeID = String(form.bindingNodeID || "").trim();
    } else if (form.kind === "switch") {
        patch.name = String(form.name || "").trim();
        patch.type = String(form.type || "").trim();
        patch.bindingNodeID = String(form.bindingNodeID || "").trim();
        try {
            const branchVectorList = form.branchVectorListText?.trim()
                ? JSON.parse(form.branchVectorListText)
                : [];
            if (!Array.isArray(branchVectorList)) {
                throw new Error("branchVectorList must be an array.");
            }
            patch.branchVectorList = branchVectorList;
        } catch (err) {
            ElMessage.error(t('stationLayout.editor.equipment.branchJsonInvalid'));
            return null;
        }
    } else if (form.kind === "platform") {
        patch.name = String(form.name || "").trim();
        patch.x = toNumber(form.x);
        patch.y = toNumber(form.y);
        patch.width = toNumber(form.width);
        patch.height = toNumber(form.height);
    } else if (form.kind === "insulationJoint") {
        patch.type = String(form.type || "").trim();
        patch.bindingNodeID = String(form.bindingNodeID || "").trim();
    } else if (form.kind === "bufferStop") {
        patch.type = String(form.type || DEFAULT_BUFFER_STOP_TYPE).trim();
        patch.direction = String(form.direction || DEFAULT_BUFFER_STOP_DIRECTION).trim();
        patch.bindingNodeID = String(form.bindingNodeID || "").trim();
    } else if (form.kind === "link") {
        patch.name = String(form.name || "").trim();
        patch.x1 = toNumber(form.x1);
        patch.y1 = toNumber(form.y1);
        patch.x2 = toNumber(form.x2);
        patch.y2 = toNumber(form.y2);
        patch.fromNodeID = String(form.fromNodeID || "").trim();
        patch.toNodeID = String(form.toNodeID || "").trim();
        patch.arrowDirection = String(form.arrowDirection || "").trim().toUpperCase();
        patch.arrowType = String(form.arrowType || "").trim().toUpperCase();
    }

    return patch;
}

function buildEquipmentPatchFromFormForSave(options = {}) {
    const form = equipmentForm.value;
    const patch = {};
    const includeId = options.includeId !== false;
    if (includeId) {
        patch.id = normalizedString(BOUND_EQUIPMENT_KINDS.includes(form.kind) ? form.originalId : form.id);
    }

    if (form.kind === "signal") {
        assignEquipmentPatchField(patch, "name", "name", form.name, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "type", "type", form.type, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "direction", "direction", form.direction, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "bindingNodeID", "bindingNodeID", form.bindingNodeID, { ...options, normalize: normalizedString });
    } else if (form.kind === "switch") {
        assignEquipmentPatchField(patch, "name", "name", form.name, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "type", "type", form.type, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "bindingNodeID", "bindingNodeID", form.bindingNodeID, { ...options, normalize: normalizedString });
        if (shouldApplyEquipmentField("branchVectorListText", form.branchVectorListText, {
            ...options,
            normalize: (value) => String(value ?? "").trim(),
        })) {
            try {
                const branchVectorList = form.branchVectorListText?.trim()
                    ? JSON.parse(form.branchVectorListText)
                    : [];
                if (!Array.isArray(branchVectorList)) {
                    throw new Error("branchVectorList must be an array.");
                }
                patch.branchVectorList = branchVectorList;
            } catch (err) {
                ElMessage.error(t('stationLayout.editor.equipment.branchJsonInvalid'));
                return null;
            }
        }
    } else if (form.kind === "platform") {
        assignEquipmentPatchField(patch, "name", "name", form.name, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "x", "x", form.x, { ...options, normalize: toNumber });
        assignEquipmentPatchField(patch, "y", "y", form.y, { ...options, normalize: toNumber });
        assignEquipmentPatchField(patch, "width", "width", form.width, { ...options, normalize: toNumber });
        assignEquipmentPatchField(patch, "height", "height", form.height, { ...options, normalize: toNumber });
    } else if (form.kind === "insulationJoint") {
        assignEquipmentPatchField(patch, "type", "type", form.type, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "bindingNodeID", "bindingNodeID", form.bindingNodeID, { ...options, normalize: normalizedString });
    } else if (form.kind === "bufferStop") {
        assignEquipmentPatchField(patch, "type", "type", form.type || DEFAULT_BUFFER_STOP_TYPE, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "direction", "direction", form.direction || DEFAULT_BUFFER_STOP_DIRECTION, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "bindingNodeID", "bindingNodeID", form.bindingNodeID, { ...options, normalize: normalizedString });
    } else if (form.kind === "link") {
        assignEquipmentPatchField(patch, "name", "name", form.name, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "x1", "x1", form.x1, { ...options, normalize: toNumber });
        assignEquipmentPatchField(patch, "y1", "y1", form.y1, { ...options, normalize: toNumber });
        assignEquipmentPatchField(patch, "x2", "x2", form.x2, { ...options, normalize: toNumber });
        assignEquipmentPatchField(patch, "y2", "y2", form.y2, { ...options, normalize: toNumber });
        assignEquipmentPatchField(patch, "fromNodeID", "fromNodeID", form.fromNodeID, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "toNodeID", "toNodeID", form.toNodeID, { ...options, normalize: normalizedString });
        assignEquipmentPatchField(patch, "arrowDirection", "arrowDirection", form.arrowDirection, { ...options, normalize: normalizedUpperString });
        assignEquipmentPatchField(patch, "arrowType", "arrowType", form.arrowType, { ...options, normalize: normalizedUpperString });
    }

    return patch;
}

function applyEquipmentForm(options = {}) {
    const equipment = selectedEquipment.value;
    const editor = stationLayoutEditorRef.value;
    if (!equipment || !editor) return false;
    const batch = Boolean(equipment.batch);
    const previousId = equipmentForm.value.originalId;
    const patch = buildEquipmentPatchFromFormForSave({
        changedOnly: batch || options.changedOnly === true, includeId: !batch, baseline: equipmentFormBaseline.value,
    });
    if (!patch) return false;
    if (!batch && !patch.id) {
        ElMessage.warning(t('stationLayout.editor.equipment.idRequired'));
        return false;
    }
    if (batch && Object.keys(patch).length === 0 && !options.changedOnly) {
        ElMessage.warning(t('stationLayout.editor.equipment.batchChangeRequired'));
        return false;
    }

    const applied = batch
        ? editor.updateSelectedEquipmentBatch(equipment.kind, equipment.ids || [], patch)
        : editor.updateSelectedEquipment(equipment.kind, previousId, patch);
    if (applied === false) return false;
    if (equipment.kind === "link") {
        if (!batch) updateCellLinkReferences(previousId, patch.id);
        refreshLayoutSnapshot();
    }
    if (!batch) equipmentForm.value.originalId = patch.id;
    equipmentFormBaseline.value = clonePlainObject(equipmentForm.value);
    return true;
}

async function saveEquipmentForm() {
    if (!ensureWritable() || !applyEquipmentForm()) return;
    equipmentSaving.value = true;
    try {
        await saveData({ silent: true });
    } finally {
        equipmentSaving.value = false;
    }
}

function updateSelectedAnnotation(patch) {
    if (!ensureWritable()) return;
    if (!selectedAnnotation.value) return;
    stationLayoutEditorRef.value?.updateSelectedAnnotation(patch);
}

function updateSelectedAnnotationPosition() {
    if (!selectedAnnotation.value) return;
    updateSelectedAnnotation({
        position: {
            x: selectedAnnotation.value.position?.x || 0,
            y: selectedAnnotation.value.position?.y || 0,
        },
    });
}

function buildExportJsonFileName(jsonObj) {
    const instanceID = jsonObj?.metadata?.instanceID || props.selectedInstanceId || "station-layout";
    const stationSchemeID = jsonObj?.metadata?.stationSchemeID || currentStationSchemeId.value || "scheme";
    const timestamp = new Date()
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d{3}Z$/, "");
    const safeName = `${instanceID}-${stationSchemeID}-${timestamp}`
        .replace(/[\\/:*?"<>|]/g, "_");
    return `${safeName}.json`;
}

function openImportJsonFile() {
    if (!ensureWritable()) return;
    if (loadingData.value || savingData.value || importingData.value) return;
    if (importJsonFileInputRef.value) {
        importJsonFileInputRef.value.value = "";
        importJsonFileInputRef.value.click();
    }
}

async function handleImportJsonFileChange(event) {
    if (!ensureWritable()) {
        event.target.value = "";
        return;
    }
    const file = event.target.files?.[0];
    if (!file) {
        return;
    }

    if (!file.name.toLowerCase().endsWith(".json")) {
        event.target.value = "";
        ElMessage.error(t('stationLayout.editor.json.fileRequired'));
        return;
    }

    const instanceId = props.selectedInstanceId;
    const stationSchemeId = currentStationSchemeId.value;
    const loadVersion = layoutLoadVersion;
    try {
        const text = await file.text();
        if (instanceId !== props.selectedInstanceId || stationSchemeId !== currentStationSchemeId.value
            || loadVersion !== layoutLoadVersion) throw new Error(t('stationLayout.editor.json.scopeChanged'));
        await importJson(text);
        ElMessage.success(t('stationLayout.editor.json.importReady'));
    } catch (err) {
        console.error("Failed to import station layout JSON:", err);
        ElMessage.error(`${t('stationLayout.editor.json.importFailed')} ${getHttpErrorMessage(err, '')}`);
    } finally {
        event.target.value = "";
    }
}

async function importJson(text) {
    if (props.readonly) throw new Error(t('stationLayout.messages.readonly'));
    if (loadingData.value || savingData.value || importingData.value) throw new Error(t('stationLayout.editor.json.busy'));
    const editor = stationLayoutEditorRef.value;
    if (!editor) throw new Error(t('stationLayout.editor.json.noLayout'));
    const instanceId = props.selectedInstanceId;
    const stationSchemeId = currentStationSchemeId.value;
    const loadVersion = ++layoutLoadVersion;
    const previousStyles = layoutDisplayStyles.value;
    const previousGrid = { showGrid: showGrid.value, spacing: gridSpacing.value };
    const isCurrent = () => loadVersion === layoutLoadVersion && instanceId === props.selectedInstanceId
        && stationSchemeId === currentStationSchemeId.value;
    importingData.value = true;
    cancelLoadedLayoutFit();
    let importedStyles;
    let importedGrid;
    try {
        // Repair and revalidate the entire file before changing the canvas or panels.
        const prepared = props.gateway.repairJson
            ? await prepareLayoutInput(text, instanceId, stationSchemeId)
            : { document: parseStationLayoutJson(text), repairCount: 0 };
        if (!isCurrent() || props.readonly) throw new Error(t('stationLayout.editor.json.scopeChanged'));
        const jsonObj = prepared.document;
        const preserveDocument = isStationLayoutArchive(jsonObj);
        jsonObj.metadata = { ...jsonObj.metadata, instanceID: instanceId, stationSchemeID: stationSchemeId, revision: getStationSchemeRevision() };
        jsonObj.cells = (jsonObj.cells || []).map(cell => ({ ...cell, instanceID: instanceId, stationSchemeID: stationSchemeId }));
        applyLayoutDisplayStyles(jsonObj.metadata.displayStyles);
        applyLayoutGridSettings(jsonObj.metadata.gridSettings);
        importedStyles = layoutDisplayStyles.value;
        importedGrid = { showGrid: showGrid.value, spacing: gridSpacing.value };
        await nextTick();
        if (!isCurrent() || props.readonly) throw new Error(t('stationLayout.editor.json.scopeChanged'));
        editor.loadDataFromJson(jsonObj, { preserveDocument, resetHistory: true });
        drawingLoaded.value = true;
        setLayoutSnapshotFromJson(jsonObj);
        setCellsFromLayout(jsonObj);
        routeNodePickTarget.value = "";
        cellLinkPickMode.value = false;
        clearRouteSearchResult();
        topologyRepairPending.value = false;
        equipmentDrawerVisible.value = false;
        notifyLayoutRepair(prepared.repairCount);
        await nextTick();
        if (isCurrent()) scheduleLoadedLayoutFit();
    } catch (err) {
        // A scheme switch may cancel us before its own request succeeds. Roll
        // back our staged controls only if no newer layout has replaced them.
        if (layoutDisplayStyles.value === importedStyles) {
            layoutDisplayStyles.value = previousStyles;
            if (showGrid.value === importedGrid.showGrid && gridSpacing.value === importedGrid.spacing) {
                applyLayoutGridSettings(previousGrid);
            }
        }
        throw err;
    } finally {
        importingData.value = false;
    }
}

function handleFileToolbarCommand(command) {
    if (command === "load") {
        getData();
    } else if (command === "save") {
        saveData();
    } else if (command === "importJson") {
        openImportJsonFile();
    } else if (command === "exportJson") {
        exportJsonFile();
    } else if (command === "extractDwg") {
        openExtractDwgDialog();
    }
}

function autoSeparateLine() {
    if (!ensureWritable()) return;
    stationLayoutEditorRef.value?.autoSeparateLine();
}
function snapLine() {
    if (!ensureWritable()) return;
    stationLayoutEditorRef.value?.snapLine();
}
function setDrawingObject(drawingObj) {
    if (!ensureWritable()) return;
    if (isSelectMode.value) return;
    const nextDrawingObject = String(drawingObj || "");
    if (!drawingObjectCodes.has(nextDrawingObject)) return;

    activeDrawingObject.value = nextDrawingObject;
    stationLayoutEditorRef.value?.setDrawingObject(nextDrawingObject);
}

function setDrawingSignalType(signalType) {
    if (!ensureWritable()) return;
    if (isSelectMode.value) return;
    const nextSignalType = Array.isArray(signalType) ? signalType[signalType.length - 1] : signalType;
    selectedDrawingSignalType.value = nextSignalType;
    stationLayoutEditorRef.value?.setDrawingSignalType(nextSignalType);
    setDrawingObject("s");
    signalDropdownRef.value?.handleClose?.();
}

function setDrawingBufferStopOption(option) {
    if (!ensureWritable()) return;
    if (isSelectMode.value) return;
    const type = String(option?.type || selectedDrawingBufferStopType.value || DEFAULT_BUFFER_STOP_TYPE);
    const direction = String(option?.direction || selectedDrawingBufferStopDirection.value || DEFAULT_BUFFER_STOP_DIRECTION);
    selectedDrawingBufferStopType.value = type;
    selectedDrawingBufferStopDirection.value = direction;
    stationLayoutEditorRef.value?.setDrawingBufferStopType(type);
    stationLayoutEditorRef.value?.setDrawingBufferStopDirection(direction);
    setDrawingObject("e");
}

function setDrawingBufferStopDirection(direction) {
    setDrawingBufferStopOption({
        type: selectedDrawingBufferStopType.value,
        direction,
    });
}

function autoGenerateNode() {
    if (!ensureWritable()) return;
    stationLayoutEditorRef.value?.autoGenerateNodes();
}

function autoMergeNode() {
    if (!ensureWritable()) return;
    stationLayoutEditorRef.value?.autoMergeNode();
}   

function correctEquipmentBindingNodes() {
    if (!ensureWritable()) return;
    const result = stationLayoutEditorRef.value?.correctEquipmentBindingNodesByPosition?.();
    if (!result) return;

    if (result.totalCount === 0) {
        ElMessage.info(t('stationLayout.editor.binding.none'));
        return;
    }

    const unmatchedText = result.unmatchedCount > 0 ? t('stationLayout.editor.binding.unmatchedSuffix', { count: result.unmatchedCount }) : "";
    if (result.fixedCount > 0) {
        ElMessage.success(t('stationLayout.editor.binding.fixed', { count: result.fixedCount, details: unmatchedText }));
    } else if (result.unmatchedCount > 0 && result.alreadyCorrectCount === 0) {
        ElMessage.warning(t('stationLayout.editor.binding.unmatched', { count: result.unmatchedCount }));
    } else {
        ElMessage.info(t('stationLayout.editor.binding.correct', { details: unmatchedText }));
    }
}

function openEquipmentBindingCorrectionDialog() {
    if (!ensureWritable()) return;
    const plan = stationLayoutEditorRef.value?.getEquipmentBindingNodeCorrectionPlan?.();
    if (!plan) return;

    if (plan.totalCount === 0) {
        ElMessage.info(t('stationLayout.editor.binding.none'));
        return;
    }

    if (!Array.isArray(plan.items) || plan.items.length === 0) {
        const unmatchedText = plan.unmatchedCount > 0 ? t('stationLayout.editor.binding.unmatchedSuffix', { count: plan.unmatchedCount }) : "";
        ElMessage.info(t('stationLayout.editor.binding.correct', { details: unmatchedText }));
        return;
    }

    bindingCorrectionPlan.value = plan;
    bindingCorrectionRows.value = plan.items;
    selectedBindingCorrectionRows.value = [];
    bindingCorrectionDialogVisible.value = true;
    nextTick(() => {
        bindingCorrectionTableRef.value?.clearSelection?.();
        for (const row of bindingCorrectionRows.value) {
            bindingCorrectionTableRef.value?.toggleRowSelection?.(row, true);
        }
    });
}

function handleBindingCorrectionSelectionChange(selection) {
    selectedBindingCorrectionRows.value = Array.isArray(selection) ? selection : [];
}

function closeBindingCorrectionDialog() {
    bindingCorrectionDialogVisible.value = false;
}

function handleBindingCorrectionDialogClosed() {
    bindingCorrectionPlan.value = null;
    bindingCorrectionRows.value = [];
    selectedBindingCorrectionRows.value = [];
}

function applySelectedBindingCorrections() {
    if (!ensureWritable()) return;
    if (selectedBindingCorrectionRows.value.length === 0) {
        ElMessage.warning(t('stationLayout.editor.binding.selectFirst'));
        return;
    }

    const result = stationLayoutEditorRef.value?.applyEquipmentBindingNodeCorrections?.(selectedBindingCorrectionRows.value);
    if (!result) return;

    bindingCorrectionDialogVisible.value = false;

    const skippedText = result.unmatchedCount > 0 ? t('stationLayout.editor.binding.skippedSuffix', { count: result.unmatchedCount }) : "";
    if (result.fixedCount > 0) {
        ElMessage.success(t('stationLayout.editor.binding.fixed', { count: result.fixedCount, details: skippedText }));
    } else if (result.alreadyCorrectCount > 0) {
        ElMessage.info(t('stationLayout.editor.binding.selectedCorrect', { details: skippedText }));
    } else {
        ElMessage.warning(t('stationLayout.editor.binding.notFixed', { details: skippedText }));
    }
}

function formatSwitchLineIds(lineIds) {
    return Array.isArray(lineIds) && lineIds.length > 0 ? lineIds.join(", ") : t('stationLayout.editor.common.none');
}

function formatSwitchRebuildMessage(plan) {
    const items = plan?.reconstructItems || [];
    const details = items
        .slice(0, 8)
        .map((item) => {
            const switchLabel = item.switchName || item.switchId || t('stationLayout.editor.switches.untitled');
            return t('stationLayout.editor.switches.change', { name: switchLabel, node: item.nodeName || item.nodeId, from: formatSwitchLineIds(item.previousLineIds), to: formatSwitchLineIds(item.nextLineIds) });
        })
        .join("\n");
    const moreText = items.length > 8 ? t('stationLayout.editor.switches.more', { count: items.length }) : "";
    const createText = plan?.createCount > 0 ? t('stationLayout.editor.switches.alsoCreate', { count: plan.createCount }) : "";

    return t('stationLayout.editor.switches.confirm', { count: items.length, details: details ? `\n\n${details}${moreText}` : "", create: createText });
}

async function confirmSwitchRebuild(plan) {
    if (!plan?.requiresConfirmation) return true;

    try {
        await ElMessageBox.confirm(
            formatSwitchRebuildMessage(plan),
            t('stationLayout.editor.switches.reconstructTitle'),
            {
                confirmButtonText: t('stationLayout.editor.switches.reconstruct'),
                cancelButtonText: t('stationLayout.editor.common.cancel'),
                type: "warning",
            }
        );
        return true;
    } catch (err) {
        return false;
    }
}

async function autoGenerateSwitch() {
    if (!ensureWritable()) return;
    const editor = stationLayoutEditorRef.value;
    if (!editor) return;

    const plan = editor.getAutoGenerateSwitchPlan?.();
    if (!plan) return;

    const canRebuild = await confirmSwitchRebuild(plan);
    if (!canRebuild) return;

    const result = editor.autoGenerateSwitches({ plan, confirmed: true });
    if (!result?.applied) {
        ElMessage.info(t('stationLayout.editor.switches.noChanges'));
        return;
    }

    const messageParts = [];
    if (result.reconstructCount > 0) messageParts.push(t('stationLayout.editor.switches.reconstructed', { count: result.reconstructCount }));
    if (result.createCount > 0) messageParts.push(t('stationLayout.editor.switches.created', { count: result.createCount }));
    ElMessage.success(t('stationLayout.editor.switches.generated', { details: messageParts.join(", ") }));
}

function autoGenerateCurve() {
    if (!ensureWritable()) return;
    const count = stationLayoutEditorRef.value?.autoGenerateCurves?.() ?? 0;
    ElMessage.success(t('stationLayout.editor.topology.curvesGenerated', { count }));
}

async function importOsmTracks(graph) {
    if (!osmHelperVisible.value || !canImportOsm.value) return;
    const editor = stationLayoutEditorRef.value;
    const count = editor.appendOsmTracks(graph);
    if (!count) {
        ElMessage.error(t('stationLayout.osm.importFailed'));
        return;
    }
    osmHelperVisible.value = false;
    clearRouteSearchResult();
    refreshLayoutSnapshot();
    await nextTick();
    if (editor === stationLayoutEditorRef.value && canImportOsm.value) {
        fitFullLayout();
        ElMessage.success(t('stationLayout.osm.imported', { count }));
    }
}

function openExtractDwgDialog() {
    if (!ensureWritable()) return;
    selectedDwgFile.value = null;
    dwgLayerName.value = "0";
    extractDwgDialogVisible.value = true;
    if (dwgFileInputRef.value) {
        dwgFileInputRef.value.value = "";
    }
}

function handleDwgFileChange(event) {
    if (!ensureWritable()) {
        selectedDwgFile.value = null;
        event.target.value = "";
        return;
    }
    const file = event.target.files?.[0];
    if (!file) {
        selectedDwgFile.value = null;
        return;
    }

    if (!file.name.toLowerCase().endsWith(".dwg")) {
        selectedDwgFile.value = null;
        event.target.value = "";
        ElMessage.error(t('stationLayout.editor.dwg.invalidFile'));
        return;
    }

    selectedDwgFile.value = file;
}

function extractDwgFile() {
    if (!ensureWritable()) return;
    if (!selectedDwgFile.value) {
        ElMessage.warning(t('stationLayout.editor.dwg.fileRequired'));
        return;
    }

    extractingDwg.value = true;
    props.gateway
        .extractDwgFile({
            file: selectedDwgFile.value,
            layerName: dwgLayerName.value || "0",
        })
        .then(async (result) => {
            extractDwgDialogVisible.value = false;
            const layout = result?.layout;
            if (!layout) {
                ElMessage.error(t('stationLayout.editor.dwg.noData'));
                return;
            }

            validateStationLayoutJson(layout);
            stationLayoutEditorRef.value?.clearElements();
            currentStationSchemeId.value = layout?.metadata?.stationSchemeID || currentStationSchemeId.value;
            applyLayoutGridSettings(layout?.metadata?.gridSettings);
            ensureCurrentStationSchemeOption();
            await nextTick();
            stationLayoutEditorRef.value?.loadDataFromJson(layout);
            drawingLoaded.value = true;
            setLayoutSnapshotFromJson(layout);
            setCellsFromLayout(layout);
            ElMessage.success(t('stationLayout.editor.dwg.completed', { count: result?.segmentCount || 0 }));
        })
        .catch((err) => {
            ElMessage.error(t('stationLayout.editor.dwg.failed') + getHttpErrorMessage(err, t('stationLayout.editor.common.unknownError')));
        })
        .finally(() => {
            extractingDwg.value = false;
        });
}

onMounted(() => {
    document.addEventListener("keydown", handleStationLayoutKeydown);
    document.addEventListener("keyup", handleStationLayoutKeyup);
    window.addEventListener("blur", restoreF4HoldEditMode);
    window.addEventListener("beforeunload", handleLayoutBeforeUnload);
    loadStationSchemes();
    getData();
});

onBeforeUnmount(() => {
    cancelFineRotation();
    chooseLayoutLeave('cancel');
    layoutLoadVersion += 1;
    schemeListLoadVersion++;
    activationVersion++;
    cancelLoadedLayoutFit();
    document.removeEventListener("keydown", handleStationLayoutKeydown);
    document.removeEventListener("keyup", handleStationLayoutKeyup);
    window.removeEventListener("blur", restoreF4HoldEditMode);
    window.removeEventListener("beforeunload", handleLayoutBeforeUnload);
});

watch(() => props.active, active => {
    if (active) void refreshOnActivation();
    else {
        objectSearchVisible.value = false;
        activationVersion++;
    }
});
watch([savingData, importingData], ([saving, importing]) => {
    if (!saving && !importing && activationRefreshPending && props.active) void refreshOnActivation();
});

watch(
    () => props.selectedInstanceId,
    () => {
        objectSearchVisible.value = false;
        stationSchemeManagerVisible.value = false;
        resetStationSchemeDraft();
        cancelStationSchemeEdit();
        currentStationSchemeId.value = props.stationSchemeId || "";
        stationSchemeOptions.value = [];
        routeNodePickTarget.value = "";
        clearRouteSearchResult();
        resetCells();
        setLayoutSnapshotFromJson({});
        loadStationSchemes();
        getData();
    }
);

watch(currentStationSchemeId, (stationSchemeId) => {
    objectSearchVisible.value = false;
    actualCoordinatePreview.value = false;
    focusedCoordinateNodeId.value = "";
    coordinateFocusVersion += 1;
    emit('update:stationSchemeId', stationSchemeId);
}, { flush: 'sync' });

watch(() => props.stationSchemeId, (stationSchemeId) => {
    if (stationSchemeId === undefined || stationSchemeId === currentStationSchemeId.value) return;
    currentStationSchemeId.value = stationSchemeId;
    if (stationSchemeId) {
        ensureCurrentStationSchemeOption();
        handleStationSchemeChange(stationSchemeId);
        void loadStationSchemes();
    } else {
        layoutLoadVersion += 1;
        loadingData.value = false;
        cancelLoadedLayoutFit();
        stationLayoutEditorRef.value?.clearElements();
        routeNodePickTarget.value = "";
        clearRouteSearchResult();
        resetCells();
        setLayoutSnapshotFromJson({});
    }
});

watch(
    () => props.readonly,
    (readonly) => {
        if (!readonly) return;
        f4HoldPreviousEditMode = null;
        setSelectMode();
        cellLinkPickMode.value = false;
        bindingCorrectionDialogVisible.value = false;
        extractDwgDialogVisible.value = false;
        resetStationSchemeDraft();
        cancelStationSchemeEdit();
    },
    { immediate: true }
);
defineExpose({ exportJson, importJson, confirmLeave });
</script>

<template>
    <div ref="stationLayoutPageRef" v-loading="loadingData || savingData || importingData" :inert="savingData" class="station-layout-page">
        <StationLayoutEditToolbar v-model:density="editToolbarDensity" :translate="t">
            <template #context>
                <div class="station-scheme-control-row">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.menu.stationScheme') }}</span>
                    <el-select :model-value="currentStationSchemeId" size="small" filterable
                        class="station-scheme-select" :loading="loadingStationSchemes"
                        :disabled="!props.selectedInstanceId || loadingStationSchemes || loadingData || savingData"
                        :placeholder="t('stationLayout.placeholders.selectStationScheme')"
                        @update:model-value="selectStationScheme">
                        <el-option v-for="option in stationSchemeOptions" :key="option.id"
                            :label="option.id === unavailableStationSchemeId ? t('stationLayout.placeholders.missingStationScheme') : formatStationSchemeLabel(option)"
                            :value="option.id" :disabled="option.id === unavailableStationSchemeId" />
                    </el-select>
                    <el-button size="small" :icon="Grid"
                        :disabled="!props.selectedInstanceId || loadingStationSchemes || loadingData || savingData"
                        @click.stop="openStationSchemeManager">
                        {{ t('stationLayout.schemeManager.manage') }}
                    </el-button>
                </div>
            </template>

            <template #primary>
                <el-radio-group v-model="activeEditMode" class="mode-toggle" size="small" :disabled="layoutReadonly"
                    @change="handleEditModeChange">
                    <el-radio-button :value="0" :title="t('stationLayout.mode.moveNodesHint')">
                        <el-icon><Pointer /></el-icon>
                        <span>{{ t('stationLayout.mode.select') }}</span>
                    </el-radio-button>
                    <el-radio-button :value="1">
                        <el-icon><EditPen /></el-icon>
                        <span>{{ t('stationLayout.mode.draw') }}</span>
                    </el-radio-button>
                </el-radio-group>
            </template>

            <template #actions>
                <el-button-group>
                    <el-button size="small" :icon="RefreshLeft" :disabled="props.readonly" @click="revoke">
                        {{ t('stationLayout.menu.undo') }}
                    </el-button>
                    <el-button size="small" :icon="RefreshRight" :disabled="props.readonly" @click="redo">
                        {{ t('stationLayout.menu.redo') }}
                    </el-button>
                </el-button-group>
                <el-button size="small" :icon="Search" @click="openObjectSearch"
                    :disabled="!currentStationSchemeId || loadingData || importingData || savingData">
                    {{ t('stationLayout.objectSearch.title') }}
                </el-button>
                <el-button size="small" :icon="Aim" @click="fitFullLayout">
                    {{ t('stationLayout.tools.fitFullView') }}
                </el-button>
                <el-button size="small" :icon="ZoomIn"
                    :type="stationLayoutEditorRef?.freeZoomActive ? 'primary' : 'default'"
                    :aria-pressed="!!stationLayoutEditorRef?.freeZoomActive"
                    :title="t('stationLayout.tools.freeZoomHint')" @click="toggleLayoutFreeZoom">
                    {{ t('stationLayout.tools.freeZoom') }}
                </el-button>
                <el-button size="small" :icon="MapLocation" :disabled="!canImportOsm" @click="osmHelperVisible = true">
                    {{ t('stationLayout.osm.title') }}
                </el-button>
                <el-dropdown v-if="editToolbarDensity === 'compact'" trigger="click" @command="handleFileToolbarCommand">
                    <el-button size="small" :icon="Download">
                        {{ t('stationLayout.menu.file') }}
                        <el-icon class="el-icon--right"><ArrowDown /></el-icon>
                    </el-button>
                    <template #dropdown>
                        <el-dropdown-menu>
                            <el-dropdown-item command="load">{{ t('stationLayout.menu.loadData') }}</el-dropdown-item>
                            <el-dropdown-item command="importJson" :disabled="layoutReadonly">{{ t('stationLayout.menu.importJson') }}</el-dropdown-item>
                            <el-dropdown-item command="exportJson">{{ t('stationLayout.menu.exportJson') }}</el-dropdown-item>
                            <el-dropdown-item command="extractDwg" :disabled="layoutReadonly">{{ t('stationLayout.menu.extractDwg') }}</el-dropdown-item>
                        </el-dropdown-menu>
                    </template>
                </el-dropdown>
                <el-button type="primary" size="small" :icon="Upload" :loading="savingData"
                    :disabled="props.readonly" @click="saveData">
                    {{ t('stationLayout.menu.saveData') }}
                </el-button>
            </template>

            <template #essential>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.drawingObject') }}</span>
                    <el-button-group>
                        <el-button size="small" :icon="Minus" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('l')"
                            @click="setDrawingObject('l')">{{ t('stationLayout.draw.line') }}</el-button>
                        <el-button size="small" :icon="Location" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('n')"
                            @click="setDrawingObject('n')">{{ t('stationLayout.draw.node') }}</el-button>
                        <el-dropdown ref="signalDropdownRef" trigger="click" :disabled="layoutReadonly || isSelectMode"
                            @command="setDrawingSignalType">
                            <el-button size="small" :icon="Bell" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('s')"
                                @click="setDrawingObject('s')">
                                <span class="drawing-object-button-label">{{ drawingSignalButtonLabel }}</span>
                                <el-icon class="el-icon--right"><ArrowDown /></el-icon>
                            </el-button>
                            <template #dropdown>
                                <el-dropdown-menu class="drawing-object-dropdown-menu">
                                    <template v-for="(group, groupIndex) in drawingSignalMenuGroups" :key="group.value">
                                        <el-dropdown-item v-if="group.showLabel" disabled class="drawing-option-group-label"
                                            :divided="groupIndex > 0">{{ group.label }}</el-dropdown-item>
                                        <el-dropdown-item v-for="option in group.options" :key="option.value"
                                            :command="option.value">{{ option.label }}</el-dropdown-item>
                                    </template>
                                </el-dropdown-menu>
                            </template>
                        </el-dropdown>
                        <el-button size="small" :icon="Switch" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('w')"
                            @click="setDrawingObject('w')">{{ t('stationLayout.draw.switch') }}</el-button>
                        <el-button size="small" :icon="Filter" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('i')"
                            @click="setDrawingObject('i')">{{ t('stationLayout.draw.insulation') }}</el-button>
                        <el-button size="small" :icon="Guide" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('r')"
                            @click="setDrawingObject('r')">{{ t('stationLayout.draw.route') }}</el-button>
                        <el-dropdown trigger="click" :disabled="layoutReadonly || isSelectMode" @command="setDrawingBufferStopOption">
                            <el-button size="small" :icon="Stopwatch" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('e')"
                                @click="setDrawingObject('e')">
                                <span class="drawing-object-button-label">{{ drawingBufferStopButtonLabel }}</span>
                                <el-icon class="el-icon--right"><ArrowDown /></el-icon>
                            </el-button>
                            <template #dropdown>
                                <el-dropdown-menu>
                                    <template v-for="(typeOption, typeIndex) in bufferStopTypeOptions" :key="typeOption.value">
                                        <el-dropdown-item disabled class="drawing-option-group-label" :divided="typeIndex > 0">
                                            {{ typeOption.label }}
                                        </el-dropdown-item>
                                        <el-dropdown-item v-for="directionOption in bufferStopDirectionOptions"
                                            :key="`${typeOption.value}-${directionOption.value}`"
                                            :command="{ type: typeOption.value, direction: directionOption.value }">
                                            {{ directionOption.label }}
                                        </el-dropdown-item>
                                    </template>
                                </el-dropdown-menu>
                            </template>
                        </el-dropdown>
                        <el-button size="small" :icon="Platform" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('p')"
                            @click="setDrawingObject('p')">{{ t('stationLayout.draw.platform') }}</el-button>
                        <el-button size="small" :icon="EditPen" :disabled="layoutReadonly || isSelectMode" :type="getDrawingButtonType('a')"
                            @click="setDrawingObject('a')">{{ t('stationLayout.draw.annotation') }}</el-button>
                    </el-button-group>
                </div>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.selection') }}</span>
                    <el-button-group>
                        <el-button size="small" :icon="CopyDocument" :disabled="!canCopyElements"
                            :title="t('stationLayout.clipboard.copyHint')" @click="copySelectedElements">
                            {{ t('stationLayout.clipboard.copy') }}
                        </el-button>
                        <el-button size="small" :icon="DocumentAdd" :disabled="!canPasteElements"
                            :type="stationLayoutEditorRef?.pasteActive ? 'primary' : 'default'"
                            :aria-pressed="!!stationLayoutEditorRef?.pasteActive" :title="t('stationLayout.clipboard.pasteHint')"
                            @click="stationLayoutEditorRef?.pasteActive ? stationLayoutEditorRef.cancelPaste() : pasteFromProjectClipboard()">
                            {{ t('stationLayout.clipboard.paste') }}
                        </el-button>
                        <el-popover v-model:visible="clipboardVisible" trigger="click" placement="bottom-start"
                            :width="216" :title="t('stationLayout.clipboard.title')">
                            <template #reference>
                                <el-button size="small" :icon="ArrowDown" :disabled="!props.selectedInstanceId"
                                    :title="t('stationLayout.clipboard.title')" :aria-label="t('stationLayout.clipboard.title')"
                                    :aria-expanded="clipboardVisible" />
                            </template>
                            <template v-if="clipboardCounts.length">
                                <dl class="clipboard-counts">
                                    <div v-for="row in clipboardCounts" :key="row.kind">
                                        <dt>{{ row.label }}</dt><dd>{{ row.count }}</dd>
                                    </div>
                                </dl>
                                <el-button type="primary" size="small" :disabled="!canPasteElements" @click="pasteFromProjectClipboard">
                                    {{ t('stationLayout.clipboard.place') }}
                                </el-button>
                            </template>
                            <span v-else>{{ t('stationLayout.clipboard.empty') }}</span>
                        </el-popover>
                        <el-button size="small" :icon="CircleClose" @click="clearSelection">
                            {{ t('stationLayout.menu.clearSelection') }}
                        </el-button>
                        <el-button size="small" :icon="Delete" type="danger" plain :disabled="layoutReadonly"
                            @click="deleteSelection">
                            {{ t('stationLayout.menu.deleteSelection') }}
                        </el-button>
                    </el-button-group>
                </div>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.display') }}</span>
                    <el-popover v-model:visible="fineRotationVisible" trigger="click" placement="bottom-start"
                        width="min(380px, calc(100vw - 24px))" :disabled="!canStartFineRotation" :hide-after="0">
                        <template #reference>
                            <el-button size="small" :icon="Compass" :disabled="!canStartFineRotation"
                                :type="fineRotationVisible ? 'primary' : 'default'" :aria-expanded="fineRotationVisible">
                                {{ t('stationLayout.fineRotation.title') }}
                            </el-button>
                        </template>
                        <div class="fine-rotation-panel">
                            <p class="fine-rotation-hint">{{ t('stationLayout.fineRotation.hint') }}</p>
                            <div class="fine-rotation-control">
                                <div class="fine-rotation-heading">
                                    <span>{{ t('stationLayout.fineRotation.angle') }}</span>
                                    <output>{{ formatFineRotationAngle(fineRotationAngle) }}</output>
                                </div>
                                <el-slider :model-value="fineRotationAngle" :min="-3" :max="3" :step="0.01"
                                    :aria-label="t('stationLayout.fineRotation.angle')" :format-tooltip="formatFineRotationAngle"
                                    @update:model-value="previewFineRotation" />
                                <div class="fine-rotation-range" aria-hidden="true"><span>−3°</span><span>0°</span><span>+3°</span></div>
                            </div>
                            <div v-for="axis in ['x', 'y']" :key="axis" class="fine-rotation-control">
                                <div class="fine-rotation-heading">
                                    <span>{{ t(`stationLayout.fineRotation.scale.${axis}`) }}</span>
                                    <output>{{ formatFineScalePercent(fineScalePercent[axis]) }}</output>
                                </div>
                                <el-slider :model-value="fineScalePercent[axis]" :min="95" :max="150" :step="0.01"
                                    :aria-label="t(`stationLayout.fineRotation.scale.${axis}`)" :format-tooltip="formatFineScalePercent"
                                    @update:model-value="previewFineScale(axis, $event)" />
                                <div class="fine-rotation-range" aria-hidden="true"><span>95%</span><span>150%</span></div>
                            </div>
                            <div class="fine-rotation-actions">
                                <el-button size="small" @click="cancelFineRotation">{{ t('stationLayout.editor.common.cancel') }}</el-button>
                                <el-button size="small" type="primary" @click="stationLayoutEditorRef?.commitFineRotation()">
                                    {{ t('stationLayout.fineRotation.apply') }}
                                </el-button>
                            </div>
                        </div>
                    </el-popover>
                    <el-button size="small" :icon="Aim" :type="actualCoordinatePreview ? 'primary' : 'default'"
                        :aria-pressed="actualCoordinatePreview" :disabled="!currentStationSchemeId"
                        @click="toggleActualCoordinatePreview">
                        {{ t(actualCoordinatePreview ? 'stationLayout.coordinates.restore' : 'stationLayout.coordinates.preview') }}
                    </el-button>
                    <div class="station-toolbar-switch-control">
                        <span class="station-toolbar-switch-control__label">{{ t('stationLayout.menu.showGrid') }}</span>
                        <el-switch v-model="showGrid" size="small" />
                    </div>
                    <div class="station-toolbar-switch-control">
                        <span class="station-toolbar-switch-control__label">{{ t('stationLayout.draw.node') }}</span>
                        <el-switch v-model="showNodes" size="small" />
                    </div>
                </div>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.panels') }}</span>
                    <el-button size="small" :icon="Location" :type="coordinatePanelVisible ? 'primary' : 'default'"
                        :aria-pressed="coordinatePanelVisible" :disabled="!currentStationSchemeId"
                        @click="toggleCoordinatePanel">
                        {{ t('stationLayout.coordinates.title') }}
                    </el-button>
                    <el-button size="small" :icon="Magnet" :type="cellPanelVisible ? 'primary' : 'default'"
                        :aria-pressed="cellPanelVisible" @click="toggleCellPanel">
                        {{ t('stationLayout.panels.trackCircuits') }}
                    </el-button>
                    <el-button size="small" :icon="SetUp" :type="equipmentDrawerVisible ? 'primary' : 'default'"
                        :aria-pressed="equipmentDrawerVisible" @click="equipmentDrawerVisible = !equipmentDrawerVisible">
                        {{ t('stationLayout.panels.equipment') }}
                    </el-button>
                </div>
                <div class="station-toolbar-group scale-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.displayScale') }}</span>
                    <div class="scale-slider">
                        <span class="scale-slider-label">{{ t('stationLayout.scale.x') }}</span>
                        <el-slider v-model="layoutScaleX" :min="Math.min(0.25, layoutScaleX)" :max="Math.max(4, layoutScaleX)" :step="0.05" size="small" />
                        <span class="scale-slider-value">{{ layoutScaleXDisplay }}</span>
                    </div>
                    <div class="scale-slider">
                        <span class="scale-slider-label">{{ t('stationLayout.scale.y') }}</span>
                        <el-slider v-model="layoutScaleY" :min="Math.min(0.25, layoutScaleY)" :max="Math.max(4, layoutScaleY)" :step="0.05" size="small" />
                        <span class="scale-slider-value">{{ layoutScaleYDisplay }}</span>
                    </div>
                </div>
            </template>

            <template #advanced>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.menu.file') }}</span>
                    <el-button-group>
                        <el-button size="small" :icon="Download" @click="getData">{{ t('stationLayout.menu.loadData') }}</el-button>
                        <el-button size="small" :icon="Upload" :disabled="layoutReadonly"
                            @click="openImportJsonFile">{{ t('stationLayout.menu.importJson') }}</el-button>
                        <el-button size="small" :icon="Download" @click="exportJsonFile">{{ t('stationLayout.menu.exportJson') }}</el-button>
                        <el-button size="small" :icon="Download" :disabled="layoutReadonly"
                            @click="openExtractDwgDialog">{{ t('stationLayout.menu.extractDwg') }}</el-button>
                    </el-button-group>
                </div>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.snapping') }}</span>
                    <div class="station-toolbar-switch-control">
                        <span class="station-toolbar-switch-control__label">{{ t('stationLayout.menu.gridSnap') }}</span>
                        <el-switch v-model="mouseSnap" size="small" @change="mouseGridSnapChange" />
                    </div>
                    <div class="station-toolbar-switch-control">
                        <span class="station-toolbar-switch-control__label">{{ t('stationLayout.menu.objectSnap') }}</span>
                        <el-switch v-model="objectSnap" size="small" @change="mouseObjectSnapChange" />
                    </div>
                    <div class="toolbar-field-item">
                        <span class="toolbar-group-label">{{ t('stationLayout.menu.snapDistance') }}</span>
                        <el-input-number :model-value="objectSnapDistance" :value-on-clear="objectSnapDistance" @change="commitNumber($event, value => { objectSnapDistance = value })" size="small" :min="0" :max="200" :step="1"
                            controls-position="right" :disabled="!objectSnap" />
                    </div>
                    <div class="toolbar-field-item">
                        <span class="toolbar-group-label">{{ t('stationLayout.menu.gridSpacing') }}</span>
                        <el-input-number :model-value="gridSpacing" :value-on-clear="gridSpacing" @change="commitNumber($event, value => { gridSpacing = value })" size="small" :min="1" :max="500" :step="1"
                            controls-position="right" />
                    </div>
                </div>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.topology') }}</span>
                    <el-radio-group v-model="topologyGenerationMode" size="small" :disabled="layoutReadonly">
                        <el-radio-button value="auto">{{ t('stationLayout.topology.auto') }}</el-radio-button>
                        <el-radio-button value="manual">{{ t('stationLayout.topology.manual') }}</el-radio-button>
                    </el-radio-group>
                    <div class="toolbar-field-item" :title="t('stationLayout.menu.nodeMergeToleranceHint')">
                        <span class="toolbar-group-label">{{ t('stationLayout.menu.nodeMergeTolerance') }}</span>
                        <el-input-number :model-value="nodeMergeTolerance" :value-on-clear="nodeMergeTolerance" size="small" :min="0" :step="1"
                            :aria-label="t('stationLayout.menu.nodeMergeTolerance')"
                            controls-position="right" :disabled="layoutReadonly"
                            @change="commitNumber($event, value => { nodeMergeTolerance = value })" />
                    </div>
                    <div class="station-toolbar-switch-control">
                        <span class="station-toolbar-switch-control__label">{{ t('stationLayout.tools.showCrossPoint') }}</span>
                        <el-switch v-model="showCrossPoints" size="small" :aria-label="t('stationLayout.tools.showCrossPoint')"
                            :disabled="layoutReadonly || !stationLayoutEditorRef" />
                    </div>
                    <el-button-group>
                        <el-button size="small" :icon="Connection" :disabled="layoutReadonly" @click="snapLine">{{ t('stationLayout.tools.snapLine') }}</el-button>
                        <el-button size="small" :icon="Scissor" :disabled="layoutReadonly" @click="autoSeparateLine">{{ t('stationLayout.tools.separateLine') }}</el-button>
                        <el-button size="small" :icon="Share" :disabled="layoutReadonly" @click="autoGenerateNode">{{ t('stationLayout.tools.generateNode') }}</el-button>
                        <el-button size="small" :icon="Share" :disabled="layoutReadonly" @click="autoMergeNode">{{ t('stationLayout.tools.mergeNodes') }}</el-button>
                        <el-button size="small" :icon="SetUp" :disabled="layoutReadonly" @click="autoGenerateSwitch">{{ t('stationLayout.tools.generateSwitch') }}</el-button>
                        <el-button size="small" :icon="Connection" :disabled="layoutReadonly" @click="autoGenerateCurve">{{ t('stationLayout.tools.generateCurve') }}</el-button>
                        <el-button size="small" :icon="Connection" :disabled="layoutReadonly"
                            @click="openEquipmentBindingCorrectionDialog">{{ t('stationLayout.tools.correctBindings') }}</el-button>
                    </el-button-group>
                </div>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.pathTest') }}</span>
                    <el-button size="small" :icon="Guide" :type="routeTesterVisible ? 'primary' : 'default'" @click="toggleRouteTester">{{ t('stationLayout.tools.searchPath') }}</el-button>
                </div>
                <div class="station-toolbar-group">
                    <span class="station-toolbar-group__label">{{ t('stationLayout.group.display') }}</span>
                    <div class="station-toolbar-switch-control">
                        <span class="station-toolbar-switch-control__label">{{ t('stationLayout.group.curveDisplay') }}</span>
                        <el-switch v-model="showCurveArc" size="small" />
                        <span class="station-toolbar-switch-control__state">
                            {{ showCurveArc ? t('stationLayout.curveDisplay.arc') : t('stationLayout.curveDisplay.tangent') }}
                        </span>
                    </div>
                    <div class="station-toolbar-switch-control">
                        <span class="station-toolbar-switch-control__label">{{ t('stationLayout.menu.showCellNames') }}</span>
                        <el-switch v-model="showCellNames" size="small" />
                    </div>
                    <el-button size="small" :icon="SetUp" @click="layoutStyleDialogVisible = true">{{ t('stationLayout.tools.displayStyle') }}</el-button>
                </div>
            </template>
        </StationLayoutEditToolbar>
        <OsmHelperDialog v-model="osmHelperVisible" :translate="t" @import="importOsmTracks" />
        <input ref="importJsonFileInputRef" type="file" accept=".json,application/json" class="hidden-file-input"
            :disabled="layoutReadonly"
            @change="handleImportJsonFileChange" />

        <el-dialog v-model="objectSearchVisible" :title="t('stationLayout.objectSearch.title')"
            width="min(400px, 92vw)" append-to-body @opened="objectSearchInput?.focus()">
            <form @submit.prevent="searchObjectById">
                <div class="object-search-controls">
                    <el-input ref="objectSearchInput" v-model="searchObjectId" clearable
                        :aria-label="t('stationLayout.objectSearch.id')" :placeholder="t('stationLayout.objectSearch.placeholder')"
                        @input="clearObjectSearchResults" />
                    <el-button type="primary" native-type="submit">{{ t('stationLayout.objectSearch.find') }}</el-button>
                </div>
                <p v-if="objectSearchError" role="status" class="object-search-feedback">
                    {{ t(`stationLayout.objectSearch.${objectSearchError}`, { id: String(searchObjectId ?? '').trim() }) }}
                </p>
                <template v-if="objectSearchMatches.length">
                    <p role="status" class="object-search-feedback">{{ t('stationLayout.objectSearch.multiple') }}</p>
                    <ul class="object-search-results">
                        <li v-for="match in objectSearchMatches" :key="match.kind">
                            <el-button @click="selectSearchResult(match)">{{ searchKindLabels[match.kind] }} · {{ match.id }}</el-button>
                        </li>
                    </ul>
                </template>
            </form>
        </el-dialog>

        <el-dialog :model-value="leaveDialogVisible" :title="t('stationLayout.leave.title')" width="min(440px, 92vw)"
            append-to-body @update:model-value="visible => { if (!visible) chooseLayoutLeave('cancel') }">
            <p>{{ t('stationLayout.leave.message') }}</p>
            <template #footer>
                <el-button @click="chooseLayoutLeave('cancel')">{{ t('stationLayout.leave.stay') }}</el-button>
                <el-button @click="chooseLayoutLeave('discard')">{{ t('stationLayout.leave.discard') }}</el-button>
                <el-button type="primary" @click="chooseLayoutLeave('save')">{{ t('stationLayout.leave.save') }}</el-button>
            </template>
        </el-dialog>

        <el-dialog v-model="stationSchemeManagerVisible" :title="t('stationLayout.schemeManager.title')" width="760px"
            :close-on-click-modal="false" :close-on-press-escape="!stationSchemeManagerSaving"
            :show-close="!stationSchemeManagerSaving" @closed="resetStationSchemeDraft(); cancelStationSchemeEdit()">
            <div class="station-scheme-manager">
                <div class="station-scheme-create-row">
                    <el-button type="primary" size="small"
                        :disabled="layoutReadonly || loadingStationSchemes || stationSchemeManagerSaving || !!stationSchemeDraft || !!editingStationSchemeOriginalId"
                        @click="startNewStationScheme">
                        {{ t('stationLayout.schemeManager.add') }}
                    </el-button>
                </div>
                <el-table :data="stationSchemeManagerRows" v-loading="loadingStationSchemes || stationSchemeManagerSaving"
                    :row-key="row => row.isDraft ? 'draft' : row.id" height="360" class="station-scheme-table">
                    <el-table-column prop="id" :label="t('stationLayout.schemeManager.id')" width="220">
                        <template #default="{ row }">
                            <el-tag v-if="row.isDraft" type="info" size="small">{{ t('stationLayout.schemeManager.pendingSave') }}</el-tag>
                            <span v-else>{{ row.id }}</span>
                        </template>
                    </el-table-column>
                    <el-table-column prop="name" :label="t('stationLayout.schemeManager.name')">
                        <template #default="{ row }">
                            <el-input v-if="row.isDraft" ref="stationSchemeDraftInputRef"
                                v-model="row.name" size="small" maxlength="100"
                                :disabled="layoutReadonly || stationSchemeManagerSaving"
                                :placeholder="t('stationLayout.schemeManager.namePlaceholder')" @keyup.enter="createStationScheme" />
                            <el-input v-else-if="editingStationSchemeOriginalId === row.id"
                                v-model="editingStationSchemeForm.name" size="small" maxlength="100"
                                :disabled="layoutReadonly || stationSchemeManagerSaving" @keyup.enter="saveStationSchemeEdit" />
                            <span v-else>{{ row.name || row.id }}</span>
                        </template>
                    </el-table-column>
                    <el-table-column :label="t('stationLayout.schemeManager.operation')" width="240">
                        <template #default="{ row }">
                            <div v-if="row.isDraft" class="station-scheme-actions">
                                <el-button type="success" size="small" :disabled="layoutReadonly || stationSchemeManagerSaving"
                                    @click="createStationScheme">{{ t('stationLayout.schemeManager.save') }}</el-button>
                                <el-button size="small" :disabled="stationSchemeManagerSaving"
                                    @click="resetStationSchemeDraft">{{ t('stationLayout.schemeManager.cancel') }}</el-button>
                            </div>
                            <div v-else-if="editingStationSchemeOriginalId === row.id" class="station-scheme-actions">
                                <el-button type="success" size="small" :disabled="layoutReadonly || stationSchemeManagerSaving"
                                    @click="saveStationSchemeEdit">
                                    {{ t('stationLayout.schemeManager.save') }}
                                </el-button>
                                <el-button size="small" :disabled="stationSchemeManagerSaving" @click="cancelStationSchemeEdit">
                                    {{ t('stationLayout.schemeManager.cancel') }}
                                </el-button>
                            </div>
                            <div v-else class="station-scheme-actions">
                                <el-button type="primary" size="small" :disabled="layoutReadonly || stationSchemeManagerSaving || !!stationSchemeDraft || !!editingStationSchemeOriginalId"
                                    @click="startEditStationScheme(row)">
                                    {{ t('stationLayout.schemeManager.edit') }}
                                </el-button>
                                <el-button size="small" :disabled="layoutReadonly || stationSchemeManagerSaving || !!stationSchemeDraft || !!editingStationSchemeOriginalId"
                                    @click="copyStationScheme(row)">{{ t('stationLayout.schemeManager.copy') }}</el-button>
                                <el-button type="danger" size="small" :disabled="layoutReadonly || stationSchemeManagerSaving || !!stationSchemeDraft || !!editingStationSchemeOriginalId"
                                    @click="deleteStationScheme(row)">
                                    {{ t('stationLayout.schemeManager.delete') }}
                                </el-button>
                            </div>
                        </template>
                    </el-table-column>
                </el-table>
            </div>
            <template #footer>
                <el-button :disabled="stationSchemeManagerSaving" @click="stationSchemeManagerVisible = false">
                    {{ t('stationLayout.schemeManager.close') }}
                </el-button>
            </template>
        </el-dialog>

        <el-dialog v-model="bindingCorrectionDialogVisible" :title="t('stationLayout.editor.binding.title')" width="860px"
            :close-on-click-modal="false" @closed="handleBindingCorrectionDialogClosed">
            <div class="binding-correction-dialog">
                <div class="binding-correction-summary">
                    {{ t('stationLayout.editor.binding.summary', { count: bindingCorrectionRows.length }) }}
                    <span v-if="bindingCorrectionPlan?.unmatchedCount > 0">
                        {{ t('stationLayout.editor.binding.skipped', { count: bindingCorrectionPlan.unmatchedCount }) }}
                    </span>
                </div>
                <el-table ref="bindingCorrectionTableRef" :data="bindingCorrectionRows" row-key="key" size="small"
                    height="360" @selection-change="handleBindingCorrectionSelectionChange">
                    <el-table-column type="selection" width="48" />
                    <el-table-column :label="t('stationLayout.equipment.type')" width="110">
                        <template #default="{ row }">{{ equipmentKindLabels[row.kind] || row.kindLabel }}</template>
                    </el-table-column>
                    <el-table-column :label="t('stationLayout.equipment.generic')" min-width="160" show-overflow-tooltip>
                        <template #default="{ row }">
                            <span>{{ row.equipmentName || row.equipmentId }}</span>
                        </template>
                    </el-table-column>
                    <el-table-column prop="previousBindingNodeID" :label="t('stationLayout.editor.binding.previous')" width="150" />
                    <el-table-column prop="nextBindingNodeID" :label="t('stationLayout.editor.binding.next')" width="140" />
                    <el-table-column :label="t('stationLayout.editor.binding.position')" width="150">
                        <template #default="{ row }">
                            <span>({{ row.position?.x }}, {{ row.position?.y }})</span>
                        </template>
                    </el-table-column>
                </el-table>
            </div>
            <template #footer>
                <div class="binding-correction-footer">
                    <span>{{ t('stationLayout.editor.binding.selected', { selected: selectedBindingCorrectionRows.length, total: bindingCorrectionRows.length }) }}</span>
                    <div class="binding-correction-actions">
                        <el-button @click="closeBindingCorrectionDialog">{{ t('stationLayout.editor.common.cancel') }}</el-button>
                        <el-button type="primary" :disabled="layoutReadonly || selectedBindingCorrectionRows.length === 0"
                            @click="applySelectedBindingCorrections">
                            {{ t('stationLayout.editor.binding.confirm') }}
                        </el-button>
                    </div>
                </div>
            </template>
        </el-dialog>

        <el-dialog v-model="layoutStyleDialogVisible" :title="t('stationLayout.editor.styles.title')" width="920px" class="layout-style-dialog"
            :close-on-click-modal="false">
            <el-form :disabled="layoutReadonly">
            <el-tabs>
                <el-tab-pane :label="t('stationLayout.editor.styles.text')">
                    <div class="layout-style-table">
                        <div class="layout-style-table-header">{{ t('stationLayout.editor.styles.object') }}</div>
                        <div class="layout-style-table-header">{{ t('stationLayout.editor.styles.size') }}</div>
                        <div class="layout-style-table-header">{{ t('stationLayout.editor.styles.font') }}</div>
                        <div class="layout-style-table-header">{{ t('stationLayout.editor.styles.weight') }}</div>
                        <div class="layout-style-table-header">{{ t('stationLayout.editor.styles.style') }}</div>
                        <div class="layout-style-table-header">{{ t('stationLayout.editor.styles.color') }}</div>
                        <template v-for="row in layoutTextStyleRows" :key="row.key">
                            <div class="layout-style-label">{{ row.label }}</div>
                            <el-input-number :model-value="layoutDisplayStyles[row.key].fontSize" :value-on-clear="layoutDisplayStyles[row.key].fontSize" @change="commitNumber($event, value => { layoutDisplayStyles[row.key].fontSize = value })" size="small" :min="6"
                                :max="48" :step="1" controls-position="right" />
                            <el-select v-model="layoutDisplayStyles[row.key].fontFamily" size="small">
                                <el-option v-for="fontFamily in annotationFontFamilyOptions" :key="fontFamily"
                                    :label="fontFamily" :value="fontFamily" />
                            </el-select>
                            <el-select v-model="layoutDisplayStyles[row.key].fontWeight" size="small">
                                <el-option v-for="item in annotationFontWeightOptions" :key="item.value"
                                    :label="item.label" :value="item.value" />
                            </el-select>
                            <el-select v-model="layoutDisplayStyles[row.key].fontStyle" size="small">
                                <el-option v-for="item in annotationFontStyleOptions" :key="item.value"
                                    :label="item.label" :value="item.value" />
                            </el-select>
                            <el-color-picker v-model="layoutDisplayStyles[row.key].color" size="small"
                                show-alpha />
                        </template>
                    </div>
                </el-tab-pane>
                <el-tab-pane :label="t('stationLayout.editor.styles.equipment')">
                    <div class="layout-style-grid">
                        <section class="layout-style-section">
                            <h4>{{ t('stationLayout.editor.styles.track') }}</h4>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.weight') }}</span>
                                <el-input-number :model-value="layoutDisplayStyles.track.strokeWidth" :value-on-clear="layoutDisplayStyles.track.strokeWidth" @change="commitNumber($event, value => { layoutDisplayStyles.track.strokeWidth = value })" size="small" :min="0.5"
                                    :max="12" :step="0.5" controls-position="right" />
                            </div>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.color') }}</span>
                                <el-color-picker v-model="layoutDisplayStyles.track.color" size="small" show-alpha />
                            </div>
                        </section>
                        <section class="layout-style-section">
                            <h4>{{ t('stationLayout.editor.styles.curve') }}</h4>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.weight') }}</span>
                                <el-input-number :model-value="layoutDisplayStyles.curve.strokeWidth" :value-on-clear="layoutDisplayStyles.curve.strokeWidth" @change="commitNumber($event, value => { layoutDisplayStyles.curve.strokeWidth = value })" size="small" :min="0.5"
                                    :max="12" :step="0.5" controls-position="right" />
                            </div>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.color') }}</span>
                                <el-color-picker v-model="layoutDisplayStyles.curve.color" size="small" show-alpha />
                            </div>
                        </section>
                        <section class="layout-style-section">
                            <h4>{{ t('stationLayout.editor.styles.platform') }}</h4>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.weight') }}</span>
                                <el-input-number :model-value="layoutDisplayStyles.platform.strokeWidth" :value-on-clear="layoutDisplayStyles.platform.strokeWidth" @change="commitNumber($event, value => { layoutDisplayStyles.platform.strokeWidth = value })" size="small"
                                    :min="0.5" :max="12" :step="0.5" controls-position="right" />
                            </div>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.color') }}</span>
                                <el-color-picker v-model="layoutDisplayStyles.platform.color" size="small" show-alpha />
                            </div>
                        </section>
                        <section class="layout-style-section">
                            <h4>{{ t('stationLayout.draw.signal') }}</h4>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.size') }}</span>
                                <el-input-number :model-value="layoutDisplayStyles.signal.scale" :value-on-clear="layoutDisplayStyles.signal.scale" @change="commitNumber($event, value => { layoutDisplayStyles.signal.scale = value })" size="small" :min="0.2"
                                    :max="2" :step="0.05" controls-position="right" />
                            </div>
                        </section>
                        <section class="layout-style-section">
                            <h4>{{ t('stationLayout.draw.switch') }}</h4>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.strokeWidth') }}</span>
                                <el-input-number :model-value="layoutDisplayStyles.switch.strokeWidth" :value-on-clear="layoutDisplayStyles.switch.strokeWidth" @change="commitNumber($event, value => { layoutDisplayStyles.switch.strokeWidth = value })" size="small" :min="1"
                                    :max="16" :step="0.5" controls-position="right" />
                            </div>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.color') }}</span>
                                <el-color-picker v-model="layoutDisplayStyles.switch.color" size="small" show-alpha />
                            </div>
                        </section>
                        <section class="layout-style-section">
                            <h4>{{ t('stationLayout.draw.node') }}</h4>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.size') }}</span>
                                <el-input-number :model-value="layoutDisplayStyles.node.radius" :value-on-clear="layoutDisplayStyles.node.radius" @change="commitNumber($event, value => { layoutDisplayStyles.node.radius = value })" size="small" :min="1"
                                    :max="24" :step="1" controls-position="right" />
                            </div>
                            <div class="layout-style-field">
                                <span>{{ t('stationLayout.editor.styles.color') }}</span>
                                <el-color-picker v-model="layoutDisplayStyles.node.color" size="small" show-alpha />
                            </div>
                        </section>
                    </div>
                </el-tab-pane>
            </el-tabs>
            </el-form>
            <template #footer>
                <el-button :disabled="layoutReadonly"
                    @click="ensureWritable() && resetLayoutDisplayStyles()">{{ t('stationLayout.editor.styles.reset') }}</el-button>
                <el-button type="primary" :loading="savingData" :disabled="layoutReadonly"
                    @click="saveLayoutDisplayStyles">{{ t('stationLayout.editor.common.save') }}</el-button>
                <el-button @click="layoutStyleDialogVisible = false">{{ t('stationLayout.schemeManager.close') }}</el-button>
            </template>
        </el-dialog>

        <div v-if="selectedAnnotation" class="annotation-editor-row">
            <span class="toolbar-group-label">{{ t('stationLayout.editor.annotation.title') }}</span>
            <el-input v-model="selectedAnnotation.text" size="small" class="annotation-text-input"
                :disabled="layoutReadonly"
                @input="updateSelectedAnnotation({ text: selectedAnnotation.text })" />
            <el-select v-model="selectedAnnotation.fontFamily" size="small" class="annotation-font-select"
                :disabled="layoutReadonly"
                @change="updateSelectedAnnotation({ fontFamily: selectedAnnotation.fontFamily })">
                <el-option v-for="fontFamily in annotationFontFamilyOptions" :key="fontFamily" :label="fontFamily"
                    :value="fontFamily" />
            </el-select>
            <el-input-number :model-value="selectedAnnotation.fontSize" :value-on-clear="selectedAnnotation.fontSize" size="small" :min="8" :max="96" :step="1"
                controls-position="right" :disabled="layoutReadonly"
                @change="commitNumber($event, value => { selectedAnnotation.fontSize = value; updateSelectedAnnotation({ fontSize: selectedAnnotation.fontSize }) })" />
            <el-select v-model="selectedAnnotation.fontWeight" size="small" class="annotation-small-select"
                :disabled="layoutReadonly"
                @change="updateSelectedAnnotation({ fontWeight: selectedAnnotation.fontWeight })">
                <el-option v-for="item in annotationFontWeightOptions" :key="item.value" :label="item.label"
                    :value="item.value" />
            </el-select>
            <el-select v-model="selectedAnnotation.fontStyle" size="small" class="annotation-small-select"
                :disabled="layoutReadonly"
                @change="updateSelectedAnnotation({ fontStyle: selectedAnnotation.fontStyle })">
                <el-option v-for="item in annotationFontStyleOptions" :key="item.value" :label="item.label"
                    :value="item.value" />
            </el-select>
            <span class="annotation-field-label">{{ t('stationLayout.editor.annotation.angle') }}</span>
            <el-input-number :model-value="selectedAnnotation.angle" :value-on-clear="selectedAnnotation.angle" size="small" :min="-180" :max="180" :step="5"
                controls-position="right" :disabled="layoutReadonly"
                @change="commitNumber($event, value => { selectedAnnotation.angle = value; updateSelectedAnnotation({ angle: selectedAnnotation.angle }) })" />
            <span class="annotation-field-label">X</span>
            <el-input-number :model-value="selectedAnnotation.position.x" :value-on-clear="selectedAnnotation.position.x" size="small" :step="10" controls-position="right"
                :disabled="layoutReadonly"
                @change="commitNumber($event, value => { selectedAnnotation.position.x = value; updateSelectedAnnotationPosition() })" />
            <span class="annotation-field-label">Y</span>
            <el-input-number :model-value="selectedAnnotation.position.y" :value-on-clear="selectedAnnotation.position.y" size="small" :step="10" controls-position="right"
                :disabled="layoutReadonly"
                @change="commitNumber($event, value => { selectedAnnotation.position.y = value; updateSelectedAnnotationPosition() })" />
        </div>
        <el-alert v-if="actualCoordinatePreview" class="coordinate-preview-hint"
            :title="t('stationLayout.coordinates.previewHint')" type="info" :closable="false" show-icon />
        <div class="station-layout-workspace">
            <div v-if="currentStationSchemeId" class="station-layout-canvas">
                <div ref="stationLayoutEditorFrameRef" class="station-layout-editor-frame">
                    <StationLayoutEditor :translate="t" ref="stationLayoutEditorRef" v-model:display-scale-x="layoutScaleX"
                        v-model:display-scale-y="layoutScaleY" :zoom-viewport="stationLayoutEditorFrameRef"
                        :wheel-zoom-enabled="!loadingData && !importingData && !savingData" @wheel-zoom="cancelLoadedLayoutFit"
                        :pan-enabled="!loadingData && !importingData && !savingData" @pan-start="cancelLoadedLayoutFit"
                        :show-curve-arc="showCurveArc" :show-nodes="showNodes"
                        :show-grid="showGrid" :object-snap-distance="objectSnapDistance"
                        :node-merge-tolerance="nodeMergeTolerance"
                        :readonly="props.readonly"
                        :actual-coordinate-preview="actualCoordinatePreview"
                        :auto-generate-topology="topologyGenerationMode === 'auto'"
                        :grid-spacing="gridSpacing"
                        :display-styles="layoutDisplayStyles"
                        :editor-state="stationLayoutEditorState"
                        :cell-link-membership-counts="cellLinkMembershipCounts"
                        :cells="layoutEditorCells"
                        :show-cell-names="showCellNames"
                        :route-pick-target="routeNodePickTarget"
                        :highlighted-route-link-ids="highlightedEditorLinkIds"
                        :highlighted-route-node-ids="highlightedRouteNodeIds"
                        @selected-annotation-change="handleSelectedAnnotationChange"
                        @selected-equipment-change="handleSelectedEquipmentChange"
                        @node-coordinate-focus="focusNodeActualX"
                        @route-node-pick="handleRouteNodePick"
                        @cell-name-click="handleCellNameClick"
                        @cell-rename="handleCellRename"
                        @topology-rebuilt="handleTopologyRebuilt"
                        @cell-links-change="handleCellLinksChange"
                        @copy-selection-request="copySelectedElements"
                        @paste-selection-request="pasteFromProjectClipboard"
                        @delete-selection-request="deleteSelection" />
                </div>
                <figure v-if="showCrossPoints" class="crosspoint-legend">
                    <figcaption>{{ t('stationLayout.crossPointLegend.title') }}</figcaption>
                    <ul>
                        <li v-for="(label, code) in crossPointLegendLabels" :key="code">
                            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                                <circle class="crosspoint" :class="`rela${code}`" cx="10" cy="10" r="8" />
                            </svg>
                            <span>{{ t(`stationLayout.crossPointLegend.${label}`) }}</span>
                        </li>
                    </ul>
                </figure>
            </div>
            <el-empty v-else class="station-layout-empty"
                :description="t('stationLayout.placeholders.createStationScheme')">
                <el-button v-if="!props.readonly" type="primary"
                    :disabled="!props.selectedInstanceId || loadingStationSchemes || stationSchemeManagerSaving"
                    @click="openNewStationScheme">
                    {{ t('stationLayout.schemeManager.create') }}
                </el-button>
            </el-empty>
            <aside v-if="coordinatePanelVisible" class="equipment-side-panel coordinate-side-panel">
                <div class="equipment-side-panel-header">
                    <div>
                        <div class="equipment-side-panel-title">{{ t('stationLayout.coordinates.title') }}</div>
                        <div class="equipment-side-panel-subtitle">{{ t('stationLayout.coordinates.count', {
                            filled: calibratedNodeCount, total: nodeCoordinateRows.length,
                        }) }}</div>
                    </div>
                    <el-button text size="small" @click="toggleCoordinatePanel">{{ t('stationLayout.schemeManager.close') }}</el-button>
                </div>
                <div class="coordinate-panel-body">
                    <div class="coordinate-panel-hint">{{ t('stationLayout.coordinates.hint') }}</div>
                    <el-table :data="nodeCoordinateRows" row-key="id" size="small" class="coordinate-table"
                        highlight-current-row :current-row-key="focusedCoordinateNodeId"
                        :empty-text="t('stationLayout.coordinates.empty')">
                        <el-table-column prop="id" :label="t('stationLayout.coordinates.node')" min-width="80">
                            <template #default="{ row }">
                                <span>{{ row.id }}</span>
                                <div v-if="row.name" class="equipment-side-panel-subtitle">{{ row.name }}</div>
                            </template>
                        </el-table-column>
                        <el-table-column :label="t('stationLayout.coordinates.equipment')" min-width="130">
                            <template #default="{ row }">
                                <div v-if="row.boundEquipmentNames?.length" class="coordinate-equipment-tags">
                                    <el-tag v-for="(name, index) in row.boundEquipmentNames" :key="index"
                                        size="small" effect="light">{{ name }}</el-tag>
                                </div>
                                <span v-else>—</span>
                            </template>
                        </el-table-column>
                        <el-table-column prop="x" :label="t('stationLayout.coordinates.drawingX')" min-width="90" show-overflow-tooltip />
                        <el-table-column :label="t('stationLayout.coordinates.actualX')" min-width="165">
                            <template #default="{ row }">
                                <el-input-number :model-value="row.actualX ?? null" :controls="false" size="small"
                                    :ref="input => setNodeCoordinateInputRef(row.id, input)"
                                    :aria-label="t('stationLayout.coordinates.inputLabel', { id: row.id })"
                                    :placeholder="t('stationLayout.coordinates.unset')"
                                    :disabled="props.readonly || loadingData || savingData || importingData"
                                    @focus="focusedCoordinateNodeId = row.id"
                                    @change="value => updateNodeActualX(row.id, value)" />
                            </template>
                        </el-table-column>
                    </el-table>
                    <div class="coordinate-panel-hint">{{ t('stationLayout.coordinates.saveHint') }}</div>
                </div>
                <div class="equipment-side-panel-footer">
                    <el-button size="small" :type="actualCoordinatePreview ? 'primary' : 'default'"
                        :aria-pressed="actualCoordinatePreview" @click="toggleActualCoordinatePreview">
                        {{ t(actualCoordinatePreview ? 'stationLayout.coordinates.restore' : 'stationLayout.coordinates.preview') }}
                    </el-button>
                    <el-button size="small" type="primary" :loading="savingData" :disabled="props.readonly"
                        @click="saveData">{{ t('stationLayout.menu.saveData') }}</el-button>
                </div>
            </aside>
            <CellPanelResizer v-if="cellPanelVisible" v-model="cellPanelWidth" :panel="cellPanelRef"
                :active="props.active" :label="t('stationLayout.editor.cells.resizePanel')"
                :hint="t('stationLayout.editor.cells.resizePanelHint')" />
            <aside v-if="cellPanelVisible" ref="cellPanelRef" class="cell-side-panel">
                <div class="cell-side-panel-header">
                    <div>
                        <div class="cell-side-panel-title">{{ t('stationLayout.editor.cells.title') }}</div>
                        <div class="cell-side-panel-subtitle">{{ currentStationSchemeId || t('stationLayout.editor.common.currentScheme') }}</div>
                    </div>
                    <el-button text size="small" @click="toggleCellPanel">{{ t('stationLayout.schemeManager.close') }}</el-button>
                </div>
                <div class="cell-side-panel-body">
                    <section class="cell-panel-section cell-list-section">
                        <div class="cell-panel-section-header">
                            <span>{{ t('stationLayout.editor.cells.list') }}</span>
                            <div class="cell-panel-actions">
                                <el-button size="small" :icon="Magnet" :disabled="layoutReadonly"
                                    @click="autoGenerateCells">{{ t('stationLayout.editor.cells.autoGenerate') }}</el-button>
                                <el-button size="small" type="primary" :disabled="layoutReadonly"
                                    @click="createCell">{{ t('stationLayout.editor.common.add') }}</el-button>
                                <el-button size="small" type="danger" :disabled="layoutReadonly || !selectedCellId"
                                    @click="deleteSelectedCell">
                                    {{ t('stationLayout.editor.common.delete') }}
                                </el-button>
                            </div>
                        </div>
                        <div class="cell-table-wrap">
                            <el-table :data="cells" class="cell-table" size="small" height="100%" row-key="id"
                                highlight-current-row :current-row-key="selectedCellId" @row-click="selectCellRow">
                                <el-table-column label="ID" min-width="88" show-overflow-tooltip>
                                    <template #default="{ row }">
                                        {{ getCellDisplayId(row) }}
                                    </template>
                                </el-table-column>
                                <el-table-column prop="name" :label="t('stationLayout.editor.cells.name')" min-width="96" show-overflow-tooltip />
                                <el-table-column :label="t('stationLayout.editor.cells.links')" width="64">
                                    <template #default="{ row }">
                                        {{ getCellLinkCount(row) }}
                                    </template>
                                </el-table-column>
                            </el-table>
                        </div>
                    </section>

                    <section class="cell-panel-section cell-detail-section">
                        <div class="cell-panel-section-header">
                            <span>{{ t('stationLayout.editor.cells.info') }}</span>
                            <el-button size="small" type="primary" :disabled="layoutReadonly || !selectedCellId"
                                :loading="savingData"
                                @click="saveCellForm">
                                {{ t('stationLayout.editor.common.save') }}
                            </el-button>
                        </div>
                        <div v-if="selectedCellId" class="cell-detail-content">
                            <el-form class="cell-form" label-width="116px" size="small" :disabled="layoutReadonly">
                                <el-form-item :label="t('stationLayout.editor.cells.instance')">
                                    <el-input v-model="cellForm.instanceID" disabled />
                                </el-form-item>
                                <el-form-item :label="t('stationLayout.editor.cells.scheme')">
                                    <el-input v-model="cellForm.stationSchemeID" disabled />
                                </el-form-item>
                                <el-form-item label="ID">
                                    <el-input :model-value="getCellDisplayId(cellForm)" disabled :placeholder="t('stationLayout.editor.cells.idPlaceholder')" />
                                </el-form-item>
                                <el-form-item :label="t('stationLayout.editor.cells.name')">
                                    <el-input v-model="cellForm.name" />
                                </el-form-item>
                                <el-form-item :label="t('stationLayout.editor.cells.links')">
                                    <el-select :model-value="cellFormLinkIds" multiple filterable
                                        @update:model-value="setCellFormLinkIds">
                                        <el-option v-for="link in currentLayoutLinks" :key="String(link.id)"
                                            :label="getLinkLabel(String(link.id))" :value="String(link.id)" />
                                    </el-select>
                                </el-form-item>
                            </el-form>

                            <div class="cell-link-toolbar">
                                <span class="cell-link-toolbar-title">{{ t('stationLayout.editor.cells.links') }}</span>
                                <div class="cell-link-toolbar-actions">
                                    <el-button size="small" :type="cellLinkPickMode ? 'primary' : 'default'"
                                        :disabled="layoutReadonly"
                                        @click="toggleCellLinkPickMode">
                                        {{ t('stationLayout.editor.cells.pickAdd') }}
                                    </el-button>
                                    <el-button size="small" :disabled="layoutReadonly || !selectedCellLinkId"
                                        @click="removeSelectedCellLink">
                                        {{ t('stationLayout.editor.cells.removeCurrent') }}
                                    </el-button>
                                    <el-button size="small" :disabled="layoutReadonly || cellFormLinkIds.length === 0"
                                        @click="clearCellLinks">
                                        {{ t('stationLayout.editor.common.clear') }}
                                    </el-button>
                                </div>
                            </div>

                            <el-tabs v-if="cellFormLinkIds.length > 0" v-model="selectedCellLinkId"
                                class="cell-link-tabs" type="card" @tab-click="handleCellLinkTabClick">
                                <el-tab-pane v-for="linkId in cellFormLinkIds" :key="linkId" :name="linkId"
                                    :label="getLinkLabel(linkId)">
                                    <div class="cell-link-detail">
                                        <div>
                                            <span class="cell-link-detail-label">ID</span>
                                            <span class="cell-link-detail-value">{{ linkId }}</span>
                                        </div>
                                        <div>
                                            <span class="cell-link-detail-label">{{ t('stationLayout.editor.cells.endpoints') }}</span>
                                            <span class="cell-link-detail-value">{{ getLinkEndpointSummary(linkId) }}</span>
                                        </div>
                                    </div>
                                </el-tab-pane>
                            </el-tabs>
                            <el-empty v-else class="cell-link-empty" :description="t('stationLayout.editor.cells.emptyLinks')" />
                        </div>
                        <el-empty v-else class="cell-empty" :description="t('stationLayout.editor.cells.empty')" />
                    </section>
                </div>
            </aside>
            <aside v-if="equipmentDrawerVisible" class="equipment-side-panel">
                <div class="equipment-side-panel-header">
                    <div>
                        <div class="equipment-side-panel-title">{{ equipmentDrawerTitle }}</div>
                        <div class="equipment-side-panel-subtitle">{{ t('stationLayout.panels.equipment') }}</div>
                    </div>
                    <el-button text size="small" @click="equipmentDrawerVisible = false">{{ t('stationLayout.schemeManager.close') }}</el-button>
                </div>
                <div class="equipment-side-panel-body">
                    <el-form v-if="selectedEquipment" label-position="top" class="equipment-form"
                        :disabled="layoutReadonly">
                        <el-form-item :label="t('stationLayout.equipment.type')">
                            <el-tag type="info">{{ equipmentKindLabels[equipmentForm.kind] || t('stationLayout.equipment.generic') }}</el-tag>
                        </el-form-item>
                        <el-form-item :label="t('stationLayout.equipment.fields.id')">
                            <el-input v-model="equipmentForm.id" readonly />
                        </el-form-item>
                        <el-form-item v-if="['link', 'signal', 'switch', 'platform'].includes(equipmentForm.kind)"
                            :label="t('stationLayout.equipment.fields.name')">
                            <el-input v-model="equipmentForm.name" />
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'link'" :label="t('stationLayout.equipment.fields.arrowDirection')">
                            <el-select v-model="equipmentForm.arrowDirection">
                                <el-option v-for="option in linkArrowDirectionOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'link'" :label="t('stationLayout.equipment.fields.arrowType')">
                            <el-select v-model="equipmentForm.arrowType">
                                <el-option v-for="option in linkArrowTypeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'switch'" :label="t('stationLayout.equipment.fields.type')">
                            <el-select v-model="equipmentForm.type">
                                <el-option v-for="option in switchTypeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'signal'" :label="t('stationLayout.equipment.fields.type')">
                            <el-select v-model="equipmentForm.type">
                                <el-option v-for="option in equipmentSignalTypeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'insulationJoint'" :label="t('stationLayout.equipment.fields.type')">
                            <el-select v-model="equipmentForm.type">
                                <el-option v-for="option in insulationJointTypeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'bufferStop'" :label="t('stationLayout.equipment.fields.type')">
                            <el-select v-model="equipmentForm.type">
                                <el-option v-for="option in bufferStopTypeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'signal'" :label="t('stationLayout.equipment.fields.direction')">
                            <el-select v-model="equipmentForm.direction">
                                <el-option v-for="option in signalDirectionOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'bufferStop'" :label="t('stationLayout.equipment.fields.direction')">
                            <el-select v-model="equipmentForm.direction">
                                <el-option v-for="option in bufferStopDirectionOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="['signal', 'switch', 'insulationJoint', 'bufferStop'].includes(equipmentForm.kind)"
                            :label="t('stationLayout.equipment.fields.bindingNodeID')">
                            <el-select v-model="equipmentForm.bindingNodeID"
                                filterable @change="syncEquipmentFormPositionToBindingNode(equipmentForm)"
                                @visible-change="handleEquipmentBindingDropdownVisible">
                                <el-option v-for="option in equipmentBindingNodeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <div v-if="['signal', 'switch', 'insulationJoint', 'bufferStop'].includes(equipmentForm.kind)"
                            class="equipment-form-grid">
                            <el-form-item :label="t('stationLayout.equipment.fields.x')">
                                <el-input-number :model-value="equipmentForm.x" :value-on-clear="equipmentForm.x" @change="commitNumber($event, value => { equipmentForm.x = value })" controls-position="right" :step="10"
                                    :disabled="isEquipmentNodePositionLocked" :controls="!isEquipmentNodePositionLocked" />
                            </el-form-item>
                            <el-form-item :label="t('stationLayout.equipment.fields.y')">
                                <el-input-number :model-value="equipmentForm.y" :value-on-clear="equipmentForm.y" @change="commitNumber($event, value => { equipmentForm.y = value })" controls-position="right" :step="10"
                                    :disabled="isEquipmentNodePositionLocked" :controls="!isEquipmentNodePositionLocked" />
                            </el-form-item>
                        </div>
                        <div v-if="equipmentForm.kind === 'platform'" class="equipment-form-grid">
                            <el-form-item :label="t('stationLayout.equipment.fields.x')">
                                <el-input-number :model-value="equipmentForm.x" :value-on-clear="equipmentForm.x" @change="commitNumber($event, value => { equipmentForm.x = value })" controls-position="right" :step="10" />
                            </el-form-item>
                            <el-form-item :label="t('stationLayout.equipment.fields.y')">
                                <el-input-number :model-value="equipmentForm.y" :value-on-clear="equipmentForm.y" @change="commitNumber($event, value => { equipmentForm.y = value })" controls-position="right" :step="10" />
                            </el-form-item>
                            <el-form-item :label="t('stationLayout.equipment.fields.width')">
                                <el-input-number :model-value="equipmentForm.width" :value-on-clear="equipmentForm.width" @change="commitNumber($event, value => { equipmentForm.width = value })" controls-position="right" :min="0"
                                    :step="10" />
                            </el-form-item>
                            <el-form-item :label="t('stationLayout.equipment.fields.height')">
                                <el-input-number :model-value="equipmentForm.height" :value-on-clear="equipmentForm.height" @change="commitNumber($event, value => { equipmentForm.height = value })" controls-position="right" :min="0"
                                    :step="10" />
                            </el-form-item>
                        </div>
                        <div v-if="equipmentForm.kind === 'link'" class="equipment-form-grid">
                            <el-form-item :label="t('stationLayout.equipment.fields.x1')">
                                <el-input-number :model-value="equipmentForm.x1" :value-on-clear="equipmentForm.x1" @change="commitNumber($event, value => { equipmentForm.x1 = value })" controls-position="right" :step="10" />
                            </el-form-item>
                            <el-form-item :label="t('stationLayout.equipment.fields.y1')">
                                <el-input-number :model-value="equipmentForm.y1" :value-on-clear="equipmentForm.y1" @change="commitNumber($event, value => { equipmentForm.y1 = value })" controls-position="right" :step="10" />
                            </el-form-item>
                            <el-form-item :label="t('stationLayout.equipment.fields.x2')">
                                <el-input-number :model-value="equipmentForm.x2" :value-on-clear="equipmentForm.x2" @change="commitNumber($event, value => { equipmentForm.x2 = value })" controls-position="right" :step="10" />
                            </el-form-item>
                            <el-form-item :label="t('stationLayout.equipment.fields.y2')">
                                <el-input-number :model-value="equipmentForm.y2" :value-on-clear="equipmentForm.y2" @change="commitNumber($event, value => { equipmentForm.y2 = value })" controls-position="right" :step="10" />
                            </el-form-item>
                        </div>
                        <el-form-item v-if="equipmentForm.kind === 'link'" :label="t('stationLayout.equipment.fields.fromNodeID')">
                            <el-select v-model="equipmentForm.fromNodeID" filterable>
                                <el-option v-for="option in equipmentBindingNodeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-form-item v-if="equipmentForm.kind === 'link'" :label="t('stationLayout.equipment.fields.toNodeID')">
                            <el-select v-model="equipmentForm.toNodeID" filterable>
                                <el-option v-for="option in equipmentBindingNodeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                        </el-form-item>
                        <el-collapse v-if="equipmentForm.kind === 'switch'"
                            :key="selectedEquipment.ids?.join(',') || selectedEquipment.id">
                            <el-collapse-item :title="t('stationLayout.equipment.fields.branchVectorList')" name="branchVectorList">
                                <el-input :model-value="equipmentForm.branchVectorListText" type="textarea" :rows="8" readonly
                                    :aria-label="t('stationLayout.equipment.fields.branchVectorList')" />
                            </el-collapse-item>
                        </el-collapse>
                    </el-form>
                    <el-empty v-else class="equipment-empty" :description="t('stationLayout.equipment.selectOne')" />
                </div>
                <div class="equipment-side-panel-footer">
                    <el-button @click="equipmentDrawerVisible = false">{{ t('stationLayout.schemeManager.close') }}</el-button>
                    <el-button type="primary" :disabled="layoutReadonly || !selectedEquipment"
                        :loading="equipmentSaving || savingData"
                        @click="saveEquipmentForm">
                        {{ t('stationLayout.schemeManager.save') }}
                    </el-button>
                </div>
            </aside>
            <aside v-if="routeTesterVisible" class="route-search-panel">
                <div class="route-search-panel-header">
                    <div>
                        <div class="route-search-panel-title">{{ t('stationLayout.editor.routes.title') }}</div>
                        <div class="route-search-panel-subtitle">{{ currentStationSchemeId || t('stationLayout.editor.common.currentScheme') }}</div>
                    </div>
                    <el-button text size="small" @click="toggleRouteTester">{{ t('stationLayout.schemeManager.close') }}</el-button>
                </div>
                <div class="route-search-panel-body">
                    <div class="route-search-form">
                        <label class="route-search-label">{{ t('stationLayout.editor.routes.start') }}</label>
                        <div class="route-search-input-row">
                            <el-select v-model="routeSearchForm.startNodeId" size="small" filterable clearable>
                                <el-option v-for="option in equipmentBindingNodeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                            <el-button size="small" :type="routeNodePickTarget === 'start' ? 'primary' : 'default'"
                                @click="setRouteNodePickTarget('start')">
                                {{ t('stationLayout.editor.routes.pick') }}
                            </el-button>
                        </div>
                        <label class="route-search-label">{{ t('stationLayout.editor.routes.end') }}</label>
                        <div class="route-search-input-row">
                            <el-select v-model="routeSearchForm.endNodeId" size="small" filterable clearable>
                                <el-option v-for="option in equipmentBindingNodeOptions" :key="option.value"
                                    :label="option.label" :value="option.value" />
                            </el-select>
                            <el-button size="small" :type="routeNodePickTarget === 'end' ? 'primary' : 'default'"
                                @click="setRouteNodePickTarget('end')">
                                {{ t('stationLayout.editor.routes.pick') }}
                            </el-button>
                        </div>
                        <div class="route-search-actions">
                            <el-button type="primary" size="small" :loading="routeSearchLoading"
                                @click="searchStationRoutes">
                                {{ t('stationLayout.editor.routes.search') }}
                            </el-button>
                            <el-button size="small" @click="clearRouteSearchResult">{{ t('stationLayout.editor.common.clear') }}</el-button>
                        </div>
                    </div>
                    <el-table :data="routeSearchRoutes" v-loading="routeSearchLoading" size="small"
                        class="route-search-table" height="100%" highlight-current-row
                        @row-click="selectStationRoute">
                        <el-table-column label="#" width="48">
                            <template #default="{ row }">
                                {{ row.index + 1 }}
                            </template>
                        </el-table-column>
                        <el-table-column :label="t('stationLayout.editor.routes.direction')" width="72">
                            <template #default="{ row }">
                                {{ getRouteDirectionLabel(row.direction) }}
                            </template>
                        </el-table-column>
                        <el-table-column :label="t('stationLayout.editor.routes.path')">
                            <template #default="{ row }">
                                <div class="route-search-summary" :class="{ 'is-active': row.index === selectedRouteIndex }">
                                    {{ getRouteSummary(row) }}
                                </div>
                            </template>
                        </el-table-column>
                    </el-table>
                </div>
            </aside>
        </div>
        <el-dialog v-model="extractDwgDialogVisible" :title="t('stationLayout.editor.dwg.title')" width="420px" :close-on-click-modal="false">
            <div class="dwg-extract-form">
                <label class="dwg-extract-label">{{ t('stationLayout.editor.dwg.file') }}</label>
                <input ref="dwgFileInputRef" type="file" accept=".dwg" :disabled="layoutReadonly"
                    @change="handleDwgFileChange" />
                <label class="dwg-extract-label">{{ t('stationLayout.editor.dwg.layer') }}</label>
                <el-input v-model="dwgLayerName" :disabled="layoutReadonly" :placeholder="t('stationLayout.editor.dwg.layerPlaceholder')" />
            </div>
            <template #footer>
                <el-button @click="extractDwgDialogVisible = false">{{ t('stationLayout.editor.common.cancel') }}</el-button>
                <el-button type="primary" :loading="extractingDwg" :disabled="layoutReadonly"
                    @click="extractDwgFile">
                    {{ t('stationLayout.editor.dwg.upload') }}
                </el-button>
            </template>
        </el-dialog>
        <div id="equipmentinfolist"></div>
    </div>
</template>

<style scoped>
@import "./components/crossPointMarkers.css";

.station-layout-page {
    position: relative;
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
}

.station-toolbar {
    row-gap: 4px;
}

.station-scheme-toolbar-group {
    flex: 1 1 360px;
    max-width: 100%;
}

.station-scheme-control-row {
    display: inline-flex;
    align-items: center;
    flex: 1 1 300px;
    flex-wrap: nowrap;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
}

.station-scheme-select {
    flex: 1 1 220px;
    min-width: 0;
    max-width: 240px;
}

.station-scheme-control-row :deep(.el-button) {
    flex: 0 0 auto;
}

.station-scheme-manager {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.station-scheme-create-row {
    display: flex;
    align-items: center;
    gap: 8px;
}

.station-scheme-table {
    width: 100%;
}

.station-scheme-actions {
    display: flex;
    align-items: center;
    gap: 6px;
}

.binding-correction-dialog {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.binding-correction-summary {
    font-size: 13px;
    line-height: 1.5;
    color: #606266;
}

.binding-correction-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
}

.binding-correction-actions {
    display: flex;
    align-items: center;
    gap: 8px;
}

.layout-style-table {
    display: grid;
    grid-template-columns: 100px 110px minmax(150px, 1fr) 110px 110px 72px;
    gap: 10px 12px;
    align-items: center;
}

.layout-style-table-header {
    font-size: 12px;
    font-weight: 600;
    color: #606266;
}

.layout-style-label {
    font-size: 13px;
    color: #303133;
    white-space: nowrap;
}

.layout-style-table :deep(.el-input-number) {
    width: 100%;
}

.layout-style-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
}

.layout-style-section {
    padding: 12px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 6px;
    background-color: #fff;
}

.layout-style-section h4 {
    margin: 0 0 10px;
    font-size: 14px;
    font-weight: 600;
    color: #303133;
}

.layout-style-field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 32px;
    font-size: 13px;
    color: #606266;
}

.layout-style-field + .layout-style-field {
    margin-top: 8px;
}

.layout-style-field :deep(.el-input-number) {
    width: 140px;
}

.toolbar-checkbox-item:hover {
    background-color: transparent !important;
}

.toolbar-checkbox-item {
    cursor: default;
}

.toolbar-field-item {
    display: flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: 6px;
    cursor: default;
    white-space: nowrap;
}

.toolbar-field-item:hover {
    background-color: transparent !important;
}

.toolbar-field-item :deep(.el-input-number) {
    width: 92px;
}

.toolbar-row {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    max-width: 100%;
    padding: 6px 12px;
    overflow-x: hidden;
    background-color: #fafafa;
    border-bottom: 1px solid var(--el-border-color-light);
}

.toolbar-group {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
}

.toolbar-group :deep(.el-button-group) {
    display: inline-flex;
    flex-wrap: wrap;
    max-width: 100%;
    row-gap: 4px;
}

.toolbar-group :deep(.el-button-group .el-dropdown) {
    display: inline-flex;
}

.toolbar-group :deep(.el-button-group .el-dropdown .el-button) {
    border-radius: 0;
}

.drawing-object-button-label {
    display: inline-block;
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    vertical-align: bottom;
}

:global(.drawing-object-dropdown-menu) {
    max-height: 360px;
    overflow-y: auto;
}

:global(.drawing-option-group-label) {
    color: var(--el-text-color-secondary);
    cursor: default;
    font-size: 12px;
    font-weight: 600;
}

:global(.drawing-option-group-label.is-disabled) {
    opacity: 1;
}

.mode-toggle :deep(.el-radio-button__inner) {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.toolbar-group-label {
    display: inline-flex;
    align-items: center;
    min-height: 24px;
    font-size: 12px;
    line-height: 1;
    color: #909399;
    white-space: nowrap;
    font-weight: 500;
}

.scale-toolbar-group {
    flex-wrap: wrap;
}

.curve-display-toolbar-group {
    min-height: 24px;
}

.node-display-toolbar-group,
.cell-name-display-toolbar-group,
.equipment-panel-toolbar-group {
    min-height: 24px;
}

.curve-display-switch {
    --el-switch-on-color: #409eff;
    --el-switch-off-color: #909399;
}

.node-display-switch,
.cell-name-display-switch,
.equipment-panel-switch {
    --el-switch-on-color: #409eff;
    --el-switch-off-color: #909399;
}

.curve-display-switch :deep(.el-switch__core) {
    min-width: 56px;
}

.node-display-switch :deep(.el-switch__core),
.cell-name-display-switch :deep(.el-switch__core) {
    min-width: 52px;
}

.scale-slider {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 190px;
}

.scale-slider-label {
    display: inline-flex;
    align-items: center;
    width: 12px;
    min-height: 24px;
    font-size: 12px;
    line-height: 1;
    color: #606266;
}

.scale-slider-value {
    width: 34px;
    text-align: right;
    font-size: 12px;
    color: #606266;
    font-variant-numeric: tabular-nums;
}

.scale-slider :deep(.el-slider) {
    flex: 1;
    min-width: 100px;
}

.annotation-editor-row {
    /* Keep the canvas origin fixed between the two clicks that start renaming. */
    order: 2;
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    padding: 6px 12px;
    background-color: #f5f7fa;
    border-bottom: 1px solid var(--el-border-color-light);
}

.annotation-text-input {
    width: 220px;
}

.annotation-font-select {
    width: 150px;
}

.annotation-small-select {
    width: 96px;
}

.annotation-field-label {
    display: inline-flex;
    align-items: center;
    min-height: 24px;
    font-size: 12px;
    line-height: 1;
    color: #606266;
    white-space: nowrap;
}

.annotation-editor-row :deep(.el-input-number) {
    width: 96px;
}

.station-layout-workspace {
    order: 1;
    display: flex;
    flex: 1 1 auto;
    align-items: stretch;
    width: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background-color: #31363f;
}

.station-layout-canvas {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
}

.station-layout-editor-frame {
    height: 100%;
    overflow: auto;
    background-color: #31363f;
}

.crosspoint-legend {
    position: absolute;
    top: 12px;
    right: 18px;
    box-sizing: border-box;
    max-width: min(23rem, calc(100% - 30px));
    margin: 0;
    padding: 10px 12px;
    border: 1px solid #626e7f;
    border-radius: 6px;
    background: #222933f5;
    color: #f5f7fa;
    font-size: 13px;
    line-height: 1.4;
    pointer-events: none;
    user-select: none;
}

.crosspoint-legend figcaption {
    margin-bottom: 6px;
    font-weight: 600;
}

.crosspoint-legend ul {
    display: grid;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
}

.crosspoint-legend li {
    display: grid;
    grid-template-columns: 20px 1fr;
    align-items: center;
    gap: 8px;
}

.station-layout-empty {
    flex: 1 1 auto;
    min-width: 0;
    background: var(--el-bg-color);
}

.object-search-controls, .object-search-results {
    display: flex;
    gap: 8px;
}

.object-search-feedback {
    margin: 12px 0 0;
}

.object-search-results {
    flex-wrap: wrap;
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
}

.equipment-side-panel {
    flex: 0 0 360px;
    width: 360px;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background-color: #fff;
    border-left: 1px solid var(--el-border-color-light);
    box-shadow: -4px 0 12px rgba(0, 0, 0, 0.08);
}

.equipment-side-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 16px 12px;
    border-bottom: 1px solid var(--el-border-color-lighter);
}

.equipment-side-panel-title {
    font-size: 16px;
    font-weight: 600;
    color: #303133;
    line-height: 1.3;
}

.equipment-side-panel-subtitle {
    margin-top: 2px;
    font-size: 12px;
    color: #909399;
}

.equipment-side-panel-body {
    flex: 1 1 auto;
    overflow: auto;
    padding: 12px 16px 4px;
}

.equipment-side-panel-footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 12px 16px;
    border-top: 1px solid var(--el-border-color-lighter);
    background-color: #fff;
}

.coordinate-side-panel {
    flex-basis: 520px;
    width: 520px;
    max-width: 50%;
}

.coordinate-panel-hint {
    padding: 10px 16px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--el-text-color-secondary);
}

.coordinate-preview-hint {
    flex: 0 0 auto;
    border-radius: 0;
}

.coordinate-panel-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
}

.coordinate-table :deep(.el-input-number) {
    width: 100%;
}

.coordinate-equipment-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}

.coordinate-equipment-tags :deep(.el-tag) {
    max-width: 100%;
    height: auto;
    min-height: 20px;
    padding: 1px 6px;
}

.coordinate-equipment-tags :deep(.el-tag__content) {
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 18px;
}

.equipment-form {
    padding-bottom: 8px;
}

.equipment-form :deep(.el-form-item) {
    margin-bottom: 10px;
}

.equipment-form :deep(.el-form-item__label) {
    display: inline-flex;
    align-items: center;
    min-height: 18px;
    padding: 0;
    margin-bottom: 4px;
    line-height: 18px;
}

.equipment-form :deep(.el-form-item__content) {
    min-width: 0;
    line-height: normal;
}

.equipment-form :deep(.el-input),
.equipment-form :deep(.el-select),
.equipment-form :deep(.el-input-number) {
    width: 100%;
}

.equipment-form-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0 10px;
}

.equipment-form-grid :deep(.el-form-item) {
    min-width: 0;
}

.equipment-form-grid :deep(.el-input-number) {
    width: 100%;
}

.cell-side-panel {
    container-type: inline-size;
    container-name: cell-panel;
    flex: 0 0 var(--cell-panel-width, clamp(340px, 45%, 880px));
    width: var(--cell-panel-width, clamp(340px, 45%, 880px));
    max-width: 100%;
    min-width: 0;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background-color: #fff;
    border-left: 1px solid var(--el-border-color-light);
    box-shadow: -4px 0 12px rgba(0, 0, 0, 0.08);
    box-sizing: border-box;
    overflow: hidden;
}

.cell-side-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex: 0 0 auto;
    padding: 14px 16px 12px;
    border-bottom: 1px solid var(--el-border-color-lighter);
}

.cell-side-panel-title {
    font-size: 16px;
    font-weight: 600;
    color: #303133;
    line-height: 1.3;
}

.cell-side-panel-subtitle {
    margin-top: 2px;
    font-size: 12px;
    color: #909399;
    overflow-wrap: anywhere;
}

.cell-side-panel-body {
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(140px, 0.85fr) minmax(180px, 1.15fr);
    gap: 12px;
    overflow: auto;
    padding: 12px 16px;
}

.cell-panel-section {
    display: flex;
    min-width: 0;
    min-height: 0;
    flex-direction: column;
    gap: 10px;
    overflow: hidden;
}

.cell-list-section {
    padding-bottom: 12px;
    border-bottom: 1px solid var(--el-border-color-lighter);
}

.cell-detail-section {
    container-type: inline-size;
    container-name: cell-detail;
}

.cell-panel-section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex: 0 0 auto;
    flex-wrap: wrap;
    min-height: 28px;
    font-size: 13px;
    font-weight: 600;
    color: #303133;
}

.cell-panel-actions,
.cell-link-toolbar-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    justify-content: flex-end;
}

.cell-panel-actions :deep(.el-button + .el-button),
.cell-link-toolbar-actions :deep(.el-button + .el-button) {
    margin-left: 0;
}

.cell-table-wrap {
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
}

.cell-table {
    width: 100%;
}

.cell-detail-content {
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
    gap: 10px;
    overflow: auto;
}

.cell-form {
    flex: 0 0 auto;
    padding-right: 4px;
}

.cell-form :deep(.el-form-item) {
    align-items: center;
    margin-bottom: 8px;
}

.cell-form :deep(.el-form-item__label) {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    min-height: 24px;
    padding-right: 8px;
    line-height: 16px;
}

.cell-form :deep(.el-form-item__content) {
    min-width: 0;
    line-height: normal;
}

.cell-link-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex: 0 0 auto;
    flex-wrap: wrap;
}

.cell-link-toolbar-title {
    font-size: 13px;
    font-weight: 600;
    color: #303133;
    white-space: nowrap;
}

.cell-link-tabs {
    flex: 0 0 auto;
    min-width: 0;
    min-height: 130px;
}

.cell-link-tabs :deep(.el-tabs__header) {
    margin-bottom: 8px;
}

.cell-link-tabs :deep(.el-tabs__item) {
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
}

.cell-link-detail {
    display: grid;
    gap: 8px;
    padding: 6px 2px 2px;
    color: #303133;
    font-size: 12px;
}

.cell-link-detail-label {
    display: inline-block;
    width: 44px;
    color: #909399;
    font-weight: 500;
}

.cell-link-detail-value {
    font-family: Consolas, "Microsoft YaHei", monospace;
    overflow-wrap: anywhere;
}

.cell-empty,
.cell-link-empty {
    flex: 1 1 auto;
    min-height: 120px;
}

@container cell-panel (min-width: 700px) {
    .cell-side-panel-body {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
        grid-template-rows: minmax(0, 1fr);
    }

    .cell-list-section {
        padding-right: 12px;
        padding-bottom: 0;
        border-right: 1px solid var(--el-border-color-lighter);
        border-bottom: 0;
    }
}

@container cell-detail (max-width: 360px) {
    .cell-form :deep(.el-form-item) {
        flex-direction: column;
        align-items: stretch;
    }

    .cell-form :deep(.el-form-item__label) {
        width: auto !important;
        justify-content: flex-start;
        padding-right: 0;
    }
}

.route-search-panel {
    flex: 0 0 380px;
    width: 380px;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background-color: #fff;
    border-left: 1px solid var(--el-border-color-light);
    box-shadow: -4px 0 12px rgba(0, 0, 0, 0.08);
}

.route-search-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 16px 12px;
    border-bottom: 1px solid var(--el-border-color-lighter);
}

.route-search-panel-title {
    font-size: 16px;
    font-weight: 600;
    color: #303133;
    line-height: 1.3;
}

.route-search-panel-subtitle {
    margin-top: 2px;
    font-size: 12px;
    color: #909399;
}

.route-search-panel-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px 16px;
}

.route-search-form {
    display: grid;
    gap: 6px;
}

.route-search-label {
    display: inline-flex;
    align-items: center;
    font-size: 12px;
    line-height: 16px;
    font-weight: 500;
    color: #606266;
}

.route-search-input-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 64px;
    gap: 8px;
    align-items: center;
}

.route-search-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 4px;
}

.route-search-table {
    flex: 1 1 auto;
    min-height: 160px;
}

.route-search-summary {
    color: #303133;
    font-family: Consolas, "Microsoft YaHei", monospace;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.route-search-summary.is-active {
    color: #0891b2;
    font-weight: 600;
}

@media (max-width: 960px) {
    .equipment-side-panel {
        flex-basis: 320px;
        width: 320px;
    }

    .route-search-panel {
        flex-basis: 320px;
        width: 320px;
    }
}

.dwg-extract-form {
    display: grid;
    gap: 6px;
}

.dwg-extract-label {
    display: inline-flex;
    align-items: center;
    font-size: 13px;
    line-height: 18px;
    color: #606266;
    font-weight: 500;
}

.hidden-file-input {
    display: none;
}

.fine-rotation-panel {
    padding: 2px 6px;
}
.fine-rotation-hint {
    margin: 0 0 12px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
}
.fine-rotation-control + .fine-rotation-control {
    margin-top: 12px;
}
.fine-rotation-heading,
.fine-rotation-range,
.fine-rotation-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
}
.fine-rotation-heading output,
.fine-rotation-range {
    font-variant-numeric: tabular-nums;
}
.fine-rotation-range {
    font-size: 12px;
    color: var(--el-text-color-secondary);
}
.fine-rotation-actions {
    justify-content: flex-end;
    margin-top: 12px;
}

.clipboard-counts {
    margin: 0 0 12px;
}

.clipboard-counts > div {
    display: flex;
    justify-content: space-between;
    padding: 2px 0;
}

.clipboard-counts dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
}
</style>
