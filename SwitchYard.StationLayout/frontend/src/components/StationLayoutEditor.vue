<script setup>
import { createStationLayoutTranslator } from "../messages";
import { remapStationLayoutIds } from "../layoutJson";
import { copyLayoutSelection, instantiateLayoutClipboard, isLayoutClipboard } from "../layoutClipboard";
import { captureLayoutRotation, rotatedPlatformCorners } from "../layoutRotation";
import { circularArcIntersectsRect, curveAxes, getCircularArcBounds, transformEllipseAxes } from "../arcBounds";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, toRaw, useId, watch } from "vue";
import {
    DEFAULT_BUFFER_STOP_DIRECTION,
    DEFAULT_BUFFER_STOP_TYPE,
    getBufferStopStyleAsset,
    normalizeBufferStopDirection,
    normalizeBufferStopType,
} from "../assets/stationLayoutBufferStopStyles";
import { DEFAULT_SIGNAL_TYPE, getSignalStyleAsset, normalizeSignalType } from "../assets/stationLayoutSignalStyles";

const fallbackTranslate = createStationLayoutTranslator("zh");
const t = (key, parameters) => props.translate?.(key, parameters) ?? fallbackTranslate(key, parameters);

const props = defineProps({
    translate: { type: Function, default: null },
    width: { type: Number, default: 1920 },
    height: { type: Number, default: 1080 },
    displayScaleX: { type: Number, default: 1 },
    displayScaleY: { type: Number, default: 1 },
    zoomViewport: { type: Object, default: null },
    wheelZoomEnabled: { type: Boolean, default: true },
    panEnabled: { type: Boolean, default: true },
    showCurveArc: { type: Boolean, default: true },
    showNodes: { type: Boolean, default: true },
    showGrid: { type: Boolean, default: true },
    gridSpacing: { type: Number, default: 20 },
    objectSnapDistance: { type: Number, default: 10 },
    nodeMergeTolerance: { type: Number, default: 10 },
    displayStyles: { type: Object, default: () => ({}) },
    editorState: { type: String, default: "" },
    cellLinkMembershipCounts: { type: Object, default: () => ({}) },
    cells: { type: Array, default: () => [] },
    showCellNames: { type: Boolean, default: false },
    routePickTarget: { type: String, default: "" },
    highlightedRoutes: { type: Array, default: () => [] },
    highlightRouteEquipment: { type: Boolean, default: true },
    switchMarkers: { type: Map, default: null },
    highlightedRouteLinkIds: { type: Array, default: () => [] },
    highlightedRouteNodeIds: { type: Array, default: () => [] },
    highlightedRouteArrowNodeIds: { type: Array, default: () => [] },
    highlightedRouteColor: { type: String, default: "#ffd600" },
    highlightedRouteArrowVisible: { type: Boolean, default: true },
    autoGenerateTopology: { type: Boolean, default: true },
    actualCoordinatePreview: { type: Boolean, default: false },
    readonly: { type: Boolean, default: false },
});
const emit = defineEmits([
    "update:displayScaleX",
    "update:displayScaleY",
    "wheel-zoom",
    "pan-start",
    "selected-annotation-change",
    "selected-equipment-change",
    "node-coordinate-focus",
    "route-node-pick",
    "cell-name-click",
    "cell-rename",
    "cell-links-change",
    "delete-selection-request",
    "copy-selection-request",
    "paste-selection-request",
    "topology-rebuilt",
]);

const svgRef = ref(null);
const inlineRename = ref(null);
const inlineRenameInputRef = ref(null);
const inlineRenameContainerRef = ref(null);
const freeZoomActive = ref(false);
const freeZoomBox = ref(null);
let freeZoomSession = null;
let freeZoomClickCleanup = null;
let viewportZoomRevision = 0;
let pointerZoomQueue = Promise.resolve();
let pointerZoomAnchor = null;
let pendingWheelZoom = null;
let wheelZoomFramePending = false;
const viewportFrames = new Set();
let wheelZoomViewport = null;
let viewportPanSession = null;
let panContextMenuCleanup = null;
const freeZoomBoxView = computed(() => {
    if (!freeZoomBox.value) return null;
    const rect = normalizeSelectionBox(freeZoomBox.value);
    return {
        x: screenX(rect.minX), y: screenY(rect.minY),
        width: screenDeltaX(rect.maxX - rect.minX),
        height: screenDeltaY(rect.maxY - rect.minY),
    };
});
const defaultEditorDisplayStyles = {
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

const editModeCode = ref(0);
const drawingObject = ref("l");
const isDrawingMode = computed(() => editModeCode.value === 1 && !canvasReadonly.value && !freeZoomActive.value && !fineRotationActive.value);
const boundEquipmentPlacers = new Map([
    ["s", placeSignal],
    ["i", placeInsulationJoint],
    ["e", placeBufferStop],
    ["w", generateSwitchAtNode],
]);
const isPlacingBoundEquipment = computed(() => isDrawingMode.value && !props.routePickTarget &&
    boundEquipmentPlacers.has(drawingObject.value));
const bindingFailure = ref(null);
let bindingFailureId = 0;
const bindingFailureView = computed(() => {
    const failure = bindingFailure.value;
    if (!failure) return null;

    const text = t(`stationLayout.editor.equipment.${failure.reason}`);
    const context = getTextMeasureContext();
    if (context) context.font = '13px Arial, "Microsoft YaHei", sans-serif';
    const width = Math.ceil(context?.measureText(text).width ?? approximateTextWidth(text, 13)) + 16;
    const height = 24;
    const gap = 12;
    const { left, top, right, bottom } = getVisibleCanvasBounds();
    const x = screenX(failure.x);
    const y = screenY(failure.y);
    const above = y - gap - height;
    return {
        key: failure.key, text, width, height,
        x: Math.max(left + 4, Math.min(x + gap, right - width - 4)),
        y: Math.max(top + 4, above >= top + 4 ? above : Math.min(y + gap, bottom - height - 4)),
    };
});
const mouseGridSnapModeCode = ref(1);
const mouseObjectSnapModeCode = ref(1);
const snapDistance = computed(() => Math.max(0, toFiniteNumber(props.objectSnapDistance)));
const autoSeparateLineTolerance = ref(10);
// Drawing units, well below the 0.001-unit drag precision.
const crossPointEpsilon = 1e-7;
const layoutCoordinateScale = 1000;
const defaultCurveRadius = 100;
const curveCornerMinAngle = 90;
const curveCornerMaxAngle = 175;
const curveRadiusLineFitRatio = 0.98;
const linkArrowShape = {
    length: 12,
    gap: 4,
    namePadding: 6,
    halfWidth: 5,
    minLength: 4,
    tailLineSpacing: 4,
    tailCircleRadius: 4,
    tailCircleGap: 1,
    tailGap: 3,
};
const lineNameWidthFallbackRatio = 0.62;
let textMeasureContext = null;

const grid = { visible: true, verticalSpace: 20, horizontalSpace: 20, originX: 0, originY: 0 };
const cursorParam = ref({ size: 10, barVisible: false, barLength: 100, x: 200, y: 200 });
const signalDirectionKeyViews = [
    { key: "w", label: "w", x: -22, y: -18 },
    { key: "e", label: "e", x: 22, y: -18 },
    { key: "s", label: "s", x: -22, y: 22 },
    { key: "d", label: "d", x: 22, y: 22 },
];
const signalNodeExtraGap = 4;
const signalNameGap = 4;
const hoverHighlightColor = "#9ec7e8";
const selectedHighlightColor = "#e2bf6a";
const hoverOutlineColor = "#6f9fc5";
const selectedOutlineColor = "#b8924d";
const boundTrackColor = "#ffffff";
const unboundTrackColor = "#808080";
const anchorParam = { size: 10 };
const safeDisplayScaleX = computed(() => normalizeDisplayScale(props.displayScaleX));
const safeDisplayScaleY = computed(() => normalizeDisplayScale(props.displayScaleY));
const canvasAutoExpandPadding = 240;
const canvasEdgeTriggerMargin = 80;
const canvasElementScreenMargin = 80;
const createDefaultCanvasBounds = () => ({
    minX: 0,
    minY: 0,
    maxX: Math.max(1, toFiniteNumber(props.width)),
    maxY: Math.max(1, toFiniteNumber(props.height)),
});
const canvasBounds = ref(createDefaultCanvasBounds());
const canvasWidth = computed(() => Math.max(Number.EPSILON, canvasBounds.value.maxX - canvasBounds.value.minX));
const canvasHeight = computed(() => Math.max(Number.EPSILON, canvasBounds.value.maxY - canvasBounds.value.minY));
const svgScreenWidth = computed(() => canvasWidth.value * safeDisplayScaleX.value);
const svgScreenHeight = computed(() => canvasHeight.value * safeDisplayScaleY.value);
const svgStyle = computed(() => ({
    width: `${svgScreenWidth.value}px`,
    height: `${svgScreenHeight.value}px`,
}));
const editorDisplayStyles = computed(() => normalizeDisplayStyles(props.displayStyles));
const isCellEditingState = computed(() => props.editorState === "cell_editing");
const highlightedRouteGroups = computed(() => {
    const routes = Array.isArray(props.highlightedRoutes) && props.highlightedRoutes.length > 0
        ? props.highlightedRoutes
        : [{
            key: "single-route",
            nodeIds: props.highlightedRouteNodeIds,
            linkIds: props.highlightedRouteLinkIds,
            arrowNodeIds: props.highlightedRouteArrowNodeIds,
            color: props.highlightedRouteColor,
            arrowVisible: props.highlightedRouteArrowVisible,
        }];
    return routes.map((route, index) => {
        const nodeIds = (Array.isArray(route.nodeIds) ? route.nodeIds : []).map(String).filter(Boolean);
        const linkIds = (Array.isArray(route.linkIds) ? route.linkIds : []).map(String).filter(Boolean);
        const arrowNodeIds = Array.isArray(route.arrowNodeIds) && route.arrowNodeIds.length > 0
            ? route.arrowNodeIds : nodeIds;
        const transitionKeySet = new Set();
        const transitionLinkIds = route.occupancy && Array.isArray(route.routeLinkIds) ? route.routeLinkIds : linkIds;
        for (let index = 0; index < transitionLinkIds.length - 1; index++) {
            transitionKeySet.add(buildRouteTransitionKey(transitionLinkIds[index], transitionLinkIds[index + 1]));
        }
        return {
            key: String(route.key ?? index),
            color: String(route.color || "#ffd600").trim() || "#ffd600",
            nodeIds, linkIds, arrowNodeIds,
            occupancy: route.occupancy === true,
            restrictOccupancyTransitions: route.occupancy === true && Array.isArray(route.routeLinkIds),
            arrowVisible: route.arrowVisible !== false,
            nodeIdSet: new Set(nodeIds),
            linkIdSet: new Set(linkIds),
            transitionKeySet,
        };
    });
});
const routeHighlightStrokeWidth = computed(() => Math.max(
    editorDisplayStyles.value.track.strokeWidth + 4,
    editorDisplayStyles.value.curve.strokeWidth + 2,
    7
));
const routeHighlightNodeRadius = computed(() => Math.max(editorDisplayStyles.value.node.radius + 2, 6));
const highlightedRouteViews = computed(() => highlightedRouteGroups.value.map((route) => ({
    key: route.key,
    segments: renderedTrackSegments.value.filter((segment) => route.linkIdSet.has(String(segment.line?.id ?? ""))),
    curves: displayedCurves.value.flatMap((curve) => {
        if (!route.occupancy) return isRouteCurveHighlighted(curve, route) ? [curve] : [];
        if (route.restrictOccupancyTransitions && !route.transitionKeySet.has(
            buildRouteTransitionKey(curve.tangentLinkID1, curve.tangentLinkID2)
        )) return [];
        // Each tangent belongs to its own Link/circuit. Keep the unoccupied
        // half dark even when the other half has already been reserved.
        const first = route.linkIdSet.has(String(curve.tangentLinkID1 ?? ""));
        const second = route.linkIdSet.has(String(curve.tangentLinkID2 ?? ""));
        if (!first && !second) return [];
        return [{ ...curve, occupancyHalf: first && second ? null : first ? "start" : "end" }];
    }),
    nodes: mapRouteNodesByIds(route.nodeIds),
    arrowView: buildRouteHighlightArrow(mapRouteNodesByIds(route.arrowNodeIds), route.arrowVisible),
    strokeStyle: { stroke: route.color, strokeWidth: routeHighlightStrokeWidth.value },
    nodeStyle: { fill: route.color },
    arrowStyle: { fill: route.color, stroke: "#111827" },
})));
const highlightedRouteLayerVisible = computed(() => highlightedRouteViews.value.some((route) =>
    route.segments.length > 0 || route.curves.length > 0 || route.nodes.length > 0
));
const highlightedRouteEquipmentColors = computed(() => {
    // Keep the legacy single-route interface unchanged. In multi-route mode,
    // the last route also owns a shared device, matching the SVG layer order.
    const colors = new Map();
    if (!props.highlightRouteEquipment) return colors;
    if (!Array.isArray(props.highlightedRoutes) || props.highlightedRoutes.length === 0) return colors;
    const nodeColors = new Map();
    for (const route of highlightedRouteGroups.value) {
        for (const nodeId of route.nodeIds) nodeColors.set(nodeId, route.color);
    }
    for (const [kind, equipment] of [
        ["signal", signals.value], ["switch", switches.value],
        ["insulationJoint", insulationJoints.value], ["bufferStop", bufferStops.value],
    ]) {
        for (const item of equipment) {
            const color = nodeColors.get(getEquipmentBindingNodeId(item));
            if (color) colors.set(`${kind}:${String(item.id)}`, color);
        }
    }
    return colors;
});

function buildRouteHighlightArrow(routeNodes, visible = true) {
    if (!visible) return null;
    if (routeNodes.length < 2) return null;

    const endNode = routeNodes[routeNodes.length - 1];
    const tipX = screenX(endNode.x);
    const tipY = screenY(endNode.y);
    let previousNode = null;
    let vectorLength = 0;

    for (let index = routeNodes.length - 2; index >= 0; index--) {
        const candidate = routeNodes[index];
        const dx = tipX - screenX(candidate.x);
        const dy = tipY - screenY(candidate.y);
        const length = Math.hypot(dx, dy);
        if (length <= 0.001) continue;

        previousNode = candidate;
        vectorLength = length;
        break;
    }

    if (!previousNode || vectorLength <= 0.001) return null;

    const previousX = screenX(previousNode.x);
    const previousY = screenY(previousNode.y);
    const unitX = (tipX - previousX) / vectorLength;
    const unitY = (tipY - previousY) / vectorLength;
    const arrowLength = Math.max(16, routeHighlightStrokeWidth.value * 2.4);
    const arrowWidth = Math.max(13, routeHighlightStrokeWidth.value * 1.8);
    const baseX = tipX - unitX * arrowLength;
    const baseY = tipY - unitY * arrowLength;
    const normalX = -unitY;
    const normalY = unitX;
    const leftX = baseX + normalX * arrowWidth / 2;
    const leftY = baseY + normalY * arrowWidth / 2;
    const rightX = baseX - normalX * arrowWidth / 2;
    const rightY = baseY - normalY * arrowWidth / 2;

    return {
        points: `${tipX},${tipY} ${leftX},${leftY} ${rightX},${rightY}`,
    };
}

const latestElementID = ref(0);
const layoutMetadata = ref({});
const layoutRootExtras = ref({});
const importedCells = ref([]);
const preserveDocument = ref(false);
const importedGridBaseline = ref(null);
const importedLatestElementID = ref(0);
const layoutCollectionNames = [
    "tracks", "curves", "nodes", "signals", "insulationJoints", "bufferStops",
    "platforms", "switches", "annotations", "cells",
];

const tracks = ref([]);
const curves = ref([]);
const nodes = ref([]);
const signals = ref([]);
const insulationJoints = ref([]);
const bufferStops = ref([]);
const platforms = ref([]);
const switches = ref([]);
const annotations = ref([]);

// Actual coordinates belong to nodes; projected geometry is never used by
// history, topology editing, or JSON serialization.
const canvasReadonly = computed(() => props.readonly || props.actualCoordinatePreview);
const nodeCoordinateRows = computed(() => {
    const equipmentNamesByNode = new Map();
    for (const [type, equipmentList] of [
        [t("stationLayout.draw.signal"), signals.value],
        [t("stationLayout.draw.buffer"), bufferStops.value],
        [t("stationLayout.draw.switch"), switches.value],
    ]) {
        for (const equipment of equipmentList) {
            const nodeId = getEquipmentBindingNodeId(equipment);
            const name = getEquipmentDisplayName(equipment, "");
            if (!nodeId || !name) continue;
            const label = name.startsWith(type) ? name
                : t("stationLayout.coordinates.equipmentName", { type, name });
            if (!equipmentNamesByNode.has(nodeId)) equipmentNamesByNode.set(nodeId, []);
            equipmentNamesByNode.get(nodeId).push(label);
        }
    }
    return nodes.value.map(node => ({
        id: node.id, name: node.name || "", x: node.x,
        actualX: typeof node.actualX === "number" && Number.isFinite(node.actualX) ? node.actualX : null,
        boundEquipmentNames: equipmentNamesByNode.get(String(node.id)) || [],
    }));
});
const displayNodes = computed(() => props.actualCoordinatePreview
    ? nodes.value.map(node => ({ ...node, x: actualNodeX(node) }))
    : nodes.value);
const displayNodeById = computed(() => new Map(displayNodes.value.map(node => [String(node.id ?? node.ID ?? ""), node])));
const displayTracks = computed(() => {
    if (!props.actualCoordinatePreview) return tracks.value;
    const sourceNodes = new Map(nodes.value.map(node => [String(node.id), node]));
    const nodesByPosition = new Map(nodes.value.map(node => [`${node.x},${node.y}`, node]));
    return tracks.value.map(line => {
        const start = sourceNodes.get(String(line.fromNodeID ?? line.FromNodeID)) || nodesByPosition.get(`${line.x1},${line.y1}`);
        const end = sourceNodes.get(String(line.toNodeID ?? line.ToNodeID)) || nodesByPosition.get(`${line.x2},${line.y2}`);
        return { ...line, x1: start ? actualNodeX(start) : line.x1, x2: end ? actualNodeX(end) : line.x2 };
    });
});
const displayCurves = computed(() => {
    if (!props.actualCoordinatePreview) return curves.value;
    const lineById = new Map(displayTracks.value.map(line => [String(line.id), line]));
    const sourceLineById = new Map(tracks.value.map(line => [String(line.id), line]));
    return curves.value.flatMap(curve => {
        const node = displayNodeById.value.get(String(curve.nodeID ?? curve.vertexNodeID));
        const first = lineById.get(String(curve.tangentLinkID1 ?? curve.linkID1));
        const second = lineById.get(String(curve.tangentLinkID2 ?? curve.linkID2));
        if (!node || !first || !second) return [curve];
        const changed = [first, second].some(line => {
            const source = sourceLineById.get(String(line.id));
            return line.x1 !== source?.x1 || line.x2 !== source?.x2;
        });
        if (!changed) return [curve];
        const projected = buildCurveForCorner(node, first, second, curve.radius, curve.id ?? "", curve);
        return projected ? [{ ...curve, ...projected }] : [];
    });
});
const displaySignals = computed(() => projectBoundEquipment(signals.value));
const displayInsulationJoints = computed(() => projectBoundEquipment(insulationJoints.value));
const displayBufferStops = computed(() => projectBoundEquipment(bufferStops.value));
const displaySwitches = computed(() => projectBoundEquipment(switches.value).map(sw => {
    if (!props.actualCoordinatePreview) return sw;
    const node = displayNodeById.value.get(getEquipmentBindingNodeId(sw));
    if (!node) return sw;
    return { ...sw, branchVectorList: (sw.branchVectorList || []).map(branch => {
        const line = displayTracks.value.find(item => String(item.id) === String(branch.lineID));
        const vector = line && getOutgoingLineVector(line, node);
        return vector ? { ...branch, ...vector } : branch;
    }) };
}));

function actualNodeX(node) {
    return typeof node.actualX === "number" && Number.isFinite(node.actualX) ? node.actualX : node.x;
}

function projectBoundEquipment(items) {
    if (!props.actualCoordinatePreview) return items;
    const sourceNodes = new Map(nodes.value.map(node => [String(node.id), node]));
    return items.map(item => {
        const node = sourceNodes.get(getEquipmentBindingNodeId(item));
        if (!node) return item;
        const delta = actualNodeX(node) - toFiniteNumber(node.x);
        return { ...item, position: { ...item.position, x: toFiniteNumber(item.position?.x ?? node.x) + delta } };
    });
}

function updateNodeActualX(nodeId, value) {
    if (props.readonly) return false;
    const node = getNodeById(nodeId);
    if (!node) return false;
    const cleared = value == null || (typeof value === "string" && value.trim() === "");
    if (!cleared && typeof value !== "number" && typeof value !== "string") return false;
    const actualX = cleared ? null : Number(value);
    if (actualX !== null && !Number.isFinite(actualX)) return false;
    if ((node.actualX ?? null) === actualX) return true;
    executeMutation(() => { node.actualX = actualX; }, { allowPreview: true });
    return true;
}

const selectedLineIds = ref(new Set());
const selectedNodeIds = ref(new Set());
const selectedCurveIds = ref(new Set());
const selectedSignalIds = ref(new Set());
const selectedInsulationJointIds = ref(new Set());
const selectedBufferStopIds = ref(new Set());
const selectedSwitchIds = ref(new Set());
const selectedPlatformIds = ref(new Set());
const selectedAnnotationIds = ref(new Set());
const drawableLayers = {
    tracks: [tracks, selectedLineIds], curves: [curves, selectedCurveIds], nodes: [nodes, selectedNodeIds],
    signals: [signals, selectedSignalIds], insulationJoints: [insulationJoints, selectedInsulationJointIds],
    bufferStops: [bufferStops, selectedBufferStopIds], platforms: [platforms, selectedPlatformIds],
    switches: [switches, selectedSwitchIds], annotations: [annotations, selectedAnnotationIds],
};
const canCopySelection = computed(() => !props.actualCoordinatePreview &&
    Object.values(drawableLayers).some(([, selected]) => selected.value.size > 0));
const fineRotation = shallowRef(null);
const fineRotationActive = computed(() => fineRotation.value !== null);
const canFineRotate = computed(() => !canvasReadonly.value && !props.routePickTarget && !inlineRename.value
    && !hasUnfinishedDrawing() && Object.values(drawableLayers).some(([items]) => items.value.length > 0));
const pendingPaste = shallowRef(null);
const pasteActive = computed(() => pendingPaste.value !== null);
const pastePointerVisible = ref(false);
const lastSelectedEquipmentRef = ref(null);
const hoveredElement = ref(null);
const selectableEquipmentKinds = ["link", "signal", "insulationJoint", "bufferStop", "switch", "platform"];
const searchableObjects = {
    link: displayTracks, node: displayNodes, curve: curves, signal: displaySignals, insulationJoint: displayInsulationJoints,
    bufferStop: displayBufferStops, switch: displaySwitches, platform: platforms, annotation: annotations,
    cell: computed(() => props.cells),
};

const crossPointsVisible = ref(false);
const crossPoints = computed(() => crossPointsVisible.value ? collectCrossPoints() : []);
const crossPointMarkers = computed(() => {
    const points = crossPoints.value;
    // Paint T-junctions above ordinary endpoints, and disconnected endpoints above both.
    return points.filter(point => point.code !== 1 && point.code !== 5)
        .concat(points.filter(point => point.code === 1), points.filter(point => point.code === 5));
});
const perpendicularPoint = ref(null);

const tempLine = ref(null);
const tempSignal = ref({ visible: false, direction: "w", x: 0, y: 0, type: DEFAULT_SIGNAL_TYPE });
const tempInsulationJoint = ref({ visible: false, x: 0, y: 0 });
const tempBufferStop = ref({ visible: false, direction: DEFAULT_BUFFER_STOP_DIRECTION, type: DEFAULT_BUFFER_STOP_TYPE, x: 0, y: 0 });
const tempNode = ref({ visible: false, x: 0, y: 0 });
const tempPlatformPosition = ref(null);
const selectionBox = ref(null);
const selectionBoxDragThreshold = 4;
const annotationTextAnchorRadius = 5;

const movingAnchor = ref(null);
const nodeInteraction = shallowRef(null);
let pendingNodeCoordinateFocus = null;
const annotationInteraction = ref(null);

const finishedCmdList = ref([]);
const revokedCmdList = ref([]);
let mutationDepth = 0;

const selectionBoxView = computed(() => {
    if (!selectionBox.value) {
        return { visible: false, x: 0, y: 0, width: 0, height: 0 };
    }

    const rect = normalizeSelectionBox(selectionBox.value);
    return {
        visible: isSelectionBoxLarge(selectionBox.value),
        windowSelection: isWindowSelection(selectionBox.value),
        x: screenX(rect.minX),
        y: screenY(rect.minY),
        width: screenDeltaX(rect.maxX - rect.minX),
        height: screenDeltaY(rect.maxY - rect.minY),
    };
});

function normalizeDisplayScale(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return 1;
    return parsed;
}

function clampDisplayNumber(value, fallback, min, max) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

function normalizeDisplayTextStyle(source, fallback) {
    const style = source && typeof source === "object" ? source : {};
    return {
        fontSize: clampDisplayNumber(style.fontSize, fallback.fontSize, 6, 96),
        fontFamily: String(style.fontFamily || fallback.fontFamily),
        fontWeight: String(style.fontWeight || fallback.fontWeight),
        fontStyle: String(style.fontStyle || fallback.fontStyle),
        color: String(style.color || fallback.color),
    };
}

function normalizeDisplayStyles(source) {
    const styles = source && typeof source === "object" ? source : {};
    return {
        switchName: normalizeDisplayTextStyle(styles.switchName, defaultEditorDisplayStyles.switchName),
        platformName: normalizeDisplayTextStyle(styles.platformName, defaultEditorDisplayStyles.platformName),
        signalName: normalizeDisplayTextStyle(styles.signalName, defaultEditorDisplayStyles.signalName),
        lineName: normalizeDisplayTextStyle(styles.lineName, defaultEditorDisplayStyles.lineName),
        cellName: normalizeDisplayTextStyle(styles.cellName, defaultEditorDisplayStyles.cellName),
        track: {
            strokeWidth: clampDisplayNumber(styles.track?.strokeWidth, defaultEditorDisplayStyles.track.strokeWidth, 0.5, 24),
            color: String(styles.track?.color || defaultEditorDisplayStyles.track.color),
        },
        curve: {
            strokeWidth: clampDisplayNumber(styles.curve?.strokeWidth, defaultEditorDisplayStyles.curve.strokeWidth, 0.5, 24),
            color: String(styles.curve?.color || defaultEditorDisplayStyles.curve.color),
        },
        platform: {
            strokeWidth: clampDisplayNumber(styles.platform?.strokeWidth, defaultEditorDisplayStyles.platform.strokeWidth, 0.5, 24),
            color: String(styles.platform?.color || defaultEditorDisplayStyles.platform.color),
        },
        signal: {
            scale: clampDisplayNumber(styles.signal?.scale, defaultEditorDisplayStyles.signal.scale, 0.2, 3),
        },
        switch: {
            strokeWidth: clampDisplayNumber(styles.switch?.strokeWidth, defaultEditorDisplayStyles.switch.strokeWidth, 1, 32),
            color: String(styles.switch?.color || defaultEditorDisplayStyles.switch.color),
        },
        node: {
            radius: clampDisplayNumber(styles.node?.radius, defaultEditorDisplayStyles.node.radius, 1, 48),
            color: String(styles.node?.color || defaultEditorDisplayStyles.node.color),
        },
    };
}

function toFiniteNumber(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function screenX(value) {
    return (toFiniteNumber(value) - canvasBounds.value.minX) * safeDisplayScaleX.value;
}

function screenY(value) {
    return (toFiniteNumber(value) - canvasBounds.value.minY) * safeDisplayScaleY.value;
}

function screenDeltaX(value) {
    return toFiniteNumber(value) * safeDisplayScaleX.value;
}

function screenDeltaY(value) {
    return toFiniteNumber(value) * safeDisplayScaleY.value;
}

function platformOutline(corners) {
    return corners.map(({ x, y }) => `${screenX(x)},${screenY(y)}`).join(" ");
}

const platformViews = computed(() => platforms.value.map(platform => {
    const corners = rotatedPlatformCorners(platform);
    const center = { x: (corners[0].x + corners[2].x) / 2, y: (corners[0].y + corners[2].y) / 2 };
    return { platform, outline: platformOutline(corners), center };
}));

function dataX(value) {
    return toFiniteNumber(value) / safeDisplayScaleX.value + canvasBounds.value.minX;
}

function dataY(value) {
    return toFiniteNumber(value) / safeDisplayScaleY.value + canvasBounds.value.minY;
}

function resetCanvasBounds() {
    finishViewportPan(true);
    viewportZoomRevision++;
    cancelFreeZoom();
    const bounds = createDefaultCanvasBounds();
    const stepX = canvasStepX();
    const stepY = canvasStepY();
    canvasBounds.value = {
        minX: alignCanvasMin(bounds.minX, stepX, canvasOriginX()),
        minY: alignCanvasMin(bounds.minY, stepY, canvasOriginY()),
        maxX: alignCanvasMax(bounds.maxX, stepX, canvasOriginX()),
        maxY: alignCanvasMax(bounds.maxY, stepY, canvasOriginY()),
    };
}

function alignCanvasMin(value, step, origin = 0) {
    const safeStep = Math.max(1, toFiniteNumber(step));
    const safeOrigin = toFiniteNumber(origin);
    return Math.floor((toFiniteNumber(value) - safeOrigin) / safeStep) * safeStep + safeOrigin;
}

function alignCanvasMax(value, step, origin = 0) {
    const safeStep = Math.max(1, toFiniteNumber(step));
    const safeOrigin = toFiniteNumber(origin);
    return Math.ceil((toFiniteNumber(value) - safeOrigin) / safeStep) * safeStep + safeOrigin;
}

function canvasStepX() {
    return Math.max(1, toFiniteNumber(props.gridSpacing) || 1);
}

function canvasStepY() {
    return Math.max(1, toFiniteNumber(props.gridSpacing) || 1);
}

function canvasOriginX() {
    return toFiniteNumber(grid.originX);
}

function canvasOriginY() {
    return toFiniteNumber(grid.originY);
}

function normalizeGridOrigin(value, step) {
    const safeStep = Math.max(1, toFiniteNumber(step));
    const remainder = ((toFiniteNumber(value) % safeStep) + safeStep) % safeStep;
    return roundLayoutNumber(remainder);
}

function resetGridOrigin() {
    grid.originX = 0;
    grid.originY = 0;
}

function buildGridSettingsMetadata() {
    const original = layoutMetadata.value.gridSettings;
    const baseline = importedGridBaseline.value;
    if (preserveDocument.value && baseline) {
        // Keep imported precision and extension fields until the corresponding
        // control actually changes. Importing must not round saved grid origins.
        if (props.showGrid === baseline.showGrid && props.gridSpacing === baseline.spacing &&
            grid.originX === baseline.originX && grid.originY === baseline.originY) return original;
        const settings = original && typeof original === "object" ? { ...original } : {};
        if (props.showGrid !== baseline.showGrid) settings.showGrid = props.showGrid !== false;
        if (props.gridSpacing !== baseline.spacing) settings.spacing = canvasStepX();
        if (grid.originX !== baseline.originX) settings.originX = canvasOriginX();
        if (grid.originY !== baseline.originY) settings.originY = canvasOriginY();
        return Object.keys(settings).length > 0 || original ? settings : undefined;
    }
    return {
        ...(original && typeof original === "object" ? original : {}),
        showGrid: props.showGrid !== false,
        spacing: canvasStepX(),
        originX: roundLayoutNumber(canvasOriginX()),
        originY: roundLayoutNumber(canvasOriginY()),
    };
}

function applyGridSettingsMetadata(gridSettings) {
    if (!gridSettings || typeof gridSettings !== "object" || Array.isArray(gridSettings)) return false;

    const originX = Number(gridSettings.originX ?? gridSettings.OriginX ?? 0);
    const originY = Number(gridSettings.originY ?? gridSettings.OriginY ?? 0);
    grid.originX = Number.isFinite(originX) ? roundLayoutNumber(originX) : 0;
    grid.originY = Number.isFinite(originY) ? roundLayoutNumber(originY) : 0;
    return true;
}

function getCanvasScrollContainer() {
    return svgRef.value?.parentElement || null;
}

function adjustCanvasScrollAfterExpansion(deltaLeft, deltaTop) {
    if (deltaLeft <= 0 && deltaTop <= 0) return;
    const scrollContainer = getCanvasScrollContainer();
    if (!scrollContainer) return;
    nextTick(() => {
        if (deltaLeft > 0) scrollContainer.scrollLeft += deltaLeft;
        if (deltaTop > 0) scrollContainer.scrollTop += deltaTop;
    });
}

function scrollDataRectIntoView(rect, options = {}) {
    if (!rect) return false;

    const minX = Math.min(toFiniteNumber(rect.minX), toFiniteNumber(rect.maxX));
    const minY = Math.min(toFiniteNumber(rect.minY), toFiniteNumber(rect.maxY));
    const maxX = Math.max(toFiniteNumber(rect.minX), toFiniteNumber(rect.maxX));
    const maxY = Math.max(toFiniteNumber(rect.minY), toFiniteNumber(rect.maxY));
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return false;

    expandCanvasToIncludeRect({ minX, minY, maxX, maxY }, {
        padding: Math.max(0, toFiniteNumber(options.padding ?? canvasAutoExpandPadding)),
    });

    nextTick(() => {
        const scrollContainer = getCanvasScrollContainer();
        if (!scrollContainer) return;

        const screenMargin = Math.max(0, toFiniteNumber(options.screenMargin ?? 48));
        const left = screenX(minX) - screenMargin;
        const right = screenX(maxX) + screenMargin;
        const top = screenY(minY) - screenMargin;
        const bottom = screenY(maxY) + screenMargin;
        const targetLeft = (left + right - scrollContainer.clientWidth) / 2;
        const targetTop = (top + bottom - scrollContainer.clientHeight) / 2;

        scrollContainer.scrollLeft = Math.max(0, targetLeft);
        scrollContainer.scrollTop = Math.max(0, targetTop);
    });

    return true;
}

const visibleContentRect = computed(() => buildCanvasContentRect(0, props.actualCoordinatePreview, true));

function getFullViewRect(options = {}) {
    const screenMargin = Math.max(0, toFiniteNumber(options.screenMargin ?? 0));
    const rect = screenMargin === 0 ? visibleContentRect.value
        : buildCanvasContentRect(screenMargin, props.actualCoordinatePreview, true);
    return isCanvasContentRectEmpty(rect) ? null : { ...rect };
}

function getFullViewDecorations() {
    const decorations = displaySwitches.value.map(sw => {
        // Branches are ten pixels long. Their direction in the current view may
        // be distorted by independent X/Y zoom; Fit All restores equal scales.
        const bounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
        for (const vector of sw.branchVectorList || []) {
            const x = toFiniteNumber(vector.x);
            const y = toFiniteNumber(vector.y);
            const length = Math.hypot(x, y);
            const dx = length > 0 ? x / length * 10 : 0;
            const dy = length > 0 ? y / length * 10 : -10;
            bounds.minX = Math.min(bounds.minX, dx);
            bounds.maxX = Math.max(bounds.maxX, dx);
            bounds.minY = Math.min(bounds.minY, dy);
            bounds.maxY = Math.max(bounds.maxY, dy);
        }
        return { x: toFiniteNumber(sw.position?.x), y: toFiniteNumber(sw.position?.y), ...bounds };
    });
    const svg = svgRef.value;
    const matrix = svg?.getCTM?.();
    if (!matrix) return decorations;
    const inverse = matrix.inverse();
    // Text and equipment keep their pixel size when the track coordinates zoom.
    // Measure their offsets from data anchors once, then fit at any scale without
    // carrying over the old zoom or reserving a large margin around every edge.
    for (const element of svg.querySelectorAll("[data-fit-x][data-fit-y]")) {
        const x = Number(element.getAttribute("data-fit-x"));
        const y = Number(element.getAttribute("data-fit-y"));
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (svg.ownerDocument.defaultView.getComputedStyle(element).display === "none") continue;
        const box = element.getBBox();
        const elementMatrix = element.getCTM();
        if (!elementMatrix || (box.width === 0 && box.height === 0)) continue;
        const transform = inverse.multiply(elementMatrix);
        const corners = [
            [box.x, box.y], [box.x + box.width, box.y],
            [box.x, box.y + box.height], [box.x + box.width, box.y + box.height],
        ].map(([px, py]) => ({
            x: transform.a * px + transform.c * py + transform.e - screenX(x),
            y: transform.b * px + transform.d * py + transform.f - screenY(y),
        }));
        decorations.push({
            x, y,
            minX: Math.min(...corners.map(point => point.x)),
            maxX: Math.max(...corners.map(point => point.x)),
            minY: Math.min(...corners.map(point => point.y)),
            maxY: Math.max(...corners.map(point => point.y)),
        });
    }
    return decorations;
}

function fullViewScreenRect(rect, decorations, scale, strokeMargin = 0) {
    const bounds = {
        minX: rect.minX * scale - strokeMargin, maxX: rect.maxX * scale + strokeMargin,
        minY: rect.minY * scale - strokeMargin, maxY: rect.maxY * scale + strokeMargin,
    };
    for (const decoration of decorations) {
        bounds.minX = Math.min(bounds.minX, decoration.x * scale + decoration.minX);
        bounds.maxX = Math.max(bounds.maxX, decoration.x * scale + decoration.maxX);
        bounds.minY = Math.min(bounds.minY, decoration.y * scale + decoration.minY);
        bounds.maxY = Math.max(bounds.maxY, decoration.y * scale + decoration.maxY);
    }
    return bounds;
}

function measureViewport(viewport, includeScrollbars = true) {
    if (!viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) return null;
    const style = viewport.ownerDocument?.defaultView?.getComputedStyle(viewport);
    const pixels = key => parseFloat(style?.[key]) || 0;
    // Fit All removes scrollbars and needs the allocated box. Rectangle zoom
    // keeps the full canvas, so it must fit inside the remaining client area.
    const boxWidth = includeScrollbars
        ? (viewport.offsetWidth || viewport.clientWidth) - pixels("borderLeftWidth") - pixels("borderRightWidth")
        : viewport.clientWidth;
    const boxHeight = includeScrollbars
        ? (viewport.offsetHeight || viewport.clientHeight) - pixels("borderTopWidth") - pixels("borderBottomWidth")
        : viewport.clientHeight;
    const width = Math.floor(boxWidth - pixels("paddingLeft") - pixels("paddingRight")) - (includeScrollbars ? 1 : 0);
    const height = Math.floor(boxHeight - pixels("paddingTop") - pixels("paddingBottom")) - (includeScrollbars ? 1 : 0);
    return width > 1 && height > 1 ? { width, height } : null;
}

/** Fit the same geometry and viewport in every host, independent of the current zoom or canvas history. */
function fitFullView(viewport, applyScale) {
    finishViewportPan(true);
    viewportZoomRevision++;
    cancelFreeZoom();
    const size = measureViewport(viewport);
    if (!size || typeof applyScale !== "function") return false;
    const rect = getFullViewRect({ screenMargin: 0 });
    if (!rect) return false;
    const { width, height } = size;
    const margin = Math.min(16, width / 4, height / 4);
    let scale = Math.min(4,
        (width - margin * 2) / Math.max(1, rect.maxX - rect.minX),
        (height - margin * 2) / Math.max(1, rect.maxY - rect.minY));
    if (!Number.isFinite(scale) || scale <= 0) return false;

    const decorations = getFullViewDecorations();
    // SVG getBBox omits stroke widths, including thick selected tracks.
    let strokeMargin = 0;
    for (const line of displayTracks.value) strokeMargin = Math.max(strokeMargin, trackDisplayStyle(line).strokeWidth / 2);
    if (displayedCurves.value.length) strokeMargin = Math.max(strokeMargin, curveDisplayStyle().strokeWidth / 2);
    for (const platform of platforms.value) strokeMargin = Math.max(strokeMargin, platformLineDisplayStyle(platform.id).strokeWidth / 2);
    const boundsAtScale = value => fullViewScreenRect(rect, decorations, value, strokeMargin);
    const fits = bounds => bounds.maxX - bounds.minX <= width - margin * 2 &&
        bounds.maxY - bounds.minY <= height - margin * 2;
    let bounds = boundsAtScale(scale);
    if (!fits(bounds)) {
        let lower = 0;
        let upper = scale;
        if (!fits(boundsAtScale(lower))) {
            // Opposing labels can overlap as zoom increases: the required box
            // is convex, but need not grow monotonically from scale zero.
            const extent = value => {
                const box = boundsAtScale(value);
                return Math.max((box.maxX - box.minX) / (width - margin * 2),
                    (box.maxY - box.minY) / (height - margin * 2));
            };
            let start = 0;
            let end = scale;
            for (let iteration = 0; iteration < 60; iteration += 1) {
                const left = start + (end - start) / 3;
                const right = end - (end - start) / 3;
                if (extent(left) <= extent(right)) end = right;
                else start = left;
            }
            lower = (start + end) / 2;
        }
        if (fits(boundsAtScale(lower))) {
            for (let iteration = 0; iteration < 40; iteration += 1) {
                const middle = (lower + upper) / 2;
                if (fits(boundsAtScale(middle))) lower = middle;
                else upper = middle;
            }
            if (lower > 0) scale = lower;
        }
        bounds = boundsAtScale(scale);
    }
    const centerX = (bounds.minX + bounds.maxX) / 2 / scale;
    const centerY = (bounds.minY + bounds.maxY) / 2 / scale;
    // Rebuild display bounds rather than repeatedly expanding the old canvas.
    // Coordinates in the saved layout and grid origin remain untouched.
    canvasBounds.value = {
        minX: centerX - width / scale / 2,
        maxX: centerX + width / scale / 2,
        minY: centerY - height / scale / 2,
        maxY: centerY + height / scale / 2,
    };
    applyScale(scale);
    nextTick(() => {
        // The host can contain an intermediate stage (e.g. the train overlay).
        viewport.scrollLeft = 0;
        viewport.scrollTop = 0;
    });
    return true;
}

function blockFreeZoomEvent(event) {
    event.preventDefault();
    event.stopPropagation();
}

function cancelFreeZoom(suppressClick = false) {
    freeZoomClickCleanup?.();
    const session = freeZoomSession;
    freeZoomSession = null;
    freeZoomActive.value = false;
    freeZoomBox.value = null;
    if (!session) return;
    const { viewport } = session;
    viewport.removeEventListener("mousedown", onFreeZoomMouseDown, true);
    viewport.removeEventListener("wheel", blockFreeZoomEvent, true);
    window.removeEventListener("mousemove", onFreeZoomMouseMove, true);
    window.removeEventListener("mouseup", onFreeZoomMouseUp, true);
    window.removeEventListener("keydown", onFreeZoomKeydown, true);
    window.removeEventListener("blur", onFreeZoomBlur);
    viewport.classList.remove("station-layout-free-zoom");
    const removeClickGuards = () => {
        viewport.removeEventListener("click", blockFreeZoomEvent, true);
        viewport.removeEventListener("dblclick", blockFreeZoomEvent, true);
        freeZoomClickCleanup = null;
    };
    if (suppressClick) {
        // Keep capture guards through the click dispatched immediately after mouseup.
        const timer = setTimeout(removeClickGuards, 0);
        freeZoomClickCleanup = () => { clearTimeout(timer); removeClickGuards(); };
    } else {
        removeClickGuards();
    }
}

function toggleFreeZoom(viewport, applyScale) {
    finishViewportPan(true);
    viewportZoomRevision++;
    if (freeZoomActive.value) {
        cancelFreeZoom();
        return false;
    }
    if (!measureViewport(viewport) || !svgRef.value || typeof applyScale !== "function") return false;
    cancelPaste();
    freeZoomClickCleanup?.();
    cancelInlineRename();
    clearTemporaryDrawingState();
    cancelSelectionBox();
    finishAnchorInteraction();
    finishNodeInteraction();
    finishAnnotationInteraction();
    clearHoveredElement();
    freeZoomSession = { viewport, applyScale };
    freeZoomActive.value = true;
    viewport.classList.add("station-layout-free-zoom");
    // Capture on the viewport also covers hosts with a train overlay above the SVG.
    viewport.addEventListener("mousedown", onFreeZoomMouseDown, true);
    viewport.addEventListener("wheel", blockFreeZoomEvent, { capture: true, passive: false });
    viewport.addEventListener("click", blockFreeZoomEvent, true);
    viewport.addEventListener("dblclick", blockFreeZoomEvent, true);
    window.addEventListener("mousemove", onFreeZoomMouseMove, true);
    window.addEventListener("mouseup", onFreeZoomMouseUp, true);
    window.addEventListener("keydown", onFreeZoomKeydown, true);
    window.addEventListener("blur", onFreeZoomBlur);
    svgRef.value.focus({ preventScroll: true });
    return true;
}

function freeZoomPoint(event) {
    if (!freeZoomSession) return null;
    const { viewport } = freeZoomSession;
    const bounds = viewport.getBoundingClientRect();
    const svgBounds = svgRef.value.getBoundingClientRect();
    const left = Math.max(svgBounds.left, bounds.left + viewport.clientLeft);
    const top = Math.max(svgBounds.top, bounds.top + viewport.clientTop);
    const right = Math.min(svgBounds.right, bounds.left + viewport.clientLeft + viewport.clientWidth);
    const bottom = Math.min(svgBounds.bottom, bounds.top + viewport.clientTop + viewport.clientHeight);
    if (right <= left || bottom <= top) return null;
    return clientPointToDataPoint(
        Math.min(right, Math.max(left, event.clientX)),
        Math.min(bottom, Math.max(top, event.clientY)),
    );
}

function onFreeZoomMouseDown(event) {
    blockFreeZoomEvent(event);
    if (event.button !== 0) return;
    const point = freeZoomPoint(event);
    if (!point) return;
    freeZoomBox.value = { startX: point.x, startY: point.y, endX: point.x, endY: point.y };
    svgRef.value?.focus({ preventScroll: true });
}

function onFreeZoomMouseMove(event) {
    if (!freeZoomBox.value) return;
    blockFreeZoomEvent(event);
    const point = freeZoomPoint(event);
    if (!point) return;
    freeZoomBox.value.endX = point.x;
    freeZoomBox.value.endY = point.y;
}

function onFreeZoomMouseUp(event) {
    if (event.button !== 0 || !freeZoomBox.value) return;
    onFreeZoomMouseMove(event);
    const view = freeZoomBoxView.value;
    // Require a real rectangle in screen pixels, including at extreme zoom levels.
    if (!view || view.width < selectionBoxDragThreshold || view.height < selectionBoxDragThreshold) {
        freeZoomBox.value = null;
        return;
    }
    const rect = normalizeSelectionBox(freeZoomBox.value);
    const { viewport, applyScale } = freeZoomSession;
    cancelFreeZoom(true);
    void zoomToDataRect(rect, viewport, applyScale);
}

async function zoomToDataRect(rect, viewport, applyScale) {
    viewportZoomRevision++;
    const previousBounds = { ...canvasBounds.value };
    const content = getFullViewRect();
    let size = measureViewport(viewport, false);
    // Scrollbars can appear on either axis after zooming. Re-measure after
    // rendering so the selected rectangle fills the actual visible area.
    for (let attempt = 0; size && attempt < 3; attempt++) {
        const scaleX = size.width / (rect.maxX - rect.minX);
        const scaleY = size.height / (rect.maxY - rect.minY);
        if (![scaleX, scaleY].every(scale => Number.isFinite(scale) && scale > 0)) return;
        const marginX = canvasElementScreenMargin / scaleX;
        const marginY = canvasElementScreenMargin / scaleY;
        // A zoom rectangle is a view target, not a crop of the scrollable canvas.
        // Include all content as well, even if an earlier view had tighter bounds.
        canvasBounds.value = {
            minX: Math.min(previousBounds.minX, rect.minX, content ? content.minX - marginX : rect.minX),
            minY: Math.min(previousBounds.minY, rect.minY, content ? content.minY - marginY : rect.minY),
            maxX: Math.max(previousBounds.maxX, rect.maxX, content ? content.maxX + marginX : rect.maxX),
            maxY: Math.max(previousBounds.maxY, rect.maxY, content ? content.maxY + marginY : rect.maxY),
        };
        const appliedBounds = canvasBounds.value;
        applyScale(scaleX, scaleY);
        await nextTick();
        if (!svgRef.value || canvasBounds.value !== appliedBounds) return;
        const nextSize = measureViewport(viewport, false);
        if (!nextSize) return;
        if (nextSize.width === size.width && nextSize.height === size.height) break;
        size = nextSize;
    }
    viewport.scrollLeft = screenX(rect.minX);
    viewport.scrollTop = screenY(rect.minY);
}

/** Multiply both current scales while keeping the data point below the pointer fixed. */
function zoomAtClientPoint(viewport, clientX, clientY, factor, applyScale) {
    return zoomAtClientPoints(viewport, [{ clientX, clientY, factor }], applyScale);
}

function zoomAtClientPoints(viewport, steps, applyScale, panSession = null, panMoveVersion = 0) {
    const revision = viewportZoomRevision;
    // Serialize frame batches with pan/API calls, but compose the input within
    // each frame in data space so it needs only one render and DOM measurement.
    const operation = pointerZoomQueue.then(async () => {
        if (revision !== viewportZoomRevision || !svgRef.value || typeof applyScale !== "function" || !steps.length ||
            steps.some(step => ![step.clientX, step.clientY, step.factor].every(Number.isFinite) || step.factor <= 0)) return false;
        const size = measureViewport(viewport, false);
        if (!size) return false;
        const frame = viewport.getBoundingClientRect();
        const insideViewport = step => {
            const x = step.clientX - frame.left - viewport.clientLeft;
            const y = step.clientY - frame.top - viewport.clientTop;
            return x >= 0 && y >= 0 && x < viewport.clientWidth && y < viewport.clientHeight;
        };
        steps = steps.filter(insideViewport);
        if (!steps.length) return false;
        let { clientX, clientY } = steps[0];
        const currentX = safeDisplayScaleX.value, currentY = safeDisplayScaleY.value;
        const cached = pointerZoomAnchor;
        // DOM scroll offsets round to pixels. Keep the same data anchor through
        // a wheel burst rather than accumulating that rounding at every notch.
        // Scrolling, moving/resizing the host or changing views invalidates it.
        const reuseAnchor = cached && cached.viewport === viewport && cached.revision === revision &&
            cached.clientX === clientX && cached.clientY === clientY && cached.bounds === canvasBounds.value &&
            cached.scaleX === currentX && cached.scaleY === currentY &&
            cached.scrollLeft === viewport.scrollLeft && cached.scrollTop === viewport.scrollTop &&
            cached.left === frame.left && cached.top === frame.top &&
            cached.width === viewport.clientWidth && cached.height === viewport.clientHeight;
        let point = reuseAnchor ? cached.point : clientPointToDataPoint(clientX, clientY);
        if (!point) return false;
        let scaleX = currentX, scaleY = currentY, changed = false;
        for (const step of steps) {
            // The pointer can move within a frame. Advance its data anchor in
            // the virtual view produced by the preceding step, without rendering.
            point = { x: point.x + (step.clientX - clientX) / scaleX,
                y: point.y + (step.clientY - clientY) / scaleY };
            clientX = step.clientX;
            clientY = step.clientY;
            const minimumFactor = Math.min(1, 0.000001 / Math.min(scaleX, scaleY));
            const maximumFactor = Math.max(1, 1000 / Math.max(scaleX, scaleY));
            const ratio = Math.max(minimumFactor, Math.min(maximumFactor, step.factor));
            changed ||= ratio !== 1;
            scaleX *= ratio;
            scaleY *= ratio;
        }
        if (!changed) return false;
        cancelFreeZoom();
        if (!await positionViewportAnchor(viewport, point, clientX, clientY, scaleX, scaleY, revision, applyScale)) return false;
        // A later drag move may already have been coalesced by the pan frame.
        // Reapply that last grab after zooming around the earlier wheel pointer.
        if (panSession && !panSession.cancelled && panSession.revision === revision && panSession.moveVersion !== panMoveVersion) {
            clientX = panSession.clientX;
            clientY = panSession.clientY;
            point = panSession.point;
            if (!await positionViewportAnchor(viewport, point, clientX, clientY, scaleX, scaleY, revision)) return false;
            panSession.appliedX = clientX;
            panSession.appliedY = clientY;
        }
        const currentFrame = viewport.getBoundingClientRect();
        pointerZoomAnchor = { viewport, revision, clientX, clientY, point, bounds: canvasBounds.value,
            scaleX: safeDisplayScaleX.value, scaleY: safeDisplayScaleY.value,
            scrollLeft: viewport.scrollLeft, scrollTop: viewport.scrollTop,
            left: currentFrame.left, top: currentFrame.top, width: viewport.clientWidth, height: viewport.clientHeight };
        return true;
    });
    pointerZoomQueue = operation.catch(() => false);
    return operation;
}

async function positionViewportAnchor(viewport, point, clientX, clientY, scaleX, scaleY, revision, applyScale) {
    const frame = viewport.getBoundingClientRect();
    const left = point.x - (clientX - frame.left - viewport.clientLeft) / scaleX;
    const top = point.y - (clientY - frame.top - viewport.clientTop) / scaleY;
    const marginX = canvasElementScreenMargin / scaleX, marginY = canvasElementScreenMargin / scaleY;
    const previous = canvasBounds.value;
    const width = viewport.clientWidth / scaleX, height = viewport.clientHeight / scaleY;
    // Existing bounds already contain the layout. During pan only scrolling is
    // needed until an edge is reached; reserve a screen then, not on every move.
    const content = applyScale ? getFullViewRect() : null;
    const next = {
        minX: Math.min(left < previous.minX ? left - Math.max(width, marginX) : previous.minX,
            content ? content.minX - marginX : previous.minX),
        minY: Math.min(top < previous.minY ? top - Math.max(height, marginY) : previous.minY,
            content ? content.minY - marginY : previous.minY),
        maxX: Math.max(left + width > previous.maxX ? left + width + Math.max(width, marginX) : previous.maxX,
            content ? content.maxX + marginX : previous.maxX),
        maxY: Math.max(top + height > previous.maxY ? top + height + Math.max(height, marginY) : previous.maxY,
            content ? content.maxY + marginY : previous.maxY),
    };
    const boundsChanged = Object.keys(next).some(key => next[key] !== previous[key]);
    if (boundsChanged) canvasBounds.value = next;
    const appliedBounds = canvasBounds.value;
    applyScale?.(scaleX, scaleY);
    if (boundsChanged || applyScale) await nextTick();
    if (revision !== viewportZoomRevision || !svgRef.value || canvasBounds.value !== appliedBounds) return false;
    const svgFrame = svgRef.value.getBoundingClientRect();
    viewport.scrollLeft += svgFrame.left + screenX(point.x) - clientX;
    viewport.scrollTop += svgFrame.top + screenY(point.y) - clientY;
    return true;
}

function startViewportPan(event) {
    const viewport = wheelZoomViewport;
    if (event.button !== 2 || (event.buttons & 1) || !props.panEnabled || !viewport || !svgRef.value ||
        event.target?.closest?.('input, textarea, select, [contenteditable="true"]') || !measureViewport(viewport, false)) return;
    const frame = viewport.getBoundingClientRect();
    if (event.clientX < frame.left + viewport.clientLeft || event.clientY < frame.top + viewport.clientTop ||
        event.clientX >= frame.left + viewport.clientLeft + viewport.clientWidth ||
        event.clientY >= frame.top + viewport.clientTop + viewport.clientHeight) return;
    const point = clientPointToDataPoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    finishViewportPan(true);
    cancelFreeZoom();
    clearHoveredElement();
    viewportZoomRevision++;
    pointerZoomAnchor = null;
    viewportPanSession = { viewport, point, revision: viewportZoomRevision, clientX: event.clientX, clientY: event.clientY,
        appliedX: event.clientX, appliedY: event.clientY, moveVersion: 0, pending: false, cancelled: false };
    viewport.classList.add("station-layout-panning");
    window.addEventListener("mousemove", moveViewportPan, true);
    window.addEventListener("mouseup", endViewportPan, true);
    window.addEventListener("keydown", handleViewportPanKeydown, true);
    window.addEventListener("blur", handleViewportPanBlur);
    window.addEventListener("contextmenu", blockPanContextMenu, true);
    emit("pan-start");
}

function requestViewportFrame(callback) {
    const id = window.requestAnimationFrame(() => {
        viewportFrames.delete(id);
        callback();
    });
    viewportFrames.add(id);
}

function scheduleViewportPan(session) {
    if (session.pending || session.cancelled) return;
    session.pending = true;
    requestViewportFrame(() => {
        const operation = pointerZoomQueue.then(async () => {
            if (session.cancelled || session.revision !== viewportZoomRevision || !svgRef.value) return false;
            const x = session.clientX, y = session.clientY;
            const moved = await positionViewportAnchor(session.viewport, session.point, x, y,
                safeDisplayScaleX.value, safeDisplayScaleY.value, session.revision);
            session.appliedX = x;
            session.appliedY = y;
            return moved;
        }).finally(() => {
            session.pending = false;
            if (!session.cancelled && session.revision === viewportZoomRevision &&
                (session.appliedX !== session.clientX || session.appliedY !== session.clientY)) scheduleViewportPan(session);
        });
        pointerZoomQueue = operation.catch(() => false);
    });
}

function moveViewportPan(event) {
    const session = viewportPanSession;
    if (!session) return;
    if (event.buttons !== undefined && !(event.buttons & 2)) { finishViewportPan(true); return; }
    event.preventDefault();
    event.stopPropagation();
    session.clientX = event.clientX;
    session.clientY = event.clientY;
    session.moveVersion++;
    scheduleViewportPan(session);
}

function endViewportPan(event) {
    const session = viewportPanSession;
    if (!session || event.button !== 2) return;
    event.preventDefault();
    event.stopPropagation();
    session.clientX = event.clientX;
    session.clientY = event.clientY;
    session.moveVersion++;
    if (session.clientX !== session.appliedX || session.clientY !== session.appliedY) scheduleViewportPan(session);
    finishViewportPan(false, true);
}

function finishViewportPan(cancelPending = false, suppressTrailingMenu = false) {
    panContextMenuCleanup?.();
    const session = viewportPanSession;
    viewportPanSession = null;
    if (session) {
        session.viewport.classList.remove("station-layout-panning");
        if (cancelPending) { session.cancelled = true; viewportZoomRevision++; }
    }
    window.removeEventListener("mousemove", moveViewportPan, true);
    window.removeEventListener("mouseup", endViewportPan, true);
    window.removeEventListener("keydown", handleViewportPanKeydown, true);
    window.removeEventListener("blur", handleViewportPanBlur);
    const removeContextGuard = () => {
        window.removeEventListener("contextmenu", blockPanContextMenu, true);
        panContextMenuCleanup = null;
    };
    if (session && suppressTrailingMenu) {
        // Windows dispatches contextmenu after mouseup, possibly outside the
        // original viewport. Keep the guard through that same input sequence.
        const timer = setTimeout(removeContextGuard, 0);
        panContextMenuCleanup = () => { clearTimeout(timer); removeContextGuard(); };
    } else removeContextGuard();
}

function handleViewportPanKeydown(event) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finishViewportPan(true);
}

function handleViewportPanBlur() { finishViewportPan(true); }

function blockPanContextMenu(event) {
    event.preventDefault();
    event.stopPropagation();
}

function preventPanContextMenu(event) {
    if (!props.panEnabled || event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
}

function findWheelZoomViewport() {
    if (props.zoomViewport) return props.zoomViewport;
    let element = svgRef.value?.parentElement;
    while (element) {
        const style = element.ownerDocument?.defaultView?.getComputedStyle(element);
        if (/(auto|scroll)/.test(`${style?.overflowX} ${style?.overflowY}`)) return element;
        element = element.parentElement;
    }
    return svgRef.value?.parentElement || null;
}

function bindWheelZoomViewport() {
    const target = findWheelZoomViewport();
    if (target === wheelZoomViewport) return;
    if (wheelZoomViewport) {
        finishViewportPan(true);
        wheelZoomViewport.removeEventListener("wheel", handleWheelZoom, true);
        wheelZoomViewport.removeEventListener("mousedown", startViewportPan, true);
        wheelZoomViewport.removeEventListener("contextmenu", preventPanContextMenu, true);
        viewportZoomRevision++;
        pointerZoomAnchor = null;
        cancelFreeZoom();
    }
    wheelZoomViewport = target;
    wheelZoomViewport?.addEventListener("wheel", handleWheelZoom, { capture: true, passive: false });
    wheelZoomViewport?.addEventListener("mousedown", startViewportPan, true);
    wheelZoomViewport?.addEventListener("contextmenu", preventPanContextMenu, true);
}

function handleWheelZoom(event) {
    const viewport = wheelZoomViewport;
    if (!props.wheelZoomEnabled || !viewport || !svgRef.value || event.defaultPrevented ||
        !Number.isFinite(event.deltaY) || event.deltaY === 0 ||
        event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (viewport.clientWidth <= 1 || viewport.clientHeight <= 1) return;
    event.preventDefault();
    event.stopPropagation();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
    const factor = Math.exp(-Math.max(-480, Math.min(480, pixels)) * 0.0015);
    // Hosts leave automatic fit before the next render or ResizeObserver callback.
    emit("wheel-zoom");
    if (!pendingWheelZoom || pendingWheelZoom.viewport !== viewport || pendingWheelZoom.revision !== viewportZoomRevision) {
        pendingWheelZoom = { viewport, revision: viewportZoomRevision, steps: [] };
    }
    pendingWheelZoom.steps.push({ clientX: event.clientX, clientY: event.clientY, factor });
    pendingWheelZoom.panSession = viewportPanSession;
    pendingWheelZoom.panMoveVersion = viewportPanSession?.moveVersion;
    scheduleWheelZoom();
}

function scheduleWheelZoom() {
    if (wheelZoomFramePending) return;
    wheelZoomFramePending = true;
    requestViewportFrame(async () => {
        const batch = pendingWheelZoom;
        pendingWheelZoom = null;
        try {
            if (batch?.revision === viewportZoomRevision) {
                await zoomAtClientPoints(batch.viewport, batch.steps, (x, y) => {
                    emit("update:displayScaleX", x);
                    emit("update:displayScaleY", y);
                }, batch.panSession, batch.panMoveVersion);
            }
        } finally {
            wheelZoomFramePending = false;
            if (pendingWheelZoom) scheduleWheelZoom();
        }
    });
}

function onFreeZoomKeydown(event) {
    if (event.key === "Escape") {
        blockFreeZoomEvent(event);
        cancelFreeZoom();
    }
}

function onFreeZoomBlur() {
    cancelFreeZoom();
}

function expandCanvasToIncludeRect(rect, options = {}) {
    if (!rect) return false;
    const minX = Math.min(toFiniteNumber(rect.minX), toFiniteNumber(rect.maxX));
    const minY = Math.min(toFiniteNumber(rect.minY), toFiniteNumber(rect.maxY));
    const maxX = Math.max(toFiniteNumber(rect.minX), toFiniteNumber(rect.maxX));
    const maxY = Math.max(toFiniteNumber(rect.minY), toFiniteNumber(rect.maxY));
    const triggerMargin = Math.max(0, toFiniteNumber(options.triggerMargin));
    const padding = Math.max(0, toFiniteNumber(options.padding ?? canvasAutoExpandPadding));
    const bounds = canvasBounds.value;
    const stepX = canvasStepX();
    const stepY = canvasStepY();

    let nextMinX = bounds.minX;
    let nextMinY = bounds.minY;
    let nextMaxX = bounds.maxX;
    let nextMaxY = bounds.maxY;

    if (minX < bounds.minX + triggerMargin) nextMinX = alignCanvasMin(minX - padding, stepX, canvasOriginX());
    if (minY < bounds.minY + triggerMargin) nextMinY = alignCanvasMin(minY - padding, stepY, canvasOriginY());
    if (maxX > bounds.maxX - triggerMargin) nextMaxX = alignCanvasMax(maxX + padding, stepX, canvasOriginX());
    if (maxY > bounds.maxY - triggerMargin) nextMaxY = alignCanvasMax(maxY + padding, stepY, canvasOriginY());

    if (nextMinX === bounds.minX && nextMinY === bounds.minY && nextMaxX === bounds.maxX && nextMaxY === bounds.maxY) {
        return false;
    }

    const deltaLeft = Math.max(0, (bounds.minX - nextMinX) * safeDisplayScaleX.value);
    const deltaTop = Math.max(0, (bounds.minY - nextMinY) * safeDisplayScaleY.value);
    canvasBounds.value = {
        minX: nextMinX,
        minY: nextMinY,
        maxX: nextMaxX,
        maxY: nextMaxY,
    };
    adjustCanvasScrollAfterExpansion(deltaLeft, deltaTop);
    return true;
}

function expandCanvasToIncludePoint(point, options = {}) {
    if (!point) return false;
    const x = toFiniteNumber(point.x);
    const y = toFiniteNumber(point.y);
    return expandCanvasToIncludeRect({ minX: x, minY: y, maxX: x, maxY: y }, options);
}

function anchorScreenX(anchor) {
    return screenX(toFiniteNumber(anchor.x) + anchorParam.size / 2) - anchorParam.size / 2;
}

function anchorScreenY(anchor) {
    return screenY(toFiniteNumber(anchor.y) + anchorParam.size / 2) - anchorParam.size / 2;
}

function normalizePosition(position) {
    return {
        ...(position && typeof position === "object" ? position : {}),
        x: toFiniteNumber(position?.x),
        y: toFiniteNumber(position?.y),
    };
}

function normalizeAnnotation(annotation) {
    return {
        ...annotation,
        id: annotation?.id ?? nextId(),
        text: annotation?.text ?? "Annotation",
        position: normalizePosition(annotation?.position),
        fontFamily: annotation?.fontFamily || "Arial",
        fontSize: toFiniteNumber(annotation?.fontSize) || 16,
        fontWeight: annotation?.fontWeight || "normal",
        fontStyle: annotation?.fontStyle || "normal",
        angle: toFiniteNumber(annotation?.angle),
        textColor: annotation?.textColor || "#ffffff",
    };
}

function buildDefaultAnnotation(x, y) {
    return normalizeAnnotation({
        id: nextId(),
        text: "Annotation",
        position: { x, y },
    });
}

function getCanvasViewportState() {
    return {
        minX: canvasBounds.value.minX,
        minY: canvasBounds.value.minY,
        maxX: canvasBounds.value.maxX,
        maxY: canvasBounds.value.maxY,
        width: svgScreenWidth.value,
        height: svgScreenHeight.value,
        scaleX: safeDisplayScaleX.value,
        scaleY: safeDisplayScaleY.value,
    };
}

function normalizeCurve(curve) {
    return {
        ...curve,
        id: curve?.id ?? nextId(),
        nodeID: curve?.nodeID ?? curve?.vertexNodeID ?? "",
        tangentLinkID1: curve?.tangentLinkID1 ?? curve?.linkID1 ?? "",
        tangentLinkID2: curve?.tangentLinkID2 ?? curve?.linkID2 ?? "",
        radius: toFiniteNumber(curve?.radius) || defaultCurveRadius,
        angle: toFiniteNumber(curve?.angle),
        tangentDistance: toFiniteNumber(curve?.tangentDistance),
        start: normalizePosition(curve?.start ?? { x: curve?.startX, y: curve?.startY }),
        end: normalizePosition(curve?.end ?? { x: curve?.endX, y: curve?.endY }),
        center: normalizePosition(curve?.center ?? { x: curve?.centerX, y: curve?.centerY }),
        largeArcFlag: Number(curve?.largeArcFlag) === 1 ? 1 : 0,
        sweepFlag: Number(curve?.sweepFlag) === 1 ? 1 : 0,
    };
}

function getSelectedAnnotation() {
    if (selectedAnnotationIds.value.size !== 1) return null;
    const [selectedId] = [...selectedAnnotationIds.value];
    return annotations.value.find((annotation) => annotation.id === selectedId) || null;
}

function getAnnotationSnapshot(annotation) {
    if (!annotation) return null;
    return JSON.parse(JSON.stringify(annotation));
}

function emitSelectedAnnotationChange() {
    emit("selected-annotation-change", getAnnotationSnapshot(getSelectedAnnotation()));
}

function getEquipmentCollection(kind) {
    if (kind === "link") return tracks.value;
    if (kind === "signal") return signals.value;
    if (kind === "insulationJoint") return insulationJoints.value;
    if (kind === "bufferStop") return bufferStops.value;
    if (kind === "switch") return switches.value;
    if (kind === "platform") return platforms.value;
    return [];
}

function getEquipmentSelectedSet(kind) {
    if (kind === "link") return selectedLineIds.value;
    if (kind === "signal") return selectedSignalIds.value;
    if (kind === "insulationJoint") return selectedInsulationJointIds.value;
    if (kind === "bufferStop") return selectedBufferStopIds.value;
    if (kind === "switch") return selectedSwitchIds.value;
    if (kind === "platform") return selectedPlatformIds.value;
    return new Set();
}

function setEquipmentSelectedSet(kind, ids) {
    const nextIds = ids instanceof Set ? ids : new Set(ids);
    if (kind === "link") selectedLineIds.value = nextIds;
    if (kind === "signal") selectedSignalIds.value = nextIds;
    if (kind === "insulationJoint") selectedInsulationJointIds.value = nextIds;
    if (kind === "bufferStop") selectedBufferStopIds.value = nextIds;
    if (kind === "switch") selectedSwitchIds.value = nextIds;
    if (kind === "platform") selectedPlatformIds.value = nextIds;
}

function replaceSelectedEquipmentId(kind, previousId, nextId) {
    const nextIds = new Set(getEquipmentSelectedSet(kind));
    nextIds.delete(previousId);
    nextIds.add(nextId);
    setEquipmentSelectedSet(kind, nextIds);
    if (lastSelectedEquipmentRef.value?.kind === kind && lastSelectedEquipmentRef.value?.id === previousId) {
        lastSelectedEquipmentRef.value = { kind, id: nextId };
    }
}

function cloneEquipment(kind, equipment) {
    if (!equipment) return null;
    return {
        kind,
        id: equipment.id,
        data: JSON.parse(JSON.stringify(equipment)),
    };
}

function getEquipmentById(kind, id) {
    return getEquipmentCollection(kind).find((item) => item.id === id) || null;
}

function getLastSelectedEquipment() {
    const lastSelectedEquipment = lastSelectedEquipmentRef.value;
    if (!lastSelectedEquipment) return null;
    if (!getEquipmentSelectedSet(lastSelectedEquipment.kind).has(lastSelectedEquipment.id)) return null;

    return cloneEquipment(lastSelectedEquipment.kind, getEquipmentById(lastSelectedEquipment.kind, lastSelectedEquipment.id));
}

function setLastSelectedEquipment(kind, id) {
    lastSelectedEquipmentRef.value = { kind, id };
}

function getEquipmentForHover(kind, id) {
    if (kind === "node") return getNodeById(id);
    if (kind === "annotation") return getAnnotationById(id);
    if (kind === "cellName") return id == null ? null : { id };
    return getEquipmentById(kind, id);
}

function canHoverElement(kind, id) {
    const equipment = getEquipmentForHover(kind, id);
    if (!equipment) return false;
    if (kind === "cellName") return true;
    if (kind === "node") {
        return Boolean(props.routePickTarget) || editModeCode.value === 0 || (editModeCode.value === 1 && drawingObject.value === "w");
    }
    if (props.routePickTarget) {
        return Boolean(getEquipmentBindingNodeId(equipment));
    }
    return editModeCode.value === 0;
}

function setHoveredElement(kind, id) {
    if (freeZoomActive.value || viewportPanSession) return;
    if (!canHoverElement(kind, id)) return;
    hoveredElement.value = { kind, id };
}

function clearHoveredElement(kind, id) {
    if (!kind) {
        hoveredElement.value = null;
        return;
    }

    if (isElementHovered(kind, id)) {
        hoveredElement.value = null;
    }
}

function isElementHovered(kind, id) {
    const hovered = hoveredElement.value;
    return hovered?.kind === kind && String(hovered.id) === String(id);
}

function isElementSelected(kind, id) {
    if (kind === "link") return isLineSelected(id);
    if (kind === "node") return isNodeSelected(id);
    if (kind === "signal") return isSignalSelected(id);
    if (kind === "insulationJoint") return isInsulationJointSelected(id);
    if (kind === "bufferStop") return isBufferStopSelected(id);
    if (kind === "switch") return isSwitchSelected(id);
    if (kind === "platform") return isPlatformSelected(id);
    if (kind === "annotation") return isAnnotationSelected(id);
    return false;
}

function elementHighlightColor(kind, id) {
    if (isElementSelected(kind, id)) return selectedHighlightColor;
    if (isElementHovered(kind, id)) return hoverHighlightColor;
    return routeEquipmentHighlightColor(kind, id);
}

function routeEquipmentHighlightColor(kind, id) {
    return highlightedRouteEquipmentColors.value.get(`${kind}:${String(id)}`) || "";
}

function elementOutlineColor(kind, id) {
    if (isElementSelected(kind, id)) return selectedOutlineColor;
    if (isElementHovered(kind, id)) return hoverOutlineColor;
    return "";
}

function elementHighlightStyle(kind, id) {
    const highlightColor = elementHighlightColor(kind, id);
    return highlightColor ? { "--equipment-highlight-color": highlightColor } : {};
}

function clearLastSelectedEquipment(predicate) {
    if (!lastSelectedEquipmentRef.value) return;
    if (!predicate || predicate(lastSelectedEquipmentRef.value)) {
        lastSelectedEquipmentRef.value = null;
    }
}

function getSelectedEquipment() {
    const selectedGroups = [];
    for (const kind of selectableEquipmentKinds) {
        const selectedIds = [...getEquipmentSelectedSet(kind)];
        if (selectedIds.length === 0) {
            continue;
        }

        const selectedItems = selectedIds
            .map((id) => getEquipmentCollection(kind).find((item) => item.id === id))
            .filter((item) => item != null);
        if (selectedItems.length > 0) {
            selectedGroups.push({ kind, ids: selectedItems.map((item) => item.id), items: selectedItems });
        }
    }

    if (selectedGroups.length !== 1) return null;

    const selectedGroup = selectedGroups[0];
    if (selectedGroup.items.length === 1) {
        return cloneEquipment(selectedGroup.kind, selectedGroup.items[0]);
    }

    const lastSelectedEquipment = lastSelectedEquipmentRef.value;
    const representativeId = lastSelectedEquipment?.kind === selectedGroup.kind && selectedGroup.ids.some((id) => String(id) === String(lastSelectedEquipment.id))
        ? lastSelectedEquipment.id
        : selectedGroup.ids[0];
    const representative = selectedGroup.items.find((item) => String(item.id) === String(representativeId)) || selectedGroup.items[0];

    return {
        ...cloneEquipment(selectedGroup.kind, representative),
        batch: true,
        ids: selectedGroup.ids,
        items: selectedGroup.items.map((item) => cloneEquipment(selectedGroup.kind, item)),
        count: selectedGroup.items.length,
    };
}

function emitSelectedEquipmentChange() {
    emit("selected-equipment-change", getSelectedEquipment());
}

function clearSelectedDeviceIds() {
    selectedSignalIds.value = new Set();
    selectedInsulationJointIds.value = new Set();
    selectedBufferStopIds.value = new Set();
    selectedSwitchIds.value = new Set();
    selectedPlatformIds.value = new Set();
}

function setSelectedAnnotationIds(ids) {
    selectedAnnotationIds.value = new Set(ids);
    emitSelectedAnnotationChange();
}

function updateSelectedAnnotation(patch) {
    if (canvasReadonly.value) return;

    const selected = getSelectedAnnotation();
    if (!selected) return;

    executeMutation(() => {
        const target = annotations.value.find((annotation) => annotation.id === selected.id);
        if (!target) return;
        if (patch.position) {
            target.position = {
                ...target.position,
                ...patch.position,
            };
        }
        Object.assign(target, { ...patch, position: target.position });
        annotations.value = annotations.value.map((annotation) => annotation.id === target.id ? normalizeAnnotation(target) : annotation);
    });
    emitSelectedAnnotationChange();
}

function annotationTransform(annotation) {
    return `translate(${screenX(annotation.position?.x)},${screenY(annotation.position?.y)}) rotate(${toFiniteNumber(annotation.angle)})`;
}

function roundLayoutNumber(value) {
    return Math.round(toFiniteNumber(value) * layoutCoordinateScale) / layoutCoordinateScale;
}

function shouldShowAnnotationControls(annotation) {
    return !canvasReadonly.value && selectedAnnotationIds.value.size === 1 && isAnnotationSelected(annotation.id);
}

function normalizeSelectionBox(box) {
    return {
        minX: Math.min(toFiniteNumber(box.startX), toFiniteNumber(box.endX)),
        minY: Math.min(toFiniteNumber(box.startY), toFiniteNumber(box.endY)),
        maxX: Math.max(toFiniteNumber(box.startX), toFiniteNumber(box.endX)),
        maxY: Math.max(toFiniteNumber(box.startY), toFiniteNumber(box.endY)),
    };
}

function isWindowSelection(box) {
    return box.endX > box.startX;
}

function isSelectionBoxLarge(box) {
    return (
        Math.abs(screenDeltaX(toFiniteNumber(box.endX) - toFiniteNumber(box.startX))) >= selectionBoxDragThreshold ||
        Math.abs(screenDeltaY(toFiniteNumber(box.endY) - toFiniteNumber(box.startY))) >= selectionBoxDragThreshold
    );
}

const anchorRects = computed(() => {
    if (canvasReadonly.value) return [];

    const list = [];
    for (const line of tracks.value) {
        if (!selectedLineIds.value.has(line.id)) continue;
        const half = anchorParam.size / 2;
        const sp = { id: `sp${line.id}`, lineId: line.id, type: "sp", x: Number(line.x1) - half, y: Number(line.y1) - half };
        const ep = { id: `ep${line.id}`, lineId: line.id, type: "ep", x: Number(line.x2) - half, y: Number(line.y2) - half };
        list.push(sp, ep);
    }
    return list;
});

const gridPatternId = `station-layout-grid-${useId()}`;
const gridPattern = computed(() => {
    if (!props.showGrid || !grid.visible) return null;
    // Keep the grid bounded when fitting very large stations below the manual zoom range.
    const stepX = canvasStepX() * Math.max(1, Math.ceil(8 / (canvasStepX() * safeDisplayScaleX.value)));
    const stepY = canvasStepY() * Math.max(1, Math.ceil(8 / (canvasStepY() * safeDisplayScaleY.value)));
    const width = screenDeltaX(stepX), height = screenDeltaY(stepY);
    // A single tile replaces every grid circle in the scrollable canvas. Put
    // the dot in its center to avoid clipping it at a pattern tile boundary.
    return { width, height, x: screenX(canvasOriginX()) % width - width / 2,
        y: screenY(canvasOriginY()) % height - height / 2 };
});

function createEmptyCanvasContentRect() {
    return {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
    };
}

function isCanvasContentRectEmpty(rect) {
    return !Number.isFinite(rect.minX) || !Number.isFinite(rect.minY) ||
        !Number.isFinite(rect.maxX) || !Number.isFinite(rect.maxY);
}

function includeDataRectInCanvasContentRect(rect, minX, minY, maxX, maxY, screenMargin = 0) {
    const rectMinX = Number(minX);
    const rectMinY = Number(minY);
    const rectMaxX = Number(maxX);
    const rectMaxY = Number(maxY);
    if (![rectMinX, rectMinY, rectMaxX, rectMaxY].every(Number.isFinite)) return;

    // Geometry-only bounds must remain cached when the view scale changes.
    const marginX = screenMargin > 0 ? screenMargin / safeDisplayScaleX.value : 0;
    const marginY = screenMargin > 0 ? screenMargin / safeDisplayScaleY.value : 0;
    rect.minX = Math.min(rect.minX, Math.min(rectMinX, rectMaxX) - marginX);
    rect.minY = Math.min(rect.minY, Math.min(rectMinY, rectMaxY) - marginY);
    rect.maxX = Math.max(rect.maxX, Math.max(rectMinX, rectMaxX) + marginX);
    rect.maxY = Math.max(rect.maxY, Math.max(rectMinY, rectMaxY) + marginY);
}

function includePointInCanvasContentRect(rect, point, screenMargin = canvasElementScreenMargin) {
    if (!point) return;
    includeDataRectInCanvasContentRect(rect, point.x, point.y, point.x, point.y, screenMargin);
}

function includePositionInCanvasContentRect(rect, item, screenMargin = canvasElementScreenMargin) {
    includePointInCanvasContentRect(rect, item?.position, screenMargin);
}

function buildCanvasContentRect(screenMargin = canvasElementScreenMargin, preview = props.actualCoordinatePreview, visibleOnly = false) {
    const rect = createEmptyCanvasContentRect();

    for (const line of (visibleOnly ? renderedTrackSegments.value : preview ? displayTracks.value : tracks.value)) {
        includeDataRectInCanvasContentRect(rect, line.x1, line.y1, line.x2, line.y2, screenMargin);
    }
    for (const curve of (visibleOnly ? displayedCurves.value : preview ? displayCurves.value : curves.value)) {
        if (visibleOnly || curve.radiusY != null) {
            const bounds = getCircularArcBounds(curve, defaultCurveRadius);
            includeDataRectInCanvasContentRect(rect, bounds.minX, bounds.minY, bounds.maxX, bounds.maxY, screenMargin);
        } else {
            // Preserve legacy grid-origin inference and editing canvas expansion.
            includePointInCanvasContentRect(rect, curve.start, screenMargin);
            includePointInCanvasContentRect(rect, curve.end, screenMargin);
            if (curve.center) {
                const radius = Math.max(0, toFiniteNumber(curve.radius));
                includeDataRectInCanvasContentRect(rect,
                    toFiniteNumber(curve.center.x) - radius, toFiniteNumber(curve.center.y) - radius,
                    toFiniteNumber(curve.center.x) + radius, toFiniteNumber(curve.center.y) + radius, screenMargin);
            }
        }
    }
    for (const node of (visibleOnly && !props.showNodes ? [] : preview ? displayNodes.value : nodes.value)) {
        includePointInCanvasContentRect(rect, node, screenMargin);
    }
    for (const signal of (preview ? displaySignals.value : signals.value)) {
        includePositionInCanvasContentRect(rect, signal, screenMargin);
    }
    for (const insulationJoint of (preview ? displayInsulationJoints.value : insulationJoints.value)) {
        includePositionInCanvasContentRect(rect, insulationJoint, screenMargin);
    }
    for (const bufferStop of (preview ? displayBufferStops.value : bufferStops.value)) {
        includePositionInCanvasContentRect(rect, bufferStop, screenMargin);
    }
    for (const platform of platforms.value) {
        for (const point of rotatedPlatformCorners(platform)) includePointInCanvasContentRect(rect, point, screenMargin);
    }
    for (const sw of (preview ? displaySwitches.value : switches.value)) {
        includePositionInCanvasContentRect(rect, sw, screenMargin);
    }
    for (const annotation of annotations.value) {
        includePositionInCanvasContentRect(rect, annotation, screenMargin);
    }

    return rect;
}

function alignGridOriginToCurrentContent() {
    const rect = buildCanvasContentRect(0, false);
    if (isCanvasContentRectEmpty(rect)) {
        resetGridOrigin();
        return false;
    }

    grid.originX = normalizeGridOrigin(rect.minX, canvasStepX());
    grid.originY = normalizeGridOrigin(rect.minY, canvasStepY());
    return true;
}

function ensureCanvasForAllElements() {
    const rect = buildCanvasContentRect(canvasElementScreenMargin);
    if (isCanvasContentRectEmpty(rect)) return false;
    return expandCanvasToIncludeRect(rect, { padding: canvasAutoExpandPadding });
}

function getLinePointAtRate(line, rate) {
    const x1 = toFiniteNumber(line.x1);
    const y1 = toFiniteNumber(line.y1);
    const x2 = toFiniteNumber(line.x2);
    const y2 = toFiniteNumber(line.y2);
    return {
        x: x1 + (x2 - x1) * rate,
        y: y1 + (y2 - y1) * rate,
    };
}

function getPointRateOnLine(line, point) {
    const x1 = toFiniteNumber(line.x1);
    const y1 = toFiniteNumber(line.y1);
    const dx = toFiniteNumber(line.x2) - x1;
    const dy = toFiniteNumber(line.y2) - y1;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared <= 0) return null;

    const rawRate = ((toFiniteNumber(point?.x) - x1) * dx + (toFiniteNumber(point?.y) - y1) * dy) / lengthSquared;
    if (!Number.isFinite(rawRate)) return null;
    return Math.max(0, Math.min(1, rawRate));
}

function mergeHiddenRateRanges(ranges) {
    const normalizedRanges = ranges
        .map((range) => ({
            start: Math.max(0, Math.min(1, Math.min(range.start, range.end))),
            end: Math.max(0, Math.min(1, Math.max(range.start, range.end))),
        }))
        .filter((range) => range.end - range.start > 0.000001)
        .sort((a, b) => a.start - b.start);

    const merged = [];
    for (const range of normalizedRanges) {
        const previous = merged[merged.length - 1];
        if (previous && range.start <= previous.end + 0.000001) {
            previous.end = Math.max(previous.end, range.end);
        } else {
            merged.push({ ...range });
        }
    }

    return merged;
}

function buildVisibleRateRanges(hiddenRanges) {
    const mergedHiddenRanges = mergeHiddenRateRanges(hiddenRanges);
    const visibleRanges = [];
    let cursor = 0;

    for (const hiddenRange of mergedHiddenRanges) {
        if (hiddenRange.start > cursor + 0.000001) {
            visibleRanges.push({ start: cursor, end: hiddenRange.start });
        }
        cursor = Math.max(cursor, hiddenRange.end);
    }

    if (cursor < 1 - 0.000001) {
        visibleRanges.push({ start: cursor, end: 1 });
    }

    return visibleRanges;
}

function addCurveHiddenRange(hiddenRangesByLineID, lineByID, nodeByID, curve, tangentLinkIDKey, tangentPointKey) {
    const lineID = curve?.[tangentLinkIDKey];
    const line = lineByID.get(lineID);
    const node = nodeByID.get(curve?.nodeID);
    if (!line || !node) return;

    const nodeRate = getPointRateOnLine(line, node);
    const tangentRate = getPointRateOnLine(line, curve?.[tangentPointKey]);
    if (nodeRate == null || tangentRate == null) return;

    if (!hiddenRangesByLineID.has(line.id)) {
        hiddenRangesByLineID.set(line.id, []);
    }
    hiddenRangesByLineID.get(line.id).push({ start: nodeRate, end: tangentRate });
}

const renderedTrackSegments = computed(() => {
    const lineByID = new Map(displayTracks.value.map((line) => [line.id, line]));
    const nodeByID = new Map(displayNodes.value.map((node) => [node.id, node]));
    const hiddenRangesByLineID = new Map();

    if (props.showCurveArc) {
        for (const curve of displayCurves.value) {
            addCurveHiddenRange(hiddenRangesByLineID, lineByID, nodeByID, curve, "tangentLinkID1", "start");
            addCurveHiddenRange(hiddenRangesByLineID, lineByID, nodeByID, curve, "tangentLinkID2", "end");
        }
    }

    const segments = [];
    for (const line of displayTracks.value) {
        const visibleRanges = buildVisibleRateRanges(hiddenRangesByLineID.get(line.id) || []);
        visibleRanges.forEach((range, index) => {
            const start = getLinePointAtRate(line, range.start);
            const end = getLinePointAtRate(line, range.end);
            segments.push({
                id: `${line.id}-visible-${index}`,
                line,
                x1: start.x,
                y1: start.y,
                x2: end.x,
                y2: end.y,
                rateStart: range.start,
                rateEnd: range.end,
            });
        });
    }

    return segments;
});

const displayedCurves = computed(() => props.showCurveArc ? displayCurves.value : []);

const linkArrowViews = computed(() => {
    return displayTracks.value.flatMap((line) => buildLinkArrowViews(line));
});

const lineNameViews = computed(() => {
    return displayTracks.value
        .filter((line) => getLineName(line))
        .map((line) => {
            const visibleSegments = renderedTrackSegments.value.filter((segment) => segment.line.id === line.id);
            const labelSegment = visibleSegments
                .map((segment) => ({
                    segment,
                    length: Math.hypot(
                        toFiniteNumber(segment.x2) - toFiniteNumber(segment.x1),
                        toFiniteNumber(segment.y2) - toFiniteNumber(segment.y1)
                    ),
                }))
                .sort((a, b) => b.length - a.length)[0]?.segment;

            if (!labelSegment) return null;

            return {
                id: line.id,
                line,
                x: (toFiniteNumber(labelSegment.x1) + toFiniteNumber(labelSegment.x2)) / 2,
                y: (toFiniteNumber(labelSegment.y1) + toFiniteNumber(labelSegment.y2)) / 2,
            };
        })
        .filter((lineNameView) => lineNameView != null);
});

function parseCellLinkIdList(value) {
    return String(value ?? "")
        .split(/[\s,，;；]+/)
        .map((id) => id.trim())
        .filter((id) => id !== "");
}

function getCellId(cell) {
    return String(cell?.id ?? cell?.ID ?? "").trim();
}

function getCellName(cell) {
    return String(cell?.name ?? cell?.Name ?? getCellId(cell)).trim();
}

function getCellLinkIdList(cell) {
    return parseCellLinkIdList(cell?.linkIDList ?? cell?.LinkIDList);
}

function findLayoutObject(kind, id) {
    if (!id || !Object.hasOwn(searchableObjects, kind)) return null;
    return searchableObjects[kind].value.find(item => (kind === "cell" ? getCellId(item) : String(item.id ?? "").trim()) === id);
}

function findObjectsById(input) {
    const id = String(input ?? "").trim();
    if (!id) return [];
    return Object.keys(searchableObjects).filter(kind => findLayoutObject(kind, id)).map(kind => ({ kind, id }));
}

function scrollToFoundObject(kind, id) {
    const item = findLayoutObject(kind, id);
    if (!item) return;
    let bounds;
    let anchor;
    if (kind === "link" || kind === "cell") {
        const trackIds = new Set(kind === "cell" ? getCellLinkIdList(item) : [id]);
        const visible = renderedTrackSegments.value.filter(segment => trackIds.has(String(segment.line.id).trim()));
        const segments = visible.length ? visible : displayTracks.value.filter(line => trackIds.has(String(line.id).trim()));
        bounds = createEmptyCanvasContentRect();
        let longest = null;
        for (const segment of segments) {
            includeDataRectInCanvasContentRect(bounds, segment.x1, segment.y1, segment.x2, segment.y2);
            if (!longest || segmentLength(segment) > segmentLength(longest)) longest = segment;
        }
        if (!longest) return;
        anchor = getLinePointAtRate(longest, 0.5);
    } else if (kind === "curve") {
        const curve = displayCurves.value.find(curve => curve.id === item.id);
        if (curve) {
            bounds = getCircularArcBounds(curve, defaultCurveRadius);
            anchor = curve.start;
        } else {
            // A corner can become straight when projected onto actual station coordinates.
            anchor = displayNodeById.value.get(String(item.nodeID ?? item.vertexNodeID));
        }
    } else if (kind === "platform") {
        bounds = createEmptyCanvasContentRect();
        for (const point of rotatedPlatformCorners(item)) includePointInCanvasContentRect(bounds, point, 0);
        anchor = item;
    } else {
        anchor = kind === "node" ? item : item.position;
    }
    // Center a real segment or edge when the entire object cannot fit in the viewport.
    const frame = getCanvasScrollContainer();
    if (anchor && (!bounds || (frame && (screenDeltaX(bounds.maxX - bounds.minX) > frame.clientWidth
        || screenDeltaY(bounds.maxY - bounds.minY) > frame.clientHeight)))) {
        bounds = normalizeElementRect(anchor.x, anchor.y, 0, 0);
    }
    if (bounds) scrollDataRectIntoView(bounds);
}

function selectFoundObject(kind, input) {
    const id = String(input ?? "").trim();
    const item = findLayoutObject(kind, id);
    if (!item) return false;
    if (kind === "cell") clearAllSelectedElements();
    else selectElement(kind, item.id);
    // The host may open a panel or enable a hidden layer as part of this selection.
    nextTick(() => scrollToFoundObject(kind, id));
    return true;
}

function segmentLength(segment) {
    return Math.hypot(
        toFiniteNumber(segment.x2) - toFiniteNumber(segment.x1),
        toFiniteNumber(segment.y2) - toFiniteNumber(segment.y1)
    );
}

function createCellNameView(cell, index, segmentsByLineId) {
    const name = getCellName(cell);
    if (!name) return null;

    let weightedX = 0;
    let weightedY = 0;
    let totalLength = 0;
    for (const linkId of new Set(getCellLinkIdList(cell))) {
        const segments = segmentsByLineId.get(linkId) || [];
        for (const segment of segments) {
            const length = segmentLength(segment);
            if (!Number.isFinite(length) || length <= 0) continue;

            weightedX += ((toFiniteNumber(segment.x1) + toFiniteNumber(segment.x2)) / 2) * length;
            weightedY += ((toFiniteNumber(segment.y1) + toFiniteNumber(segment.y2)) / 2) * length;
            totalLength += length;
        }
    }

    if (totalLength <= 0) return null;

    const id = getCellId(cell) || String(index);
    return {
        id,
        key: `${id || "cell"}-${index}`,
        name,
        x: weightedX / totalLength,
        y: weightedY / totalLength,
    };
}

const cellNameViews = computed(() => {
    if (!props.showCellNames || !Array.isArray(props.cells) || props.cells.length === 0) return [];

    const segmentsByLineId = new Map();
    for (const segment of renderedTrackSegments.value) {
        const lineId = String(segment.line?.id ?? "").trim();
        if (!lineId) continue;
        if (!segmentsByLineId.has(lineId)) {
            segmentsByLineId.set(lineId, []);
        }
        segmentsByLineId.get(lineId).push(segment);
    }

    return props.cells
        .map((cell, index) => createCellNameView(cell, index, segmentsByLineId))
        .filter((cellNameView) => cellNameView != null);
});

function emitCellNameClick(cellName) {
    emit("cell-name-click", {
        id: cellName.id,
        name: cellName.name,
    });
}

function getInlineRenameTarget(kind, id) {
    if (kind === "cell") return props.cells.find((cell) => String(getCellId(cell)) === String(id)) || null;
    if (kind === "annotation") return getAnnotationById(id);
    if (!["link", "signal", "switch", "platform"].includes(kind)) return null;
    return getEquipmentById(kind, id);
}

function inlineRenameValue(kind, target) {
    return String(kind === "annotation" ? target.text ?? "" : target.name ?? target.Name ?? "");
}

function canInlineRename() {
    return !canvasReadonly.value && editModeCode.value === 0 && !props.routePickTarget;
}

function getVisibleCanvasBounds() {
    const rect = svgRef.value?.getBoundingClientRect?.();
    const frame = svgRef.value?.parentElement?.getBoundingClientRect();
    const svgLeft = rect?.left ?? 0;
    const svgTop = rect?.top ?? 0;
    return {
        svgLeft, svgTop,
        left: Math.max(0, (frame?.left ?? svgLeft) - svgLeft),
        top: Math.max(0, (frame?.top ?? svgTop) - svgTop),
        right: Math.min(svgScreenWidth.value, (frame?.right ?? rect?.right ?? svgScreenWidth.value) - svgLeft),
        bottom: Math.min(svgScreenHeight.value, (frame?.bottom ?? rect?.bottom ?? svgScreenHeight.value) - svgTop),
    };
}

function beginInlineRename(event, kind, id) {
    if (!canInlineRename() || isAdditiveSelection(event) || (event.button != null && event.button !== 0)) return;
    const target = getInlineRenameTarget(kind, id);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    cancelInlineRename();
    cancelSelectionBox();
    finishAnchorInteraction();
    finishNodeInteraction();
    finishAnnotationInteraction();
    if (kind !== "cell") selectElement(kind, id);

    // The input uses SVG screen coordinates, so zooming and scrolling do not
    // change its text size. Keep it within the currently visible canvas area.
    const { svgLeft, svgTop, left, top, right, bottom } = getVisibleCanvasBounds();
    const width = Math.min(240, Math.max(80, right - left - 12));
    const originalValue = inlineRenameValue(kind, target);
    inlineRename.value = {
        kind, id, originalValue, value: originalValue, width,
        x: Math.max(left + 6, Math.min(event.clientX - svgLeft, right - width - 6)),
        y: Math.max(top + 6, Math.min(event.clientY - svgTop - 16, bottom - 58)),
    };
    const session = inlineRename.value;
    nextTick(() => {
        if (inlineRename.value !== session) return;
        inlineRenameInputRef.value?.focus({ preventScroll: true });
        inlineRenameInputRef.value?.select();
    });
}

function cancelInlineRename() {
    inlineRename.value = null;
}

function editedInlineText(editing) {
    const text = inlineRenameInputRef.value?.value ?? editing.value;
    if (editing.kind === "annotation") return text;
    const name = text.trim();
    return !name && ["signal", "switch", "platform"].includes(editing.kind) ? String(editing.id) : name;
}

function hasEditedInlineText() {
    const editing = inlineRename.value;
    return Boolean(editing && (inlineRenameInputRef.value?.value ?? editing.value) !== editing.originalValue
        && editedInlineText(editing) !== editing.originalValue);
}

function commitInlineRename() {
    const editing = inlineRename.value;
    if (!editing) return;
    // Vue defers v-model updates during IME composition. An outside mousedown
    // can precede compositionend, so keep the text already visible in the input.
    const value = editedInlineText(editing);
    cancelInlineRename();
    if (!canInlineRename()) return;
    const target = getInlineRenameTarget(editing.kind, editing.id);
    if (!target || inlineRenameValue(editing.kind, target) !== editing.originalValue) return;
    if (value === editing.originalValue) return;
    if (editing.kind === "cell") {
        // Cells belong to the host; it also owns the selected Cell form and saving.
        emit("cell-rename", { id: editing.id, name: value });
    } else if (editing.kind === "annotation") {
        executeMutation(() => { target.text = value; });
        emitSelectedAnnotationChange();
    } else {
        updateSelectedEquipment(editing.kind, editing.id, { name: value });
    }
}

function handleInlineRenameKeydown(event) {
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    if (event.key === "Enter") commitInlineRename();
    else cancelInlineRename();
    svgRef.value?.focus({ preventScroll: true });
}

function handleInlineRenameOutside(event) {
    if (inlineRename.value && !inlineRenameContainerRef.value?.contains(event.target)) commitInlineRename();
}

function cloneState() {
    return JSON.parse(
        JSON.stringify({
            latestElementID: latestElementID.value,
            layoutMetadata: layoutMetadata.value,
            layoutRootExtras: layoutRootExtras.value,
            importedCells: importedCells.value,
            preserveDocument: preserveDocument.value,
            importedGridBaseline: importedGridBaseline.value,
            importedLatestElementID: importedLatestElementID.value,
            grid: { ...grid },
            canvasBounds: canvasBounds.value,
            tracks: tracks.value,
            curves: curves.value,
            nodes: nodes.value,
            signals: signals.value,
            insulationJoints: insulationJoints.value,
            bufferStops: bufferStops.value,
            platforms: platforms.value,
            switches: switches.value,
            annotations: annotations.value,
            selectedLineIds: [...selectedLineIds.value],
            selectedCurveIds: [...selectedCurveIds.value],
            selectedNodeIds: [...selectedNodeIds.value],
            selectedSignalIds: [...selectedSignalIds.value],
            selectedInsulationJointIds: [...selectedInsulationJointIds.value],
            selectedBufferStopIds: [...selectedBufferStopIds.value],
            selectedSwitchIds: [...selectedSwitchIds.value],
            selectedPlatformIds: [...selectedPlatformIds.value],
            selectedAnnotationIds: [...selectedAnnotationIds.value],
            lastSelectedEquipment: lastSelectedEquipmentRef.value,
        })
    );
}

function recordUndoState(state) {
    finishedCmdList.value.push(state);
    if (finishedCmdList.value.length > 30) finishedCmdList.value.shift();
    revokedCmdList.value = [];
}

function applyState(state) {
    // History is already a complete editor snapshot. Re-normalizing or syncing
    // it would silently modify imported geometry and discard extension fields.
    cancelFineRotation();
    state = JSON.parse(JSON.stringify(state));
    cancelPaste();
    cancelInlineRename();
    finishNodeInteraction();
    latestElementID.value = state.latestElementID;
    layoutMetadata.value = state.layoutMetadata || {};
    layoutRootExtras.value = state.layoutRootExtras || {};
    importedCells.value = state.importedCells || [];
    preserveDocument.value = state.preserveDocument === true;
    importedGridBaseline.value = state.importedGridBaseline || null;
    importedLatestElementID.value = state.importedLatestElementID ?? 0;
    if (state.grid) Object.assign(grid, state.grid);
    if (state.canvasBounds) canvasBounds.value = state.canvasBounds;
    tracks.value = state.tracks || [];
    curves.value = state.curves || [];
    nodes.value = state.nodes || [];
    signals.value = state.signals || [];
    insulationJoints.value = state.insulationJoints || [];
    bufferStops.value = state.bufferStops || [];
    platforms.value = state.platforms || [];
    switches.value = state.switches || [];
    annotations.value = state.annotations || [];
    selectedLineIds.value = new Set(state.selectedLineIds || []);
    selectedNodeIds.value = new Set(state.selectedNodeIds || []);
    selectedCurveIds.value = new Set(state.selectedCurveIds || []);
    selectedSignalIds.value = new Set(state.selectedSignalIds || []);
    selectedInsulationJointIds.value = new Set(state.selectedInsulationJointIds || []);
    selectedBufferStopIds.value = new Set(state.selectedBufferStopIds || []);
    selectedSwitchIds.value = new Set(state.selectedSwitchIds || []);
    selectedPlatformIds.value = new Set(state.selectedPlatformIds || []);
    selectedAnnotationIds.value = new Set(state.selectedAnnotationIds || []);
    lastSelectedEquipmentRef.value = state.lastSelectedEquipment || null;
    if (state.cellLinks) emit("cell-links-change", state.cellLinks);
    ensureCanvasForAllElements();
    emitSelectedAnnotationChange();
    emitSelectedEquipmentChange();
}

function applyPersistedIds(mappings) {
    if (!mappings || !Object.values(mappings).some(map => Object.keys(map).length)) return;
    cancelFineRotation();
    finishedCmdList.value = finishedCmdList.value.map(state => remapStationLayoutIds(state, mappings));
    revokedCmdList.value = revokedCmdList.value.map(state => remapStationLayoutIds(state, mappings));
    applyState(remapStationLayoutIds(cloneState(), mappings));
}

function applySavedLayout(document) {
    const prepared = prepareLayoutDocument(document, { preserveDocument: true });
    cancelFineRotation();
    const state = cloneState();
    for (const name of layoutCollectionNames) state[name] = prepared.document[name];
    state.importedCells = prepared.document.cells;
    state.layoutMetadata = prepared.metadata;
    state.layoutRootExtras = prepared.rootExtras;
    state.preserveDocument = true;
    applyState(state);
}

let mutationCells = null;

function captureCellLinks(cell) {
    return {
        id: getCellId(cell),
        fields: Object.fromEntries(["linkIDList", "LinkIDList"]
            .filter((key) => hasOwnProperty(cell, key)).map((key) => [key, cell[key]])),
    };
}

function captureHistoryState(target) {
    const state = cloneState();
    if (target.cellLinks) {
        const ids = new Set(target.cellLinks.map((cell) => cell.id));
        state.cellLinks = JSON.parse(JSON.stringify(props.cells.filter((cell) => ids.has(getCellId(cell))).map(captureCellLinks)));
    }
    return state;
}

function executeMutation(mutator, options = {}) {
    if (props.readonly && options?.allowReadonly !== true) return;
    if (props.actualCoordinatePreview && options?.allowReadonly !== true && options?.allowPreview !== true) return;

    const isRootMutation = mutationDepth === 0;
    if (isRootMutation) {
        cancelFineRotation();
        if (pasteActive.value) cancelPaste();
        // A command may replace the objects captured by the current drag.
        if (nodeInteraction.value) finishNodeInteraction();
        recordUndoState(cloneState());
        mutationCells = JSON.parse(JSON.stringify(props.cells));
    }

    mutationDepth += 1;
    try {
        return mutator();
    } finally {
        mutationDepth -= 1;
        if (isRootMutation) {
            const changedCells = finishedCmdList.value.at(-1)?.cellLinks;
            if (changedCells) {
                const ids = new Set(changedCells.map((cell) => cell.id));
                emit("cell-links-change", mutationCells.filter((cell) => ids.has(getCellId(cell))).map(captureCellLinks));
            }
            mutationCells = null;
            ensureCanvasForAllElements();
        }
    }
}

function revoke() {
    if (props.readonly) return;
    cancelFineRotation();
    finishNodeInteraction();

    if (finishedCmdList.value.length === 0) return;
    const prev = finishedCmdList.value.pop();
    revokedCmdList.value.push(captureHistoryState(prev));
    applyState(prev);
}

function redo() {
    if (props.readonly) return;
    cancelFineRotation();
    finishNodeInteraction();

    if (revokedCmdList.value.length === 0) return;
    const next = revokedCmdList.value.pop();
    finishedCmdList.value.push(captureHistoryState(next));
    applyState(next);
}

function collectUsedElementIds() {
    return new Set([
        tracks.value, curves.value, nodes.value, signals.value, insulationJoints.value,
        bufferStops.value, platforms.value, switches.value, annotations.value,
        importedCells.value, props.cells,
    ].flat().map((item) => String(item?.id)));
}

function nextId() {
    const usedIds = collectUsedElementIds();
    const allocated = allocateElementId(latestElementID.value, usedIds);
    latestElementID.value = allocated.next;
    return allocated.id;
}

function allocateElementId(value, usedIds) {
    // The persisted counter is an Int32. Reserve its upper bound for the
    // next-counter value so generating an element never makes saving invalid.
    const maximumCounter = 2147483647;
    let candidate = Number(value);
    if (!Number.isSafeInteger(candidate) || candidate < 0 || candidate >= maximumCounter) candidate = 0;
    while (usedIds.has(String(candidate))) {
        candidate = candidate >= maximumCounter - 1 ? 0 : candidate + 1;
    }
    const id = String(candidate);
    usedIds.add(id);
    return { id, next: candidate + 1 };
}

function createLayoutIdAllocator() {
    const usedIds = collectUsedElementIds();
    let counter = latestElementID.value;
    return {
        allocate() {
            const allocated = allocateElementId(counter, usedIds);
            counter = allocated.next;
            return allocated.id;
        },
        get next() { return counter; },
    };
}

function normalizeNamedEquipment(equipment) {
    const normalized = { ...(equipment || {}) };
    const id = normalized.id == null ? "" : String(normalized.id).trim();
    const name = normalized.name == null ? "" : String(normalized.name).trim();
    normalized.name = name || id;
    return normalized;
}

function getEquipmentBindingNodeId(equipment) {
    return String(
        equipment?.bindingNodeID ??
        equipment?.BindingNodeID ??
        equipment?.bindingNodeId ??
        equipment?.BindingNodeId ??
        ""
    ).trim();
}

function setEquipmentBindingNodeId(equipment, nodeId) {
    if (!equipment) return "";

    const normalizedNodeId = String(nodeId ?? "").trim();
    equipment.bindingNodeID = normalizedNodeId;
    delete equipment.BindingNodeID;
    delete equipment.bindingNodeId;
    delete equipment.BindingNodeId;
    return normalizedNodeId;
}

function normalizeBoundEquipment(equipment) {
    const normalized = { ...(equipment || {}) };
    setEquipmentBindingNodeId(normalized, getEquipmentBindingNodeId(normalized));
    return normalized;
}

function normalizeNamedBoundEquipment(equipment) {
    return normalizeBoundEquipment(normalizeNamedEquipment(equipment));
}

function normalizeBufferStop(bufferStop) {
    const normalized = normalizeBoundEquipment(bufferStop);
    normalized.direction = normalizeBufferStopDirection(normalized.direction ?? normalized.Direction);
    normalized.type = normalizeBufferStopType(normalized.type ?? normalized.Type ?? normalized.style ?? normalized.Style);
    return normalized;
}

function syncEquipmentPositionToBindingNode(equipment) {
    const bindingNode = getNodeById(getEquipmentBindingNodeId(equipment));
    if (!bindingNode) return null;

    setEquipmentBindingNodeId(equipment, bindingNode.id);

    equipment.position = {
        ...(equipment.position || {}),
        x: toFiniteNumber(bindingNode.x),
        y: toFiniteNumber(bindingNode.y),
    };
    return bindingNode;
}

function syncSignalPositionToBindingNode(signal) {
    syncEquipmentPositionToBindingNode(signal);
    return signal;
}

function syncBoundEquipmentToBindingNodes() {
    for (const signal of signals.value) {
        syncEquipmentPositionToBindingNode(signal);
    }
    for (const insulationJoint of insulationJoints.value) {
        syncEquipmentPositionToBindingNode(insulationJoint);
    }
    for (const bufferStop of bufferStops.value) {
        syncEquipmentPositionToBindingNode(bufferStop);
    }
    for (const sw of switches.value) {
        const bindingNode = syncEquipmentPositionToBindingNode(sw);
        if (bindingNode) {
            const rebuiltBranchVectorList = buildSwitchBranchVectorList(bindingNode);
            // Preserve persisted branches when an old or partial layout has no
            // usable track topology instead of silently hiding the switch.
            if (rebuiltBranchVectorList.length > 0 || !Array.isArray(sw.branchVectorList)) {
                sw.branchVectorList = rebuiltBranchVectorList;
            }
        }
    }
}

function getEquipmentDisplayName(equipment, placeholder) {
    const name = equipment?.name == null ? "" : String(equipment.name).trim();
    if (name) return name;
    const id = equipment?.id == null ? "" : String(equipment.id).trim();
    return id || placeholder;
}

function clearSelectedLines() {
    selectedLineIds.value = new Set();
    clearLastSelectedEquipment((selection) => selection.kind === "link");
    finishAnchorInteraction();
    emitSelectedEquipmentChange();
}

function clearSelectedNodes() {
    selectedNodeIds.value = new Set();
    finishNodeInteraction();
}

function clearSelectedEquipment() {
    clearSelectedDeviceIds();
    selectedCurveIds.value = new Set();
    clearLastSelectedEquipment((selection) => selection.kind !== "link");
    selectedAnnotationIds.value = new Set();
    finishAnnotationInteraction();
    emitSelectedAnnotationChange();
    emitSelectedEquipmentChange();
}

function clearAllSelectedElements(options = {}) {
    const notify = options.notify !== false;

    selectedLineIds.value = new Set();
    selectedNodeIds.value = new Set();
    selectedCurveIds.value = new Set();
    clearSelectedDeviceIds();
    selectedAnnotationIds.value = new Set();
    lastSelectedEquipmentRef.value = null;
    finishAnchorInteraction();
    finishNodeInteraction();
    finishAnnotationInteraction();

    if (notify) {
        emitSelectedAnnotationChange();
        emitSelectedEquipmentChange();
    }
}

function clearTemporaryDrawingState() {
    bindingFailure.value = null;
    tempLine.value = null;
    tempSignal.value = { ...tempSignal.value, visible: false };
    tempInsulationJoint.value = { ...tempInsulationJoint.value, visible: false };
    tempBufferStop.value = { ...tempBufferStop.value, visible: false };
    tempNode.value = { ...tempNode.value, visible: false };
    tempPlatformPosition.value = null;
    perpendicularPoint.value = null;
}

function hasUnfinishedDrawing() {
    return Boolean(tempLine.value || tempPlatformPosition.value);
}

function discardPendingEdits() {
    cancelFineRotation();
    cancelPaste();
    cancelInlineRename();
    clearTemporaryDrawingState();
    clearAllSelectedElements();
}

function setEditMode(code) {
    cancelFineRotation();
    cancelPaste();
    cancelFreeZoom();
    cancelInlineRename();
    clearHoveredElement();
    const nextEditModeCode = canvasReadonly.value ? 0 : Number(code);
    if (nextEditModeCode !== 1 || editModeCode.value !== 1) {
        clearTemporaryDrawingState();
    }
    editModeCode.value = nextEditModeCode;
}

function setDrawingSignalType(type) {
    tempSignal.value.type = normalizeSignalType(type);
}

function setDrawingBufferStopDirection(direction) {
    tempBufferStop.value.direction = normalizeBufferStopDirection(direction);
}

function setDrawingBufferStopType(type) {
    tempBufferStop.value.type = normalizeBufferStopType(type);
}

function setDrawingObject(obj) {
    cancelFineRotation();
    cancelFreeZoom();
    if (canvasReadonly.value) return;

    const nextDrawingObject = String(obj || "");
    if (drawingObject.value !== nextDrawingObject) {
        clearTemporaryDrawingState();
    }
    drawingObject.value = nextDrawingObject;
    if (!isDrawingMode.value) return;

    if (nextDrawingObject === "s") {
        startDrawingSignal();
    } else if (nextDrawingObject === "i") {
        startDrawingInsulationJoint();
    } else if (nextDrawingObject === "e") {
        startDrawingBufferStop();
    } else if (nextDrawingObject === "n") {
        startDrawingNode();
    } else if (nextDrawingObject === "p") {
        startDrawingPlatform();
    } else if (nextDrawingObject === "a") {
        cancelSelectionBox();
    }
}

function setMouseGridSnapModeCode(code) {
    mouseGridSnapModeCode.value = Number(code);
}

function setMouseObjectSnapModeCode(code) {
    mouseObjectSnapModeCode.value = Number(code);
}

function clientPointToSvgPoint(clientX, clientY) {
    if (!svgRef.value) return;
    const screenCtm = svgRef.value.getScreenCTM();
    if (!screenCtm) return;

    const point = svgRef.value.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    return point.matrixTransform(screenCtm.inverse());
}

function clientPointToDataPoint(clientX, clientY) {
    const svgPoint = clientPointToSvgPoint(clientX, clientY);
    if (!svgPoint) return null;
    return {
        x: dataX(svgPoint.x),
        y: dataY(svgPoint.y),
    };
}

function snapPointToGrid(point) {
    const gridX = canvasStepX();
    const gridY = canvasStepY();
    const originX = canvasOriginX();
    const originY = canvasOriginY();
    return {
        x: originX + Math.round((toFiniteNumber(point?.x) - originX) / gridX) * gridX,
        y: originY + Math.round((toFiniteNumber(point?.y) - originY) / gridY) * gridY,
    };
}

function applyGridSnapWhenEnabled(point) {
    if (mouseGridSnapModeCode.value !== 1) return normalizePosition(point);
    return snapPointToGrid(point);
}

function getNodeSnapObjects() {
    return nodes.value
        .map((node) => ({
            x: toFiniteNumber(node.x),
            y: toFiniteNumber(node.y),
            id: node.id,
            kind: "node",
        }))
        .filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y));
}

function findNearestPointSnap(point, candidates, threshold) {
    let nearest = null;
    const sourcePoint = normalizePosition(point);

    for (const candidate of candidates) {
        const candidatePoint = normalizePosition(candidate);
        const dist = Math.hypot(candidatePoint.x - sourcePoint.x, candidatePoint.y - sourcePoint.y);
        if (dist > threshold) continue;
        if (!nearest || dist < nearest.dist) {
            nearest = {
                ...candidate,
                x: candidatePoint.x,
                y: candidatePoint.y,
                dist,
            };
        }
    }

    return nearest;
}

function findNearestNodeSnap(point, threshold) {
    return findNearestPointSnap(point, getNodeSnapObjects(), threshold);
}

function findNearestEdgeSnap(point, threshold) {
    let nearest = null;
    const sourcePoint = normalizePosition(point);

    for (const line of tracks.value) {
        const snapPoint = calculatePointSegmentSnap(line, sourcePoint);
        if (!snapPoint || !Number.isFinite(snapPoint.dist)) continue;
        if (snapPoint.dist > threshold) continue;
        if (!nearest || snapPoint.dist < nearest.dist) {
            nearest = {
                x: roundLayoutNumber(snapPoint.x),
                y: roundLayoutNumber(snapPoint.y),
                dist: snapPoint.dist,
                id: line.id,
                kind: "edge",
            };
        }
    }

    return nearest;
}

function resolveObjectSnapPoint(point) {
    if (mouseObjectSnapModeCode.value !== 1) return null;

    const threshold = snapDistance.value;
    const nodeSnap = findNearestNodeSnap(point, threshold);
    if (nodeSnap) return nodeSnap;

    return findNearestEdgeSnap(point, threshold);
}

function resolveCursorSnapPoint(point) {
    const sourcePoint = normalizePosition(point);

    if (mouseGridSnapModeCode.value === 1) {
        const gridPoint = snapPointToGrid(sourcePoint);
        return {
            ...gridPoint,
            kind: "grid",
        };
    }

    const objectSnapPoint = resolveObjectSnapPoint(sourcePoint);
    if (objectSnapPoint) return objectSnapPoint;

    const gridPoint = normalizePosition(sourcePoint);
    return {
        ...gridPoint,
        kind: "free",
    };
}

function updateCursorPosition(clientX, clientY) {
    const dataPoint = clientPointToDataPoint(clientX, clientY);
    if (!dataPoint) return;
    const sourcePoint = normalizePosition(dataPoint);
    const snapPoint = resolveCursorSnapPoint(sourcePoint);
    const snapX = snapPoint.x;
    const snapY = snapPoint.y;

    cursorParam.value.x = snapX;
    cursorParam.value.y = snapY;
    if (editModeCode.value !== 0) {
        expandCanvasToIncludePoint({ x: snapX, y: snapY }, { triggerMargin: canvasEdgeTriggerMargin });
    }

    if (editModeCode.value === 1) {
        if (snapPoint.kind === "edge") {
            perpendicularPoint.value = { x: snapX, y: snapY };
        } else {
            snapPointToLine(sourcePoint.x, sourcePoint.y);
        }
    } else {
        perpendicularPoint.value = null;
    }
    return dataPoint;
}

function isPointInRect(point, rect) {
    const x = toFiniteNumber(point.x);
    const y = toFiniteNumber(point.y);
    return x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY;
}

function crossProduct(a, b, c) {
    return (toFiniteNumber(b.x) - toFiniteNumber(a.x)) * (toFiniteNumber(c.y) - toFiniteNumber(a.y)) -
        (toFiniteNumber(b.y) - toFiniteNumber(a.y)) * (toFiniteNumber(c.x) - toFiniteNumber(a.x));
}

function isPointOnSegment(point, segmentStart, segmentEnd) {
    const tolerance = 1e-6;
    if (Math.abs(crossProduct(segmentStart, segmentEnd, point)) > tolerance) return false;
    return (
        toFiniteNumber(point.x) >= Math.min(toFiniteNumber(segmentStart.x), toFiniteNumber(segmentEnd.x)) - tolerance &&
        toFiniteNumber(point.x) <= Math.max(toFiniteNumber(segmentStart.x), toFiniteNumber(segmentEnd.x)) + tolerance &&
        toFiniteNumber(point.y) >= Math.min(toFiniteNumber(segmentStart.y), toFiniteNumber(segmentEnd.y)) - tolerance &&
        toFiniteNumber(point.y) <= Math.max(toFiniteNumber(segmentStart.y), toFiniteNumber(segmentEnd.y)) + tolerance
    );
}

function doSegmentsIntersect(a, b, c, d) {
    const abC = crossProduct(a, b, c);
    const abD = crossProduct(a, b, d);
    const cdA = crossProduct(c, d, a);
    const cdB = crossProduct(c, d, b);
    const tolerance = 1e-6;

    if (Math.abs(abC) <= tolerance && isPointOnSegment(c, a, b)) return true;
    if (Math.abs(abD) <= tolerance && isPointOnSegment(d, a, b)) return true;
    if (Math.abs(cdA) <= tolerance && isPointOnSegment(a, c, d)) return true;
    if (Math.abs(cdB) <= tolerance && isPointOnSegment(b, c, d)) return true;

    return ((abC > 0 && abD < 0) || (abC < 0 && abD > 0)) && ((cdA > 0 && cdB < 0) || (cdA < 0 && cdB > 0));
}

function doesLineIntersectRect(line, rect) {
    const start = { x: toFiniteNumber(line.x1), y: toFiniteNumber(line.y1) };
    const end = { x: toFiniteNumber(line.x2), y: toFiniteNumber(line.y2) };
    if (isPointInRect(start, rect) || isPointInRect(end, rect)) return true;
    if (Math.max(start.x, end.x) < rect.minX || Math.min(start.x, end.x) > rect.maxX) return false;
    if (Math.max(start.y, end.y) < rect.minY || Math.min(start.y, end.y) > rect.maxY) return false;

    const topLeft = { x: rect.minX, y: rect.minY };
    const topRight = { x: rect.maxX, y: rect.minY };
    const bottomRight = { x: rect.maxX, y: rect.maxY };
    const bottomLeft = { x: rect.minX, y: rect.maxY };

    return (
        doSegmentsIntersect(start, end, topLeft, topRight) ||
        doSegmentsIntersect(start, end, topRight, bottomRight) ||
        doSegmentsIntersect(start, end, bottomRight, bottomLeft) ||
        doSegmentsIntersect(start, end, bottomLeft, topLeft)
    );
}

function normalizeElementRect(x, y, width, height) {
    const left = toFiniteNumber(x);
    const top = toFiniteNumber(y);
    const right = left + toFiniteNumber(width);
    const bottom = top + toFiniteNumber(height);
    return {
        minX: Math.min(left, right),
        minY: Math.min(top, bottom),
        maxX: Math.max(left, right),
        maxY: Math.max(top, bottom),
    };
}

function doRectsIntersect(a, b) {
    return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

function rectContainsBounds(rect, bounds) {
    return bounds.minX >= rect.minX && bounds.maxX <= rect.maxX &&
        bounds.minY >= rect.minY && bounds.maxY <= rect.maxY;
}

function platformIntersectsRect(platform, rect) {
    if (!toFiniteNumber(platform.layoutRotation) && platform.layoutHeightAngle == null) {
        const bounds = normalizeElementRect(platform.x ?? platform.position?.x, platform.y ?? platform.position?.y,
            platform.width, platform.height);
        return doRectsIntersect(bounds, rect);
    }
    const corners = rotatedPlatformCorners(platform);
    const corner = { x: rect.minX, y: rect.minY };
    const sides = [];
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i], b = corners[(i + 1) % corners.length];
        if (doesLineIntersectRect({ x1: a.x, y1: a.y, x2: b.x, y2: b.y }, rect)) return true;
        sides.push(crossProduct(a, b, corner));
    }
    // The selection rectangle may lie wholly inside the platform.
    return toFiniteNumber(platform.width) !== 0 && toFiniteNumber(platform.height) !== 0 &&
        (sides.every(side => side >= 0) || sides.every(side => side <= 0));
}

function symbolGeometryFitsWindow(kind, item, rect) {
    const x = screenX(item.position?.x);
    const y = screenY(item.position?.y);
    if (kind === "switch") {
        return isPointInRect({ x, y }, rect) && (item.branchVectorList || []).every(vector => {
            const branch = switchBranch(item, vector);
            return isPointInRect({ x: x + branch.x2, y: y + branch.y2 }, rect);
        });
    }

    const angle = kind === "annotation" ? toFiniteNumber(item.angle) * Math.PI / 180 : symbolViewRadians(item);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const containsOffset = (dx, dy) => isPointInRect({ x: x + dx * cos - dy * sin, y: y + dx * sin + dy * cos }, rect);

    if (kind === "insulationJoint") return containsOffset(0, -5) && containsOffset(0, 5);
    if (kind === "bufferStop") {
        const direction = normalizeBufferStopDirection(getBufferStopDirectionValue(item)) === "left" ? -1 : 1;
        const offsetY = bufferStopAssetY(item);
        return bufferStopStyleElements(item).every(({ attrs }) =>
            containsOffset(direction * toFiniteNumber(attrs.x1), offsetY + toFiniteNumber(attrs.y1)) &&
            containsOffset(direction * toFiniteNumber(attrs.x2), offsetY + toFiniteNumber(attrs.y2)));
    }

    let left, right, top, bottom;
    if (kind === "signal") {
        const bounds = signalScreenBounds(item);
        left = bounds.left - x;
        right = bounds.right - x;
        top = bounds.top - y;
        bottom = bounds.bottom - y;
    } else {
        const size = toFiniteNumber(item.fontSize) || 16;
        const width = approximateTextWidth(item.text, size);
        left = -width / 2;
        right = width / 2;
        top = -size / 2;
        bottom = size / 2;
    }
    return containsOffset(left, top) && containsOffset(right, top) &&
        containsOffset(left, bottom) && containsOffset(right, bottom);
}

function createWindowSymbolTest(rect) {
    const windowRect = {
        minX: screenX(rect.minX), minY: screenY(rect.minY),
        maxX: screenX(rect.maxX), maxY: screenY(rect.maxY),
    };
    const measured = new Map();
    const svg = svgRef.value;
    const matrix = svg?.getScreenCTM?.();
    if (matrix && svg.querySelectorAll) {
        const point = svg.createSVGPoint();
        point.x = windowRect.minX;
        point.y = windowRect.minY;
        const start = point.matrixTransform(matrix);
        point.x = windowRect.maxX;
        point.y = windowRect.maxY;
        const end = point.matrixTransform(matrix);
        // Glyphs and annotation text keep their pixel size across independent X/Y zoom.
        for (const element of svg.querySelectorAll("[data-window-key]")) {
            const { left, right, top, bottom } = element.getBoundingClientRect();
            if (right > left || bottom > top) {
                measured.set(element.getAttribute("data-window-key"),
                    left >= start.x && top >= start.y && right <= end.x && bottom <= end.y);
            }
        }
    }
    return (kind, item) => measured.get(`${kind}:${item.id}`) ?? symbolGeometryFitsWindow(kind, item, windowRect);
}

function selectElementsInBox(box) {
    const rect = normalizeSelectionBox(box);
    const windowSelection = isWindowSelection(box);
    const matchesSymbol = windowSelection
        ? createWindowSymbolTest(rect)
        : (_kind, item) => isPointInRect(item.position || {}, rect);
    const nodeRadius = windowSelection && props.showNodes ? editorDisplayStyles.value.node.radius : 0;
    const nodeRadiusX = nodeRadius / safeDisplayScaleX.value;
    const nodeRadiusY = nodeRadius / safeDisplayScaleY.value;
    const nodeRect = {
        minX: rect.minX + nodeRadiusX, maxX: rect.maxX - nodeRadiusX,
        minY: rect.minY + nodeRadiusY, maxY: rect.maxY - nodeRadiusY,
    };
    const nextLineIds = new Set(selectedLineIds.value);
    const nextCurveIds = new Set(selectedCurveIds.value);
    const nextNodeIds = new Set(selectedNodeIds.value);
    const nextSignalIds = new Set(selectedSignalIds.value);
    const nextInsulationJointIds = new Set(selectedInsulationJointIds.value);
    const nextBufferStopIds = new Set(selectedBufferStopIds.value);
    const nextSwitchIds = new Set(selectedSwitchIds.value);
    const nextPlatformIds = new Set(selectedPlatformIds.value);
    const nextAnnotationIds = new Set(selectedAnnotationIds.value);

    for (const line of displayTracks.value) {
        const matches = windowSelection
            ? isPointInRect({ x: line.x1, y: line.y1 }, rect) && isPointInRect({ x: line.x2, y: line.y2 }, rect)
            : doesLineIntersectRect(line, rect);
        if (matches) nextLineIds.add(line.id);
    }
    for (const curve of displayedCurves.value) {
        const matches = windowSelection
            ? rectContainsBounds(rect, getCircularArcBounds(curve, defaultCurveRadius))
            : circularArcIntersectsRect(curve, rect, defaultCurveRadius);
        if (matches) nextCurveIds.add(curve.id);
    }
    for (const node of displayNodes.value) {
        if (isPointInRect(node, nodeRect)) nextNodeIds.add(node.id);
    }
    for (const signal of displaySignals.value) {
        if (matchesSymbol("signal", signal)) nextSignalIds.add(signal.id);
    }
    for (const insulationJoint of displayInsulationJoints.value) {
        if (matchesSymbol("insulationJoint", insulationJoint)) nextInsulationJointIds.add(insulationJoint.id);
    }
    for (const bufferStop of displayBufferStops.value) {
        if (matchesSymbol("bufferStop", bufferStop)) nextBufferStopIds.add(bufferStop.id);
    }
    for (const sw of displaySwitches.value) {
        if (matchesSymbol("switch", sw)) nextSwitchIds.add(sw.id);
    }
    for (const platform of platforms.value) {
        const matches = windowSelection
            ? rotatedPlatformCorners(platform).every(point => isPointInRect(point, rect))
            : platformIntersectsRect(platform, rect);
        if (matches) nextPlatformIds.add(platform.id);
    }
    for (const annotation of annotations.value) {
        if (matchesSymbol("annotation", annotation)) nextAnnotationIds.add(annotation.id);
    }

    selectedLineIds.value = nextLineIds;
    selectedCurveIds.value = nextCurveIds;
    selectedNodeIds.value = nextNodeIds;
    selectedSignalIds.value = nextSignalIds;
    selectedInsulationJointIds.value = nextInsulationJointIds;
    selectedBufferStopIds.value = nextBufferStopIds;
    selectedSwitchIds.value = nextSwitchIds;
    selectedPlatformIds.value = nextPlatformIds;
    selectedAnnotationIds.value = nextAnnotationIds;
    finishAnchorInteraction();
    emitSelectedAnnotationChange();
    emitSelectedEquipmentChange();
}

function addSelectionBoxWindowListeners() {
    window.addEventListener("mousemove", onSelectionBoxWindowMouseMove);
    window.addEventListener("mouseup", onSelectionBoxWindowMouseUp);
}

function removeSelectionBoxWindowListeners() {
    window.removeEventListener("mousemove", onSelectionBoxWindowMouseMove);
    window.removeEventListener("mouseup", onSelectionBoxWindowMouseUp);
}

function startSelectionBox(event) {
    const dataPoint = clientPointToDataPoint(event.clientX, event.clientY);
    if (!dataPoint) return;
    selectionBox.value = {
        startX: dataPoint.x,
        startY: dataPoint.y,
        endX: dataPoint.x,
        endY: dataPoint.y,
    };
    addSelectionBoxWindowListeners();
}

function updateSelectionBox(clientX, clientY) {
    if (!selectionBox.value) return;
    const dataPoint = clientPointToDataPoint(clientX, clientY);
    if (!dataPoint) return;
    selectionBox.value.endX = dataPoint.x;
    selectionBox.value.endY = dataPoint.y;
}

function finishSelectionBox() {
    if (!selectionBox.value) return;
    const box = selectionBox.value;
    removeSelectionBoxWindowListeners();
    if (isSelectionBoxLarge(box)) {
        selectElementsInBox(box);
    }
    selectionBox.value = null;
}

function cancelSelectionBox() {
    selectionBox.value = null;
    removeSelectionBoxWindowListeners();
}

function onSelectionBoxWindowMouseMove(event) {
    updateSelectionBox(event.clientX, event.clientY);
}

function onSelectionBoxWindowMouseUp(event) {
    updateSelectionBox(event.clientX, event.clientY);
    finishSelectionBox();
}

function beginDrawLine(x, y) {
    tempLine.value = { x1: x, y1: y, x2: x, y2: y };
}

function drawingLineMouseMove(x, y) {
    if (!tempLine.value) return;
    tempLine.value.x2 = x;
    tempLine.value.y2 = y;
}

function endDrawLine() {
    if (!tempLine.value) return;
    const line = {
        id: "",
        name: "",
        x1: tempLine.value.x1,
        y1: tempLine.value.y1,
        x2: tempLine.value.x2,
        y2: tempLine.value.y2,
        fromNodeID: "",
        toNodeID: "",
    };
    const topologyBefore = props.autoGenerateTopology ? captureTopologyState() : null;
    let topologyImpact = null;
    executeMutation(() => {
        line.id = nextId();
        tracks.value.push(line);
        if (props.autoGenerateTopology) {
            // Keep the completed stroke and all topology changes in one undo step.
            autoSeparateLine();
            autoGenerateNodes();
            autoMergeNode();
            syncBoundEquipmentToBindingNodes();
            refreshCurvesForChangedGeometry({
                lineIds: new Set(tracks.value.map((track) => track.id)),
                nodeIds: new Set(nodes.value.map((node) => node.id)),
            });
            topologyImpact = buildTopologyImpact(topologyBefore);
        }
    });
    tempLine.value = null;
    emitTopologyImpact(topologyImpact);
}

function isAdditiveSelection(event) {
    return event?.ctrlKey || event?.metaKey;
}

function selectElement(kind, id, event) {
    if (!isAdditiveSelection(event)) {
        clearAllSelectedElements({ notify: false });
    }

    if (kind === "node") {
        selectedNodeIds.value = new Set([...selectedNodeIds.value, id]);
    } else if (kind === "curve") {
        selectedCurveIds.value = new Set([...selectedCurveIds.value, id]);
    } else if (kind === "annotation") {
        selectedAnnotationIds.value = new Set([...selectedAnnotationIds.value, id]);
    } else {
        const selectedIds = new Set(getEquipmentSelectedSet(kind));
        selectedIds.add(id);
        setEquipmentSelectedSet(kind, selectedIds);
        setLastSelectedEquipment(kind, id);
    }

    emitSelectedAnnotationChange();
    emitSelectedEquipmentChange();
}

function deleteLine() {
    if (canvasReadonly.value || selectedLineIds.value.size === 0) return;
    deleteTracks(tracks.value.filter((line) => selectedLineIds.value.has(line.id)));
}

function isZeroLengthTrack(line) {
    return Number.isFinite(line.x1) && Number.isFinite(line.y1) && line.x1 === line.x2 && line.y1 === line.y2;
}

function getZeroLengthTrackCount() {
    return tracks.value.filter(isZeroLengthTrack).length;
}

function deleteZeroLengthTracks() {
    if (props.readonly) return;
    deleteTracks(tracks.value.filter(isZeroLengthTrack), { allowPreview: true });
}

function deleteTracks(lines, options) {
    if (lines.length === 0) return;
    const removed = new Set(lines);
    const topologyBefore = captureTopologyState();
    executeMutation(() => {
        const replacements = new Map(lines.map((line) => [String(line.id), []]));
        tracks.value = tracks.value.filter((line) => !removed.has(line));
        replaceTrackReferences(replacements);
        finishAnchorInteraction();
    }, options);
    emitTopologyImpact(buildTopologyImpact(topologyBefore));
    emitSelectedEquipmentChange();
}

// Keep the edit and every dependent reference in the same undo transaction.
function replaceTrackReferences(replacements) {
    if (replacements.size === 0) return;
    rebuildNodeAdjacentLineIds();
    const replacementAtNode = (id, nodeID, position) => {
        const candidates = replacements.get(String(id)) || [];
        if (nodeID) return candidates.find((line) => String(line.fromNodeID) === String(nodeID) || String(line.toNodeID) === String(nodeID));
        return candidates.find((line) => position && isLineEndpoint(line, position));
    };

    for (const sw of switches.value) {
        if (!Array.isArray(sw.branchVectorList)) continue;
        const nodeID = getEquipmentBindingNodeId(sw);
        const node = getNodeById(nodeID);
        sw.branchVectorList = sw.branchVectorList.flatMap((vector) => {
            if (!replacements.has(String(vector.lineID))) return [vector];
            const line = replacementAtNode(vector.lineID, nodeID, sw.position);
            if (!line) return [];
            const direction = getOutgoingLineVector(line, node || sw.position);
            return [{ ...vector, ...(direction || {}), lineID: line.id }];
        });
    }

    curves.value = curves.value.flatMap((curve) => {
        const fields = ["tangentLinkID1", "tangentLinkID2", "linkID1", "linkID2"]
            .filter((key) => replacements.has(String(curve[key])));
        if (fields.length === 0) return [curve];
        const nodeID = curve.nodeID || curve.vertexNodeID;
        for (const key of fields) {
            const line = replacementAtNode(curve[key], nodeID);
            // A corner no longer exists when either incident track is deleted.
            if (!line) {
                selectedCurveIds.value.delete(curve.id);
                return [];
            }
            curve[key] = line.id;
        }
        const node = getNodeById(nodeID);
        const line1 = tracks.value.find((line) => line.id === (curve.tangentLinkID1 || curve.linkID1));
        const line2 = tracks.value.find((line) => line.id === (curve.tangentLinkID2 || curve.linkID2));
        const rebuilt = node && line1 && line2 && buildCurveForCorner(node, line1, line2, curve.radius, curve.id, curve);
        if (!rebuilt) return [curve];
        return [mergeCurveGeometry(curve, rebuilt)];
    });

    const remapCell = (cell) => {
        let updated = cell;
        const keys = preserveDocument.value || hasOwnProperty(cell, "linkIDList") ? ["linkIDList"] : ["LinkIDList"];
        for (const key of keys) {
            if (!hasOwnProperty(cell, key)) continue;
            const ids = parseCellLinkIdList(cell[key]);
            if (!ids.some((id) => replacements.has(id))) continue;
            const nextIds = [...new Set(ids.flatMap((id) => replacements.has(id)
                ? replacements.get(id).map((line) => String(line.id)) : [id]))];
            updated = { ...updated, [key]: Array.isArray(cell[key]) ? nextIds : nextIds.join(",") };
        }
        return updated;
    };
    importedCells.value = importedCells.value.map(remapCell);
    if (mutationCells) {
        const history = finishedCmdList.value.at(-1);
        mutationCells = mutationCells.map((cell) => {
            const updated = remapCell(cell);
            if (updated !== cell) {
                history.cellLinks ||= [];
                if (!history.cellLinks.some((item) => item.id === getCellId(cell))) history.cellLinks.push(captureCellLinks(cell));
            }
            return updated;
        });
    }
    selectedLineIds.value = new Set([...selectedLineIds.value].flatMap((id) => replacements.has(String(id))
        ? replacements.get(String(id)).map((line) => line.id) : [id]));
    clearLastSelectedEquipment((selection) => selection.kind === "link" && replacements.has(String(selection.id)));
}

function splitTrack(line, points, firstIndex = 0) {
    const nodeAtPoint = (point, existingID) => {
        const existing = getNodeById(existingID) || nodes.value.find((node) => isSamePoint(node, point));
        if (existing) return existing;
        const node = { id: nextId(), x: Number(point.x), y: Number(point.y), adjacentLineIDList: [] };
        nodes.value.push(node);
        return node;
    };
    const endpoints = points.map((point, index) => nodeAtPoint(point,
        index === 0 ? line.fromNodeID : index === points.length - 1 ? line.toNodeID : ""));
    return points.slice(0, -1).flatMap((point, index) => {
        const end = points[index + 1];
        if (isSamePoint(point, end)) return [];
        const preferredID = `${line.id}s${index + firstIndex}`;
        const id = tracks.value.some((track) => String(track.id) === preferredID) ? nextId() : preferredID;
        const segment = { ...line, id, x1: point.x, y1: point.y, x2: end.x, y2: end.y,
            fromNodeID: endpoints[index].id, toNodeID: endpoints[index + 1].id };
        // Reserve each new ID before allocating the next segment or node.
        tracks.value.push(segment);
        return [segment];
    });
}

function getBoundEquipmentForNodeIds(nodeIds) {
    const normalizedNodeIds = new Set([...nodeIds].map((nodeId) => String(nodeId ?? "")));
    const collect = (kind, collection) => collection
        .filter((equipment) => normalizedNodeIds.has(getEquipmentBindingNodeId(equipment)))
        .map((equipment) => ({
            kind,
            id: equipment.id,
            name: equipment.name || equipment.id || "",
            bindingNodeID: getEquipmentBindingNodeId(equipment),
        }));

    return [
        ...collect("signal", signals.value),
        ...collect("insulationJoint", insulationJoints.value),
        ...collect("switch", switches.value),
        ...collect("bufferStop", bufferStops.value),
    ];
}

function summarizeBoundEquipment(boundEquipment) {
    return boundEquipment.reduce((counts, equipment) => {
        counts[equipment.kind] = (counts[equipment.kind] || 0) + 1;
        return counts;
    }, {});
}

function getSelectedNodeDeletePlan() {
    const nodeIds = [...selectedNodeIds.value];
    const boundEquipment = getBoundEquipmentForNodeIds(new Set(nodeIds));
    return {
        nodeIds,
        boundEquipment,
        counts: summarizeBoundEquipment(boundEquipment),
        requiresConfirmation: boundEquipment.length > 0,
    };
}

function deleteBoundEquipment(boundEquipment) {
    const idsByKind = boundEquipment.reduce((result, equipment) => {
        if (!result[equipment.kind]) result[equipment.kind] = new Set();
        result[equipment.kind].add(equipment.id);
        return result;
    }, {});

    if (idsByKind.signal) {
        signals.value = signals.value.filter((signal) => !idsByKind.signal.has(signal.id));
        selectedSignalIds.value = new Set([...selectedSignalIds.value].filter((id) => !idsByKind.signal.has(id)));
    }
    if (idsByKind.insulationJoint) {
        insulationJoints.value = insulationJoints.value.filter((ij) => !idsByKind.insulationJoint.has(ij.id));
        selectedInsulationJointIds.value = new Set([...selectedInsulationJointIds.value].filter((id) => !idsByKind.insulationJoint.has(id)));
    }
    if (idsByKind.switch) {
        switches.value = switches.value.filter((sw) => !idsByKind.switch.has(sw.id));
        selectedSwitchIds.value = new Set([...selectedSwitchIds.value].filter((id) => !idsByKind.switch.has(id)));
    }
    if (idsByKind.bufferStop) {
        bufferStops.value = bufferStops.value.filter((bufferStop) => !idsByKind.bufferStop.has(bufferStop.id));
        selectedBufferStopIds.value = new Set([...selectedBufferStopIds.value].filter((id) => !idsByKind.bufferStop.has(id)));
    }
    clearLastSelectedEquipment((selection) => Boolean(idsByKind[selection.kind]?.has(selection.id)));
}

function deleteNode(options = {}) {
    if (canvasReadonly.value) return;

    if (selectedNodeIds.value.size === 0) return;
    const selectedIds = new Set(selectedNodeIds.value);
    const boundEquipment = getBoundEquipmentForNodeIds(selectedIds);
    if (boundEquipment.length > 0 && options?.deleteBoundEquipment !== true) {
        return {
            requiresConfirmation: true,
            nodeIds: [...selectedIds],
            boundEquipment,
            counts: summarizeBoundEquipment(boundEquipment),
        };
    }

    executeMutation(() => {
        nodes.value = nodes.value.filter((n) => !selectedIds.has(n.id));
        for (const line of tracks.value) {
            if (selectedIds.has(line.fromNodeID)) line.fromNodeID = "";
            if (selectedIds.has(line.toNodeID)) line.toNodeID = "";
        }
        curves.value = curves.value.filter((curve) => {
            if (!selectedIds.has(curve.nodeID) && !selectedIds.has(curve.vertexNodeID)) return true;
            selectedCurveIds.value.delete(curve.id);
            return false;
        });
        rebuildNodeAdjacentLineIds();
        selectedNodeIds.value = new Set();
        if (options?.deleteBoundEquipment === true) {
            deleteBoundEquipment(boundEquipment);
        }
    });
    emitSelectedEquipmentChange();
    return {
        deleted: true,
        nodeIds: [...selectedIds],
        boundEquipment,
        counts: summarizeBoundEquipment(boundEquipment),
    };
}

function deleteEquipment() {
    if (canvasReadonly.value) return;

    executeMutation(() => {
        curves.value = curves.value.filter((curve) => !selectedCurveIds.value.has(curve.id));
        signals.value = signals.value.filter((s) => !selectedSignalIds.value.has(s.id));
        insulationJoints.value = insulationJoints.value.filter((i) => !selectedInsulationJointIds.value.has(i.id));
        bufferStops.value = bufferStops.value.filter((b) => !selectedBufferStopIds.value.has(b.id));
        switches.value = switches.value.filter((s) => !selectedSwitchIds.value.has(s.id));
        platforms.value = platforms.value.filter((p) => !selectedPlatformIds.value.has(p.id));
        annotations.value = annotations.value.filter((a) => !selectedAnnotationIds.value.has(a.id));
        clearSelectedEquipment();
    });
}

function getLineList() {
    return tracks.value.map((line) => ({ ...line }));
}

function getNodeList() {
    return nodes.value.map((node) => ({ ...node }));
}

function getBoundTopologyEquipment() {
    return [
        ...signals.value.map((equipment) => ({ kind: "signal", equipment })),
        ...insulationJoints.value.map((equipment) => ({ kind: "insulationJoint", equipment })),
        ...bufferStops.value.map((equipment) => ({ kind: "bufferStop", equipment })),
        ...switches.value.map((equipment) => ({ kind: "switch", equipment })),
    ];
}

function captureTopologyState() {
    const equipmentBindings = new Map();
    for (const { kind, equipment } of getBoundTopologyEquipment()) {
        const id = String(equipment?.id ?? "").trim();
        if (!id) continue;
        equipmentBindings.set(`${kind}:${id}`, getEquipmentBindingNodeId(equipment));
    }

    return {
        lineIds: new Set(tracks.value.map((line) => String(line?.id ?? "")).filter((id) => id !== "")),
        nodeIds: new Set(nodes.value.map((node) => String(node?.id ?? "")).filter((id) => id !== "")),
        equipmentBindings,
        equipmentCount: equipmentBindings.size,
        curveCount: curves.value.length,
        switchCount: switches.value.length,
        hasCells: Array.isArray(props.cells) && props.cells.length > 0,
    };
}

function buildTopologyImpact(before) {
    if (!before) return null;

    const nextLineIds = new Set(tracks.value.map((line) => String(line?.id ?? "")).filter((id) => id !== ""));
    const nextNodeIds = new Set(nodes.value.map((node) => String(node?.id ?? "")).filter((id) => id !== ""));
    const removedLineIds = [...before.lineIds].filter((id) => !nextLineIds.has(id));
    const removedNodeIds = [...before.nodeIds].filter((id) => !nextNodeIds.has(id));
    const addedLineCount = [...nextLineIds].filter((id) => !before.lineIds.has(id)).length;
    const addedNodeCount = [...nextNodeIds].filter((id) => !before.nodeIds.has(id)).length;

    const changedEquipmentBindings = [];
    const missingEquipmentBindings = [];
    for (const { kind, equipment } of getBoundTopologyEquipment()) {
        const id = String(equipment?.id ?? "").trim();
        if (!id) continue;

        const key = `${kind}:${id}`;
        const currentBindingNodeId = getEquipmentBindingNodeId(equipment);
        const previousBindingNodeId = before.equipmentBindings.get(key);
        if (previousBindingNodeId != null && previousBindingNodeId !== currentBindingNodeId) {
            changedEquipmentBindings.push({ kind, id, previousBindingNodeId, currentBindingNodeId });
        }
        if (currentBindingNodeId && !nextNodeIds.has(currentBindingNodeId)) {
            missingEquipmentBindings.push({ kind, id, bindingNodeId: currentBindingNodeId });
        }
    }

    const rewiredExistingTopology = removedLineIds.length > 0 || removedNodeIds.length > 0;
    const topologyChanged = rewiredExistingTopology || addedLineCount > 0 || addedNodeCount > 0;
    const cellsMayNeedRebuild = before.hasCells && topologyChanged;
    const equipmentMayNeedRepair =
        changedEquipmentBindings.length > 0 ||
        missingEquipmentBindings.length > 0 ||
        (rewiredExistingTopology && before.equipmentCount > 0);
    const curvesMayNeedRepair = rewiredExistingTopology && before.curveCount > 0;
    const switchesMayNeedRepair = rewiredExistingTopology && before.switchCount > 0;
    const routesMayNeedReview = rewiredExistingTopology;

    return {
        topologyChanged,
        rewiredExistingTopology,
        removedLineIds,
        removedNodeIds,
        changedEquipmentBindings,
        missingEquipmentBindings,
        cellsMayNeedRebuild,
        equipmentMayNeedRepair,
        curvesMayNeedRepair,
        switchesMayNeedRepair,
        routesMayNeedReview,
        requiresRepair:
            cellsMayNeedRebuild ||
            equipmentMayNeedRepair ||
            curvesMayNeedRepair ||
            switchesMayNeedRepair ||
            routesMayNeedReview,
    };
}

function emitTopologyImpact(impact) {
    if (!impact?.requiresRepair) return;
    emit("topology-rebuilt", impact);
}

function calculatePointDist(p1, p2) {
    return Math.trunc(Math.hypot(Number(p2.x) - Number(p1.x), Number(p2.y) - Number(p1.y)));
}

function calculatePointSegmentSnap(line, point) {
    const x1 = Number(line.x1);
    const y1 = Number(line.y1);
    const x2 = Number(line.x2);
    const y2 = Number(line.y2);
    const x0 = Number(point.x);
    const y0 = Number(point.y);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;

    if (lengthSquared === 0) {
        return { x: x1, y: y1, dist: Math.hypot(x0 - x1, y0 - y1) };
    }

    const positionRate = Math.max(0, Math.min(1, ((x0 - x1) * dx + (y0 - y1) * dy) / lengthSquared));
    const x = x1 + positionRate * dx;
    const y = y1 + positionRate * dy;
    return { x, y, dist: Math.hypot(x0 - x, y0 - y) };
}

function trackIntersections(l1, l2, { includeOverlapEndpoints = false } = {}) {
    const first = [{ x: Number(l1.x1), y: Number(l1.y1) }, { x: Number(l1.x2), y: Number(l1.y2) }];
    const second = [{ x: Number(l2.x1), y: Number(l2.y1) }, { x: Number(l2.x2), y: Number(l2.y2) }];
    const dx1 = first[1].x - first[0].x;
    const dy1 = first[1].y - first[0].y;
    const dx2 = second[1].x - second[0].x;
    const dy2 = second[1].y - second[0].y;
    if ((dx1 === 0 && dy1 === 0) || (dx2 === 0 && dy2 === 0)) return [];
    const determinant = dx1 * dy2 - dy1 * dx2;
    // Subtracting decimal endpoint coordinates also introduces roundoff, especially far from the origin.
    const xScale = Math.max(Math.abs(first[0].x), Math.abs(first[1].x), Math.abs(second[0].x), Math.abs(second[1].x));
    const yScale = Math.max(Math.abs(first[0].y), Math.abs(first[1].y), Math.abs(second[0].y), Math.abs(second[1].y));
    const determinantTolerance = 8 * Number.EPSILON *
        (xScale * (Math.abs(dy1) + Math.abs(dy2)) + yScale * (Math.abs(dx1) + Math.abs(dx2)));
    const parallel = Math.abs(determinant) <= determinantTolerance;

    // Use the stored endpoint coordinates, even for a straight or nearly straight joint.
    const overlapEndpoints = [];
    for (const [rate1, a] of first.entries()) {
        for (const [rate2, b] of second.entries()) {
            if (a.x !== b.x || a.y !== b.y) continue;
            const point = { x: a.x, y: a.y, rate1, rate2 };
            if (parallel) {
                const other1 = first[1 - rate1];
                const other2 = second[1 - rate2];
                // An overlap has no unique crossing for splitting, but its coincident ends can have separate nodes.
                if ((other1.x - a.x) * (other2.x - a.x) + (other1.y - a.y) * (other2.y - a.y) > 0) {
                    if (!includeOverlapEndpoints) return [];
                    overlapEndpoints.push(point);
                    continue;
                }
            }
            return [point];
        }
    }
    if (parallel) return overlapEndpoints;

    const offsetX = second[0].x - first[0].x;
    const offsetY = second[0].y - first[0].y;
    const rate1 = (offsetX * dy2 - offsetY * dx2) / determinant;
    const rate2 = (offsetX * dy1 - offsetY * dx1) / determinant;
    return [{ x: first[0].x + rate1 * dx1, y: first[0].y + rate1 * dy1, rate1, rate2 }];
}

function calculateCrossPoint(l1, l2) {
    return trackIntersections(l1, l2)[0] ?? null;
}

function isSamePoint(p1, p2) {
    return Math.hypot(Number(p2.x) - Number(p1.x), Number(p2.y) - Number(p1.y)) < 1;
}

function findNodeAtPosition(x, y) {
    return nodes.value.find((node) => isSamePoint(node, { x, y })) || null;
}

function isLineEndpoint(line, point) {
    return isSamePoint(point, { x: line.x1, y: line.y1 }) || isSamePoint(point, { x: line.x2, y: line.y2 });
}

function isPointOnLineSegment(line, point) {
    const x1 = Number(line.x1);
    const y1 = Number(line.y1);
    const x2 = Number(line.x2);
    const y2 = Number(line.y2);
    const x = Number(point.x);
    const y = Number(point.y);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);

    if (length === 0) return isSamePoint(point, { x: x1, y: y1 });
    if (x < Math.min(x1, x2) - 1 || x > Math.max(x1, x2) + 1) return false;
    if (y < Math.min(y1, y2) - 1 || y > Math.max(y1, y2) + 1) return false;

    const distanceToLine = Math.abs(dy * x - dx * y + x2 * y1 - y2 * x1) / length;
    return distanceToLine < 1;
}

function getLinePointPositionRate(line, point) {
    const dx = Number(line.x2) - Number(line.x1);
    const dy = Number(line.y2) - Number(line.y1);
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) return 0;
    return ((Number(point.x) - Number(line.x1)) * dx + (Number(point.y) - Number(line.y1)) * dy) / lengthSquared;
}

function roundedEndpointOnInterior(source, target) {
    const dx = target.x2 - target.x1;
    const dy = target.y2 - target.y1;
    const length = Math.hypot(dx, dy);
    // Snapping rounds each coordinate independently to 0.001. Test whether the target line
    // passes through that rounding box; distances along a shallow branch magnify the error.
    const halfStep = 0.5 / layoutCoordinateScale;
    const tolerance = halfStep * (Math.abs(dx) + Math.abs(dy)) + crossPointEpsilon * length;
    const inBand = (x, y) => Math.abs((x - target.x1) * dy - (y - target.y1) * dx) <= tolerance;
    const atStart = inBand(source.x1, source.y1);
    const atEnd = inBand(source.x2, source.y2);
    if (atStart === atEnd) return null;
    const point = atStart ? { x: Number(source.x1), y: Number(source.y1) } : { x: Number(source.x2), y: Number(source.y2) };
    const targetRate = getLinePointPositionRate(target, point);
    if (Math.min(targetRate, 1 - targetRate) * length <= halfStep * Math.SQRT2) return null;
    return point;
}

function roundedTJunctionMarker(l1, l2, crossPoint) {
    if ([0, 1].includes(crossPoint.rate1) && [0, 1].includes(crossPoint.rate2)) return null;
    const first = roundedEndpointOnInterior(l1, l2);
    const second = roundedEndpointOnInterior(l2, l1);
    if (Boolean(first) === Boolean(second)) return null;
    const relation = { code: 1, breakingLineList: [first ? l2 : l1] };
    return { ...(first ?? second), code: relation.code, relation };
}

function getCrossPointRelation(l1, l2, crossPoint, tolerance) {
    function locate(line, rate) {
        const startDistance = Math.hypot(crossPoint.x - line.x1, crossPoint.y - line.y1);
        const endDistance = Math.hypot(crossPoint.x - line.x2, crossPoint.y - line.y2);
        const nearest = Math.min(startDistance, endDistance);
        const atEndpoint = nearest <= crossPointEpsilon;
        const onSegment = atEndpoint || (rate >= 0 && rate <= 1);
        return { line, startDistance, endDistance, nearest, atEndpoint, onSegment };
    }
    const first = locate(l1, crossPoint.rate1);
    const second = locate(l2, crossPoint.rate2);
    const segmentsIntersect = first.onSegment && second.onSegment;
    if (segmentsIntersect) {
        if (first.atEndpoint && second.atEndpoint) {
            const endpointNodeId = ({ line, startDistance, endDistance }) => String((startDistance <= endDistance
                ? line.fromNodeID ?? line.FromNodeID : line.toNodeID ?? line.ToNodeID) ?? "");
            const id = endpointNodeId(first);
            const shared = id.trim() !== "" && id === endpointNodeId(second) && displayNodeById.value.has(id);
            return { code: shared ? 0 : 5 };
        }
        if (first.atEndpoint || second.atEndpoint) return { code: 1, breakingLineList: [first.atEndpoint ? l2 : l1] };
    }

    const bothExtended = !first.onSegment && !second.onSegment;
    if (bothExtended && Math.max(first.nearest, second.nearest) > tolerance) return { code: 6 };
    const snapPointList = [];
    if (first.onSegment !== second.onSegment) {
        // A red warning for a gap must land on one of the two tracks.
        for (const [source, target] of [[l1, l2], [l2, l1]]) {
            if (isNearTrackInterior({ x: source.x1, y: source.y1 }, target, tolerance)) {
                snapPointList.push({ line: source, point: 1 });
            }
            if (isNearTrackInterior({ x: source.x2, y: source.y2 }, target, tolerance)) {
                snapPointList.push({ line: source, point: 2 });
            }
        }
        return snapPointList.length ? { code: 3, snapPointList } : { code: 6 };
    }

    for (const { line, startDistance, endDistance } of [first, second]) {
        if (startDistance <= tolerance) snapPointList.push({ line, point: 1 });
        if (endDistance <= tolerance) snapPointList.push({ line, point: 2 });
    }
    if (bothExtended) return { code: 4, snapPointList };
    if (snapPointList.length) return { code: 3, snapPointList };
    return { code: 2, breakingLineList: [l1, l2] };
}

function isNearTrackInterior(endpoint, target, tolerance) {
    const foot = calculatePointSegmentSnap(target, endpoint);
    if (foot.dist <= crossPointEpsilon || foot.dist > tolerance) return false;
    // A clamped projection at either end is an endpoint-to-endpoint gap.
    return Math.hypot(foot.x - target.x1, foot.y - target.y1) > crossPointEpsilon &&
        Math.hypot(foot.x - target.x2, foot.y - target.y2) > crossPointEpsilon;
}

function collectCrossPoints() {
    const lineSet = getLineList();
    const tolerance = Math.max(0, toFiniteNumber(props.nodeMergeTolerance));
    const bounds = lineSet.map(({ x1, y1, x2, y2 }) => ({
        minX: Math.min(x1, x2) - tolerance, maxX: Math.max(x1, x2) + tolerance,
        minY: Math.min(y1, y2) - tolerance, maxY: Math.max(y1, y2) + tolerance,
    }));
    const points = [];
    for (let i = 0; i < lineSet.length; i += 1) {
        for (let j = i + 1; j < lineSet.length; j += 1) {
            if (!doRectsIntersect(bounds[i], bounds[j])) continue;
            const l1 = lineSet[i];
            const l2 = lineSet[j];
            for (const crossPoint of trackIntersections(l1, l2, { includeOverlapEndpoints: true })) {
                // Use the snapped endpoint for a yellow T and the geometric intersection for warnings.
                const junction = roundedTJunctionMarker(l1, l2, crossPoint);
                if (junction) {
                    points.push(junction);
                    continue;
                }
                const relation = getCrossPointRelation(l1, l2, crossPoint, tolerance);
                if (relation.code <= 5) points.push({ x: crossPoint.x, y: crossPoint.y, code: relation.code, relation });
            }
        }
    }
    return points;
}

function markCrossPoint() {
    crossPointsVisible.value = true;
    return crossPoints.value;
}

function removeCrossPoint() {
    crossPointsVisible.value = false;
}

function snapLine() {
    executeMutation(() => {
        // Read current geometry so reciprocal snaps meet instead of exchanging old endpoint positions.
        const candidates = tracks.value.map(toRaw);
        const nodeById = new Map(nodes.value.map(node => [String(node.id), node]));
        const snappedNodes = new Set();
        const movedNodeIds = new Set();
        const changedLineIds = new Set();
        const ends = [["fromNodeID", "x1", "y1"], ["toNodeID", "x2", "y2"]];

        for (const sourceLine of tracks.value) {
            for (const [binding, xKey, yKey] of ends) {
                const nodeId = String(sourceLine[binding] ?? "");
                const node = nodeById.get(nodeId);
                if (node && snappedNodes.has(nodeId)) continue;
                const endpoint = { x: Number(sourceLine[xKey]), y: Number(sourceLine[yKey]) };
                let closestSnap = null;
                for (const targetLine of candidates) {
                    if (targetLine.id === sourceLine.id) continue;
                    // Tracks meeting at this node move together and cannot serve as its snap target.
                    if (node && (String(targetLine.fromNodeID ?? "") === nodeId ||
                        String(targetLine.toNodeID ?? "") === nodeId)) continue;
                    const snapPoint = calculatePointSegmentSnap(targetLine, endpoint);
                    if (snapPoint.dist > autoSeparateLineTolerance.value) continue;
                    if (!closestSnap || snapPoint.dist < closestSnap.dist) {
                        closestSnap = snapPoint;
                    }
                }
                if (!closestSnap) continue;
                if (node) {
                    snappedNodes.add(nodeId);
                    if (node.x !== closestSnap.x || node.y !== closestSnap.y) {
                        node.x = closestSnap.x;
                        node.y = closestSnap.y;
                        movedNodeIds.add(nodeId);
                    }
                    updateLinesForNode(node, changedLineIds);
                } else if (endpoint.x !== closestSnap.x || endpoint.y !== closestSnap.y) {
                    sourceLine[xKey] = closestSnap.x;
                    sourceLine[yKey] = closestSnap.y;
                    changedLineIds.add(sourceLine.id);
                }
            }
        }

        for (const nodeId of movedNodeIds) syncBoundEquipmentForNode(nodeById.get(nodeId));
        refreshCurvesForChangedGeometry({ lineIds: changedLineIds, nodeIds: movedNodeIds });
    });
}

function autoMergeNode() {
    const isRootMutation = mutationDepth === 0;
    const topologyBefore = isRootMutation ? captureTopologyState() : null;
    const tolerance = Number(props.nodeMergeTolerance);
    if (!Number.isFinite(tolerance) || tolerance < 0 || nodes.value.length < 2) return;

    const sourceNodes = getNodeList();
    const visitedNodeIDs = new Set();
    const mergeGroups = [];

    for (const node of sourceNodes) {
        if (visitedNodeIDs.has(node.id)) continue;

        const group = [];
        const pendingNodes = [node];
        visitedNodeIDs.add(node.id);

        while (pendingNodes.length > 0) {
            const currentNode = pendingNodes.pop();
            group.push(currentNode);

            for (const candidateNode of sourceNodes) {
                if (visitedNodeIDs.has(candidateNode.id)) continue;
                const distance = Math.hypot(Number(candidateNode.x) - Number(currentNode.x), Number(candidateNode.y) - Number(currentNode.y));
                if (distance <= tolerance) {
                    visitedNodeIDs.add(candidateNode.id);
                    pendingNodes.push(candidateNode);
                }
            }
        }

        if (group.length > 1) {
            mergeGroups.push(group);
        }
    }

    if (mergeGroups.length === 0) return;

    executeMutation(() => {
        const nodeIDMergeMap = new Map();
        const removedNodeIDs = new Set();

        for (const group of mergeGroups) {
            const targetNodeID = group[0].id;
            for (const node of group) {
                nodeIDMergeMap.set(node.id, targetNodeID);
                if (node.id !== targetNodeID) {
                    removedNodeIDs.add(node.id);
                }
            }
        }

        const resolveNodeID = (nodeID) => nodeIDMergeMap.get(nodeID) || nodeID;

        nodes.value = nodes.value.filter((node) => !removedNodeIDs.has(node.id));
        const nodeByID = new Map(nodes.value.map((node) => [node.id, node]));

        for (const line of tracks.value) {
            line.fromNodeID = resolveNodeID(line.fromNodeID);
            line.toNodeID = resolveNodeID(line.toNodeID);

            const fromNode = nodeByID.get(line.fromNodeID);
            const toNode = nodeByID.get(line.toNodeID);
            if (fromNode) {
                line.x1 = fromNode.x;
                line.y1 = fromNode.y;
            }
            if (toNode) {
                line.x2 = toNode.x;
                line.y2 = toNode.y;
            }
        }

        const removedLineIDs = new Set();
        tracks.value = tracks.value.filter((line) => {
            const isSameNodeLine = line.fromNodeID && line.fromNodeID === line.toNodeID && isSamePoint({ x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 });
            if (isSameNodeLine) {
                removedLineIDs.add(line.id);
                return false;
            }
            return true;
        });

        const adjacentLineIDSetByNodeID = new Map(nodes.value.map((node) => [node.id, new Set()]));
        const addAdjacentLine = (nodeID, lineID) => {
            const lineIDSet = adjacentLineIDSetByNodeID.get(nodeID);
            if (lineIDSet) {
                lineIDSet.add(lineID);
            }
        };

        for (const line of tracks.value) {
            addAdjacentLine(line.fromNodeID, line.id);
            addAdjacentLine(line.toNodeID, line.id);
        }

        for (const node of nodes.value) {
            node.adjacentLineIDList = [...(adjacentLineIDSetByNodeID.get(node.id) || [])];
        }

        const rebindToMergedNode = (equipment, afterRebind) => {
            const targetNodeID = resolveNodeID(getEquipmentBindingNodeId(equipment));
            const targetNode = nodeByID.get(targetNodeID);
            if (!targetNode) return;
            setEquipmentBindingNodeId(equipment, targetNodeID);
            equipment.position = {
                ...(equipment.position || {}),
                x: targetNode.x,
                y: targetNode.y,
            };
            if (afterRebind) {
                afterRebind(equipment, targetNode);
            }
        };

        for (const signal of signals.value) {
            rebindToMergedNode(signal);
        }
        for (const insulationJoint of insulationJoints.value) {
            rebindToMergedNode(insulationJoint);
        }
        for (const bufferStop of bufferStops.value) {
            rebindToMergedNode(bufferStop);
        }
        for (const sw of switches.value) {
            rebindToMergedNode(sw, (switchItem, targetNode) => {
                switchItem.branchVectorList = buildSwitchBranchVectorList(targetNode);
            });
        }

        selectedNodeIds.value = new Set([...selectedNodeIds.value].map((nodeID) => resolveNodeID(nodeID)).filter((nodeID) => nodeByID.has(nodeID)));
        selectedLineIds.value = new Set([...selectedLineIds.value].filter((lineID) => !removedLineIDs.has(lineID)));
        clearLastSelectedEquipment((selection) => selection.kind === "link" && removedLineIDs.has(selection.id));
        finishAnchorInteraction();
        for (const curve of curves.value) {
            curve.nodeID = resolveNodeID(curve.nodeID);
            if (curve.vertexNodeID != null) curve.vertexNodeID = resolveNodeID(curve.vertexNodeID);
        }
        replaceTrackReferences(new Map([...removedLineIDs].map((id) => [String(id), []])));
        refreshCurvesForChangedGeometry({
            lineIds: new Set(tracks.value.map((line) => line.id)),
            nodeIds: new Set(nodes.value.map((node) => node.id)),
        });
    });
    const topologyImpact = isRootMutation ? buildTopologyImpact(topologyBefore) : null;
    emitTopologyImpact(topologyImpact);
    return topologyImpact;
}

function autoSeparateLine() {
    const isRootMutation = mutationDepth === 0;
    const topologyBefore = isRootMutation ? captureTopologyState() : null;
    executeMutation(() => {
        const lineSet = getLineList();
        const candidateLineDict = {};

        const addSplitPoint = (line, point) => {
            if (!Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) return;
            if (!isPointOnLineSegment(line, point)) return;
            if (isLineEndpoint(line, point)) return;
            if (!candidateLineDict[line.id]) {
                candidateLineDict[line.id] = { line, pointList: [] };
            }
            if (!candidateLineDict[line.id].pointList.some((p) => isSamePoint(p, point))) {
                candidateLineDict[line.id].pointList.push({ x: point.x, y: point.y });
            }
        };

        const addEndpointBreakPoint = (endpoint, targetLine) => {
            if (isPointOnLineSegment(targetLine, endpoint)) {
                addSplitPoint(targetLine, endpoint);
                return;
            }

            const snapPoint = calculatePointSegmentSnap(targetLine, endpoint);
            if (snapPoint.dist < autoSeparateLineTolerance.value) {
                addSplitPoint(targetLine, { x: snapPoint.x, y: snapPoint.y });
            }
        };

        for (let i = 0; i < lineSet.length; i += 1) {
            for (let j = i + 1; j < lineSet.length; j += 1) {
                const l1 = lineSet[i];
                const l2 = lineSet[j];
                const crossPoint = calculateCrossPoint(l1, l2);

                if (crossPoint && isPointOnLineSegment(l1, crossPoint) && isPointOnLineSegment(l2, crossPoint)) {
                    addSplitPoint(l1, crossPoint);
                    addSplitPoint(l2, crossPoint);
                }

                addEndpointBreakPoint({ x: Number(l1.x1), y: Number(l1.y1) }, l2);
                addEndpointBreakPoint({ x: Number(l1.x2), y: Number(l1.y2) }, l2);
                addEndpointBreakPoint({ x: Number(l2.x1), y: Number(l2.y1) }, l1);
                addEndpointBreakPoint({ x: Number(l2.x2), y: Number(l2.y2) }, l1);
            }
        }

        const replacements = new Map();
        const nextTracks = [...tracks.value.filter((line) => !candidateLineDict[line.id])];

        for (const lineID of Object.keys(candidateLineDict)) {
            const line = candidateLineDict[lineID].line;
            const pList = candidateLineDict[lineID].pointList;
            pList.push({ x: line.x1, y: line.y1 });
            pList.push({ x: line.x2, y: line.y2 });

            for (const p of pList) {
                p.positionRate = getLinePointPositionRate(line, p);
            }
            pList.sort((a, b) => (a.positionRate < b.positionRate ? -1 : 1));

            const segments = splitTrack(line, pList);
            replacements.set(String(line.id), segments);
            nextTracks.push(...segments);
        }

        tracks.value = nextTracks;
        if (replacements.size > 0) {
            // A T-junction's unsplit branch must join the newly created node too.
            for (const line of tracks.value) {
                for (const [key, x, y] of [["fromNodeID", "x1", "y1"], ["toNodeID", "x2", "y2"]]) {
                    if (line[key]) continue;
                    const node = nodes.value.find((item) => isSamePoint(item, { x: line[x], y: line[y] }));
                    if (node) line[key] = node.id;
                }
            }
        }
        replaceTrackReferences(replacements);
    });
    const topologyImpact = isRootMutation ? buildTopologyImpact(topologyBefore) : null;
    emitTopologyImpact(topologyImpact);
    return topologyImpact;
}

function startDrawingSignal() {
    tempSignal.value.visible = true;
}

function drawingSignalMouseMove(x, y) {
    if (!tempSignal.value.visible) return;
    tempSignal.value.x = x;
    tempSignal.value.y = y;
}

function placeSignal(bindingNode) {
    executeMutation(() => {
        const id = nextId();
        signals.value.push({
            id,
            name: id,
            type: normalizeSignalType(tempSignal.value.type),
            position: { x: toFiniteNumber(bindingNode.x), y: toFiniteNumber(bindingNode.y) },
            direction: tempSignal.value.direction,
            bindingNodeID: bindingNode.id,
        });
    });
}

function startDrawingInsulationJoint() {
    tempInsulationJoint.value.visible = true;
}

function drawingInsulationJointMouseMove(x, y) {
    if (!tempInsulationJoint.value.visible) return;
    tempInsulationJoint.value.x = x;
    tempInsulationJoint.value.y = y;
}

function placeInsulationJoint(bindingNode, x, y) {
    executeMutation(() => {
        insulationJoints.value.push({
            id: nextId(),
            type: "normal",
            position: { x, y },
            bindingNodeID: bindingNode.id,
        });
    });
}

function startDrawingBufferStop() {
    tempBufferStop.value.visible = true;
}

function drawingBufferStopMouseMove(x, y) {
    if (!tempBufferStop.value.visible) return;
    tempBufferStop.value.x = x;
    tempBufferStop.value.y = y;
}

function placeBufferStop(bindingNode, x, y) {
    executeMutation(() => {
        bufferStops.value.push({
            id: nextId(),
            direction: normalizeBufferStopDirection(tempBufferStop.value.direction),
            type: normalizeBufferStopType(tempBufferStop.value.type),
            position: { x, y },
            bindingNodeID: bindingNode.id,
        });
    });
}

function startDrawingNode() {
    tempNode.value.visible = true;
}

function getPerpendicular(x1, y1, x2, y2, x0, y0) {
    if (y1 === y2) return { x: x0, y: y1 };
    if (x1 === x2) return { x: x1, y: y0 };
    const a = y1 - y2;
    const b = -(x1 - x2);
    const c = -x2 * (y1 - y2) + y2 * (x1 - x2);
    const x = (b * b * x0 - a * b * y0 - a * c) / (a * a + b * b);
    const y = (a * a * y0 - a * b * x0 - b * c) / (a * a + b * b);
    return { x, y };
}

function calculatePointLineSnap(x1, y1, x2, y2, x0, y0) {
    const perpendicular = getPerpendicular(x1, y1, x2, y2, x0, y0);
    if (perpendicular.x < Math.min(x1, x2) || perpendicular.x > Math.max(x1, x2)) return null;
    if (perpendicular.y < Math.min(y1, y2) || perpendicular.y > Math.max(y1, y2)) return null;
    const dist = calculatePointDist(perpendicular, { x: x0, y: y0 });
    if (dist > 30) return null;
    return perpendicular;
}

function snapPointToLine(x, y) {
    let found = null;
    for (const line of tracks.value) {
        const p = calculatePointLineSnap(Number(line.x1), Number(line.y1), Number(line.x2), Number(line.y2), x, y);
        if (p) {
            found = p;
            break;
        }
    }
    perpendicularPoint.value = found;
    return found;
}

function drawingNodeMouseMove(x, y) {
    if (!tempNode.value.visible) return;
    tempNode.value.x = x;
    tempNode.value.y = y;
}

function drawingNodeMouseDown(x, y) {
    if (findNodeAtPosition(x, y)) return;

    const lineList = getLineList();
    let minDistLine = null;
    let minSnapPoint = null;
    let minDist = Number.MAX_SAFE_INTEGER;

    for (const line of lineList) {
        const snapPoint = calculatePointLineSnap(Number(line.x1), Number(line.y1), Number(line.x2), Number(line.y2), x, y);
        if (!snapPoint) continue;
        const dist = calculatePointDist(snapPoint, { x, y });
        if (dist < minDist) {
            minDist = dist;
            minDistLine = line;
            minSnapPoint = snapPoint;
        }
    }

    if (!minSnapPoint || !minDistLine) return;

    const topologyBefore = captureTopologyState();
    executeMutation(() => {
        const nodeX = roundLayoutNumber(minSnapPoint.x);
        const nodeY = roundLayoutNumber(minSnapPoint.y);
        const segments = splitTrack(minDistLine, [
            { x: minDistLine.x1, y: minDistLine.y1 }, { x: nodeX, y: nodeY },
            { x: minDistLine.x2, y: minDistLine.y2 },
        ], 1);
        tracks.value = tracks.value.filter((line) => line.id !== minDistLine.id);
        replaceTrackReferences(new Map([[String(minDistLine.id), segments]]));
    });
    emitTopologyImpact(buildTopologyImpact(topologyBefore));
}

function autoGenerateNodes() {
    const isRootMutation = mutationDepth === 0;
    const topologyBefore = isRootMutation ? captureTopologyState() : null;
    executeMutation(() => {
        const previousNodeByID = new Map(nodes.value.map((node) => [node.id, { ...node }]));
        const previousNodes = nodes.value.map((node) => ({ ...node }));
        // Keep existing IDs reserved, including isolated equipment binding nodes.
        const nodeList = [];
        const findReusablePreviousNode = (x, y) => {
            const point = { x: Number(x), y: Number(y) };
            return previousNodes.find((node) => isSamePoint(node, point)) || null;
        };
        const getOrCreateNode = (x, y) => {
            const found = nodeList.find((n) => isSamePoint(n, { x, y }));
            if (found) return found;
            const previousNode = findReusablePreviousNode(x, y);
            const n = {
                ...(previousNode || {}),
                id: String(previousNode?.id ?? "").trim() || nextId(),
                x: Number(x),
                y: Number(y),
                adjacentLineIDList: [],
            };
            nodeList.push(n);
            if (!previousNode) nodes.value.push(n);
            return n;
        };

        for (const l of tracks.value) {
            const n1 = getOrCreateNode(l.x1, l.y1);
            const n2 = getOrCreateNode(l.x2, l.y2);
            l.fromNodeID = n1.id;
            l.toNodeID = n2.id;
            n1.adjacentLineIDList.push(l.id);
            n2.adjacentLineIDList.push(l.id);
        }

        const usedNodeIDs = new Set(nodeList.map((node) => node.id));
        nodes.value = [...nodeList, ...previousNodes.filter((node) => !usedNodeIDs.has(node.id))
            .map((node) => ({ ...node, adjacentLineIDList: [] }))];
        for (const curve of curves.value) {
            const previousNode = previousNodeByID.get(curve.nodeID);
            if (!previousNode) continue;
            const nextNode = nodeList.find((node) => isSamePoint(node, previousNode));
            if (nextNode) {
                curve.nodeID = nextNode.id;
            }
        }
        refreshCurvesForChangedGeometry({
            lineIds: new Set(tracks.value.map((line) => line.id)),
            nodeIds: new Set(nodes.value.map((node) => node.id)),
        });
    });
    const topologyImpact = isRootMutation ? buildTopologyImpact(topologyBefore) : null;
    emitTopologyImpact(topologyImpact);
    return topologyImpact;
}

function buildSwitchBranchVectorList(node) {
    const adjacentLineIDSet = new Set(getNodeAdjacentLineIds(node));
    const adjacentLines = tracks.value.filter((line) => adjacentLineIDSet.has(String(line.id)));
    const vectorList = [];
    const nodeID = String(node?.id ?? "");

    for (const line of adjacentLines) {
        if (String(line.fromNodeID ?? "") === nodeID) {
            vectorList.push({ x: Number(line.x2) - Number(line.x1), y: Number(line.y2) - Number(line.y1), lineID: line.id });
        } else if (String(line.toNodeID ?? "") === nodeID) {
            vectorList.push({ x: Number(line.x1) - Number(line.x2), y: Number(line.y1) - Number(line.y2), lineID: line.id });
        }
    }

    return vectorList;
}

function getNodeAdjacentLineIds(node) {
    if (!Array.isArray(node?.adjacentLineIDList)) return [];
    return node.adjacentLineIDList.map((lineID) => String(lineID)).filter((lineID) => lineID !== "");
}

function canAutoGenerateSwitchForNode(node) {
    const adjacentLineCount = getNodeAdjacentLineIds(node).length;
    return adjacentLineCount === 3 || adjacentLineCount === 4;
}

function resolveSwitchType(vectorList) {
    let acuteAngleNum = 0;
    let obtuseAngleNum = 0;
    let isSingleSwitch = false;

    for (let i = 0; i < vectorList.length; i += 1) {
        for (let j = i + 1; j < vectorList.length; j += 1) {
            const innerProduct = vectorList[i].x * vectorList[j].x + vectorList[i].y * vectorList[j].y;
            const absI = Math.hypot(vectorList[i].x, vectorList[i].y);
            const absJ = Math.hypot(vectorList[j].x, vectorList[j].y);
            if (absI === 0 || absJ === 0) continue;
            const cos = clampCos(innerProduct / (absI * absJ));
            if (Math.abs(cos + 1) < 0.01) isSingleSwitch = true;
            if (cos > 0 && cos < 1) acuteAngleNum += 1;
            else if (cos < 0 && cos >= -1) obtuseAngleNum += 1;
        }
    }

    let switchType = "unknown";
    if (acuteAngleNum === 1 && obtuseAngleNum === 2) {
        switchType = isSingleSwitch ? "single" : "symmetrical";
    } else if (acuteAngleNum === 2) {
        switchType = "slip";
    }

    return switchType;
}

function buildSwitchCandidate(node) {
    if (!canAutoGenerateSwitchForNode(node)) return null;
    const branchVectorList = buildSwitchBranchVectorList(node);
    return {
        type: resolveSwitchType(branchVectorList),
        branchVectorList,
    };
}

function buildSwitch(node, candidate = buildSwitchCandidate(node), options = {}) {
    if (!candidate) return null;
    const id = String(options.id ?? "").trim() || nextId();
    const name = options.name == null ? id : String(options.name).trim();
    return {
        id,
        name: name || id,
        type: candidate.type,
        position: { x: node.x, y: node.y },
        bindingNodeID: node.id,
        branchVectorList: candidate.branchVectorList,
    };
}

function normalizeSwitchTypeValue(type) {
    return String(type ?? "").trim().toLowerCase();
}

function isSwitchBoundToNode(sw, node) {
    return getEquipmentBindingNodeId(sw) === String(node?.id ?? "");
}

function isSwitchBranchListMatchedWithNode(sw, node) {
    const expectedLineIds = getNodeAdjacentLineIds(node);
    const expectedLineIdSet = new Set(expectedLineIds);
    const branchVectorList = Array.isArray(sw?.branchVectorList) ? sw.branchVectorList : [];
    const actualLineIds = branchVectorList.map((vector) => String(vector?.lineID ?? "")).filter((lineID) => lineID !== "");
    const actualLineIdSet = new Set(actualLineIds);

    if (expectedLineIdSet.size !== expectedLineIds.length) return false;
    if (actualLineIdSet.size !== expectedLineIdSet.size) return false;
    if (actualLineIds.length !== expectedLineIds.length) return false;

    for (const lineID of expectedLineIdSet) {
        if (!actualLineIdSet.has(lineID)) return false;
    }

    return true;
}

function isSwitchMatchedWithNode(sw, node, candidate) {
    if (!candidate) return false;
    return isSwitchBoundToNode(sw, node) &&
        normalizeSwitchTypeValue(sw?.type) === normalizeSwitchTypeValue(candidate.type) &&
        isSwitchBranchListMatchedWithNode(sw, node);
}

function findMatchedSwitchForNode(node, candidate) {
    return switches.value.find((sw) => isSwitchMatchedWithNode(sw, node, candidate)) || null;
}

function trimSelectedSwitchesToExisting() {
    const switchIdSet = new Set(switches.value.map((sw) => sw.id));
    selectedSwitchIds.value = new Set([...selectedSwitchIds.value].filter((id) => switchIdSet.has(id)));
    clearLastSelectedEquipment((selection) => selection.kind === "switch" && !switchIdSet.has(selection.id));
}

function createSwitchPlanItem(node, candidate, existingSwitchesAtNode = []) {
    const preservedSwitch = existingSwitchesAtNode[0] || null;
    const previousLineIds = preservedSwitch
        ? (Array.isArray(preservedSwitch.branchVectorList) ? preservedSwitch.branchVectorList : [])
            .map((vector) => String(vector?.lineID ?? ""))
            .filter((lineID) => lineID !== "")
        : [];

    return {
        nodeId: String(node.id),
        nodeName: String(node.name || node.id || ""),
        switchId: String(preservedSwitch?.id || ""),
        switchName: String(preservedSwitch?.name || preservedSwitch?.id || ""),
        existingSwitchIds: existingSwitchesAtNode.map((sw) => String(sw.id || "")).filter((id) => id !== ""),
        previousLineIds,
        nextLineIds: getNodeAdjacentLineIds(node),
        candidate,
    };
}

function getAutoGenerateSwitchPlan() {
    const createItems = [];
    const reconstructItems = [];

    for (const node of nodes.value) {
        const candidate = buildSwitchCandidate(node);
        if (!candidate) continue;

        const existingSwitchesAtNode = switches.value.filter((sw) => isSwitchBoundToNode(sw, node));
        if (existingSwitchesAtNode.length === 0) {
            createItems.push(createSwitchPlanItem(node, candidate));
            continue;
        }

        const primarySwitch = existingSwitchesAtNode[0];
        if (!isSwitchBranchListMatchedWithNode(primarySwitch, node)) {
            reconstructItems.push(createSwitchPlanItem(node, candidate, existingSwitchesAtNode));
        }
    }

    return {
        createItems,
        reconstructItems,
        createCount: createItems.length,
        reconstructCount: reconstructItems.length,
        requiresConfirmation: reconstructItems.length > 0,
    };
}

function applyAutoGenerateSwitchPlan(plan) {
    const reconstructNodeIdSet = new Set((plan?.reconstructItems || []).map((item) => String(item.nodeId)));
    const nextSwitches = switches.value.filter((sw) => !reconstructNodeIdSet.has(getEquipmentBindingNodeId(sw)));

    for (const item of plan?.reconstructItems || []) {
        const node = getNodeById(item.nodeId);
        if (!node) continue;

        const candidate = buildSwitchCandidate(node);
        if (!candidate) continue;

        const rebuiltSwitch = buildSwitch(node, candidate, {
            id: item.switchId,
            name: item.switchName,
        });
        if (rebuiltSwitch) nextSwitches.push(rebuiltSwitch);
    }

    for (const item of plan?.createItems || []) {
        const node = getNodeById(item.nodeId);
        if (!node) continue;
        if (switches.value.some((sw) => isSwitchBoundToNode(sw, node))) continue;

        const candidate = buildSwitchCandidate(node);
        const createdSwitch = buildSwitch(node, candidate);
        if (createdSwitch) nextSwitches.push(createdSwitch);
    }

    switches.value = nextSwitches;
}

function generateSwitchAtNode(node) {
    const candidate = buildSwitchCandidate(node);
    if (!candidate) return "switchNeedsConnectedTracks";

    const matchedSwitch = findMatchedSwitchForNode(node, candidate);
    const existingSwitchesAtNode = switches.value.filter((sw) => isSwitchBoundToNode(sw, node));
    const preservedSwitch = existingSwitchesAtNode[0] || null;

    if (matchedSwitch && existingSwitchesAtNode.length === 1) return "switchAlreadyBound";

    executeMutation(() => {
        switches.value = switches.value.filter((sw) => !isSwitchBoundToNode(sw, node));
        switches.value.push(matchedSwitch || buildSwitch(node, candidate, {
            id: preservedSwitch?.id,
            name: preservedSwitch?.name,
        }));
        trimSelectedSwitchesToExisting();
    });
    emitSelectedEquipmentChange();
}

function autoGenerateSwitches(options = {}) {
    const plan = options.plan || getAutoGenerateSwitchPlan();
    if (plan.requiresConfirmation && options.confirmed !== true) {
        return plan;
    }
    if (plan.createCount === 0 && plan.reconstructCount === 0) {
        return plan;
    }

    executeMutation(() => {
        applyAutoGenerateSwitchPlan(plan);
        trimSelectedSwitchesToExisting();
    });
    emitSelectedEquipmentChange();
    return {
        ...plan,
        applied: true,
    };
}

function clampCos(value) {
    return Math.max(-1, Math.min(1, value));
}

function roundCurveNumber(value) {
    return Math.round(toFiniteNumber(value) * 1000) / 1000;
}

function getOutgoingLineVector(line, node) {
    if (node.id != null && String(line.fromNodeID ?? line.FromNodeID) === String(node.id)) {
        return {
            x: toFiniteNumber(line.x2) - toFiniteNumber(line.x1),
            y: toFiniteNumber(line.y2) - toFiniteNumber(line.y1),
        };
    }

    if (node.id != null && String(line.toNodeID ?? line.ToNodeID) === String(node.id)) {
        return {
            x: toFiniteNumber(line.x1) - toFiniteNumber(line.x2),
            y: toFiniteNumber(line.y1) - toFiniteNumber(line.y2),
        };
    }

    if (isSamePoint(node, { x: line.x1, y: line.y1 })) {
        return {
            x: toFiniteNumber(line.x2) - toFiniteNumber(line.x1),
            y: toFiniteNumber(line.y2) - toFiniteNumber(line.y1),
        };
    }

    if (isSamePoint(node, { x: line.x2, y: line.y2 })) {
        return {
            x: toFiniteNumber(line.x1) - toFiniteNumber(line.x2),
            y: toFiniteNumber(line.y1) - toFiniteNumber(line.y2),
        };
    }

    return null;
}

function buildCurveForCorner(node, line1, line2, radius = defaultCurveRadius, id = nextId(), existingCurve) {
    const incoming = getOutgoingLineVector(line1, node);
    const outgoing = getOutgoingLineVector(line2, node);
    if (!incoming || !outgoing) return null;

    // Fit a previously scaled corner in its circular coordinate system so that
    // editing a connected track preserves both ellipse axes and tangencies.
    const axes = existingCurve?.radiusY != null ? curveAxes(existingCurve, defaultCurveRadius) : null;
    const axisAngle = (axes?.angle ?? 0) * Math.PI / 180;
    const cosAxis = Math.cos(axisAngle), sinAxis = Math.sin(axisAngle);
    const aspect = axes ? axes.radiusY / axes.radiusX : 1;
    const toCircle = vec => axes ? {
        x: cosAxis * vec.x + sinAxis * vec.y,
        y: (-sinAxis * vec.x + cosAxis * vec.y) / aspect,
    } : vec;
    const vec1 = toCircle(incoming), vec2 = toCircle(outgoing);

    const len1 = Math.hypot(vec1.x, vec1.y);
    const len2 = Math.hypot(vec2.x, vec2.y);
    if (len1 <= 0 || len2 <= 0) return null;

    const unit1 = { x: vec1.x / len1, y: vec1.y / len1 };
    const unit2 = { x: vec2.x / len2, y: vec2.y / len2 };
    const cos = clampCos(unit1.x * unit2.x + unit1.y * unit2.y);
    const angle = Math.acos(cos);
    const angleDeg = angle * 180 / Math.PI;
    if (angleDeg <= curveCornerMinAngle || angleDeg >= curveCornerMaxAngle) return null;

    const halfAngleTan = Math.tan(angle / 2);
    if (!Number.isFinite(halfAngleTan) || halfAngleTan <= 0) return null;

    let fittedRadius = toFiniteNumber(radius) || defaultCurveRadius;
    if (fittedRadius <= 0) return null;

    let tangentDistance = fittedRadius / halfAngleTan;
    if (!Number.isFinite(tangentDistance) || tangentDistance <= 0) return null;

    const shortestLineLength = Math.min(len1, len2);
    if (tangentDistance > shortestLineLength) {
        fittedRadius = shortestLineLength * halfAngleTan * curveRadiusLineFitRatio;
        tangentDistance = fittedRadius / halfAngleTan;
        if (!Number.isFinite(fittedRadius) || fittedRadius <= 0 || !Number.isFinite(tangentDistance) || tangentDistance <= 0) {
            return null;
        }
    }
    if (tangentDistance > len1 || tangentDistance > len2) return null;

    const bisector = {
        x: unit1.x + unit2.x,
        y: unit1.y + unit2.y,
    };
    const bisectorLength = Math.hypot(bisector.x, bisector.y);
    if (bisectorLength <= 0) return null;

    const centerDistance = fittedRadius / Math.sin(angle / 2);
    const vertex = { x: toFiniteNumber(node.x), y: toFiniteNumber(node.y) };
    const fromCircle = (x, y) => ({
        x: vertex.x + (cosAxis * x - sinAxis * y * aspect),
        y: vertex.y + (sinAxis * x + cosAxis * y * aspect),
    });
    const start = fromCircle(unit1.x * tangentDistance, unit1.y * tangentDistance);
    const end = fromCircle(unit2.x * tangentDistance, unit2.y * tangentDistance);
    const center = fromCircle((bisector.x / bisectorLength) * centerDistance, (bisector.y / bisectorLength) * centerDistance);
    const startRadius = { x: start.x - center.x, y: start.y - center.y };
    const endRadius = { x: end.x - center.x, y: end.y - center.y };
    const sweepFlag = startRadius.x * endRadius.y - startRadius.y * endRadius.x >= 0 ? 1 : 0;

    return normalizeCurve({
        id,
        nodeID: node.id,
        tangentLinkID1: line1.id,
        tangentLinkID2: line2.id,
        radius: roundCurveNumber(fittedRadius),
        ...(axes && { radiusY: fittedRadius * aspect, axisRotation: axes.angle }),
        angle: roundCurveNumber(axes ? Math.acos(clampCos(
            (incoming.x * outgoing.x + incoming.y * outgoing.y) / (Math.hypot(incoming.x, incoming.y) * Math.hypot(outgoing.x, outgoing.y))
        )) * 180 / Math.PI : angleDeg),
        tangentDistance: roundCurveNumber(axes ? Math.hypot(start.x - vertex.x, start.y - vertex.y) : tangentDistance),
        start: {
            x: roundCurveNumber(start.x),
            y: roundCurveNumber(start.y),
        },
        end: {
            x: roundCurveNumber(end.x),
            y: roundCurveNumber(end.y),
        },
        center: {
            x: roundCurveNumber(center.x),
            y: roundCurveNumber(center.y),
        },
        largeArcFlag: 0,
        sweepFlag,
    });
}

function autoGenerateCurves() {
    executeMutation(() => {
        rebuildNodeAdjacentLineIds();

        const lineByID = new Map(tracks.value.map((line) => [line.id, line]));
        const generated = [];
        for (const node of nodes.value) {
            const adjacentLineIDList = Array.isArray(node.adjacentLineIDList)
                ? node.adjacentLineIDList
                : [];
            if (adjacentLineIDList.length !== 2) continue;

            const line1 = lineByID.get(adjacentLineIDList[0]);
            const line2 = lineByID.get(adjacentLineIDList[1]);
            if (!line1 || !line2) continue;

            const curve = buildCurveForCorner(node, line1, line2, defaultCurveRadius);
            if (curve) {
                generated.push(curve);
            }
        }

        curves.value = generated;
        selectedCurveIds.value = new Set();
    });

    return curves.value.length;
}

function startDrawingPlatform() {
    tempPlatformPosition.value = null;
}

function drawingPlatformMouseMove(x, y) {
    if (!tempPlatformPosition.value) return;
    tempPlatformPosition.value.endX = x;
    tempPlatformPosition.value.endY = y;
}

function drawingPlatformMouseDown(x, y) {
    if (!tempPlatformPosition.value) {
        tempPlatformPosition.value = { startX: x, startY: y, endX: x, endY: y };
        return;
    }

    executeMutation(() => {
        const id = nextId();
        const startX = tempPlatformPosition.value.startX;
        const endX = tempPlatformPosition.value.endX;
        const startY = tempPlatformPosition.value.startY;
        const endY = tempPlatformPosition.value.endY;

        platforms.value.push({
            id,
            name: id,
            x: Math.min(startX, endX),
            y: Math.min(startY, endY),
            width: Math.abs(endX - startX),
            height: Math.abs(endY - startY),
        });
    });

    tempPlatformPosition.value = null;
}

function drawingAnnotationMouseDown(x, y) {
    executeMutation(() => {
        const annotation = buildDefaultAnnotation(x, y);
        annotations.value.push(annotation);
        setSelectedAnnotationIds([...selectedAnnotationIds.value, annotation.id]);
    });
}

const tempPlatformView = computed(() => {
    if (!tempPlatformPosition.value) {
        return { x: 0, y: 0, width: 0, height: 0 };
    }
    const startX = tempPlatformPosition.value.startX;
    const endX = tempPlatformPosition.value.endX;
    const startY = tempPlatformPosition.value.startY;
    const endY = tempPlatformPosition.value.endY;
    return {
        x: Math.min(startX, endX),
        y: Math.min(startY, endY),
        width: Math.abs(endX - startX),
        height: Math.abs(endY - startY),
    };
});

function drawingCollections(source) {
    return Object.fromEntries(Object.entries(drawableLayers).map(([name, [items]]) => [name, source?.[name] ?? items.value]));
}

function visibleDrawingCenter() {
    const svg = svgRef.value;
    const box = svg?.getBoundingClientRect();
    if (!box) return null;
    let { left, right, top, bottom } = box;
    const viewport = findWheelZoomViewport();
    if (viewport) {
        const frame = viewport.getBoundingClientRect();
        const x = frame.left + viewport.clientLeft;
        const y = frame.top + viewport.clientTop;
        left = Math.max(left, x);
        right = Math.min(right, x + viewport.clientWidth);
        top = Math.max(top, y);
        bottom = Math.min(bottom, y + viewport.clientHeight);
    }
    if (!(right > left && bottom > top)) return null;
    return clientPointToDataPoint((left + right) / 2, (top + bottom) / 2);
}

function beginFineRotation() {
    if (!canFineRotate.value) return false;
    if (fineRotationActive.value) return true;
    const pivot = visibleDrawingCenter();
    if (!pivot || !Number.isFinite(pivot.x) || !Number.isFinite(pivot.y)) return false;
    cancelPaste();
    cancelFreeZoom();
    finishViewportPan(true);
    cancelSelectionBox();
    finishAnchorInteraction();
    finishNodeInteraction();
    finishAnnotationInteraction();
    pendingNodeCoordinateFocus = null;
    fineRotation.value = {
        pivot, degrees: 0, scaleX: 1, scaleY: 1,
        original: cloneState(), transform: captureLayoutRotation(drawingCollections(), pivot),
    };
    return true;
}

function previewFineRotation(degrees, scaleX = 1, scaleY = 1) {
    const session = fineRotation.value;
    if (!session || !Number.isFinite(degrees) || !Number.isFinite(scaleX) || scaleX <= 0 ||
        !Number.isFinite(scaleY) || scaleY <= 0) return;
    if (degrees === session.degrees && scaleX === session.scaleX && scaleY === session.scaleY) return;
    session.transform(degrees, scaleX, scaleY);
    session.degrees = degrees;
    session.scaleX = scaleX;
    session.scaleY = scaleY;
}

function hasFineAdjustment(session) {
    return session.degrees !== 0 || session.scaleX !== 1 || session.scaleY !== 1;
}

function cancelFineRotation() {
    const session = fineRotation.value;
    if (!session) return;
    if (hasFineAdjustment(session)) session.transform(0, 1, 1);
    fineRotation.value = null;
}

function commitFineRotation() {
    const session = fineRotation.value;
    if (!session) return;
    fineRotation.value = null;
    if (!hasFineAdjustment(session)) return;
    recordUndoState(session.original);
    ensureCanvasForAllElements();
    emitSelectedAnnotationChange();
    emitSelectedEquipmentChange();
}

function buildJsonData() {
    const metadata = { ...layoutMetadata.value, gridSettings: buildGridSettingsMetadata() };
    if (!preserveDocument.value || Object.hasOwn(layoutMetadata.value, "latestElementID") ||
        latestElementID.value !== importedLatestElementID.value) {
        metadata.latestElementID = latestElementID.value;
    }
    return JSON.stringify({
        ...layoutRootExtras.value,
        metadata,
        ...drawingCollections(fineRotation.value?.original),
        cells: importedCells.value,
    });
}

function copySelectedElements() {
    if (!canCopySelection.value) return null;
    const selection = {};
    for (const [name, [, selected]] of Object.entries(drawableLayers)) {
        selection[name] = selected.value;
    }
    return copyLayoutSelection(drawingCollections(fineRotation.value?.original), selection);
}

function cancelPaste() {
    pendingPaste.value = null;
    pastePointerVisible.value = false;
}

function canPlaceClipboard() {
    return !canvasReadonly.value && !props.routePickTarget && editModeCode.value === 0;
}

function beginPaste(payload) {
    if (!canPlaceClipboard() || !isLayoutClipboard(payload)) return false;
    cancelFineRotation();
    if (freeZoomActive.value) cancelFreeZoom();
    cancelSelectionBox();
    finishNodeInteraction();
    finishAnchorInteraction();
    finishAnnotationInteraction();
    clearHoveredElement();
    pendingNodeCoordinateFocus = null;
    pendingPaste.value = JSON.parse(JSON.stringify(payload));
    pastePointerVisible.value = svgRef.value?.matches?.(":hover") === true;
    svgRef.value?.focus?.({ preventScroll: true });
    return true;
}

function placeClipboardAtClick(event) {
    if (!pendingPaste.value || !canPlaceClipboard() || event.button !== 0) return;
    if (!updateCursorPosition(event.clientX, event.clientY)) return;
    const ids = createLayoutIdAllocator();
    const added = instantiateLayoutClipboard(pendingPaste.value, cursorParam.value, ids.allocate);
    cancelPaste();
    executeMutation(() => {
        clearAllSelectedElements({ notify: false });
        for (const [name, [items, selected]] of Object.entries(drawableLayers)) {
            if (!added[name].length) continue;
            items.value = items.value.concat(added[name]);
            selected.value = new Set(added[name].map(item => item.id));
        }
        latestElementID.value = ids.next;
    });
    emitSelectedAnnotationChange();
    emitSelectedEquipmentChange();
}

function appendOsmTracks(graph) {
    if (canvasReadonly.value || !Array.isArray(graph?.nodes) || !graph.nodes.length
        || !Array.isArray(graph.tracks) || !graph.tracks.length) return 0;

    let minX = Infinity;
    let minY = Infinity;
    for (const node of graph.nodes) {
        if (!Number.isFinite(node?.x) || !Number.isFinite(node?.y)) return 0;
        minX = Math.min(minX, node.x);
        minY = Math.min(minY, node.y);
    }

    const existing = buildCanvasContentRect(0, false);
    const empty = isCanvasContentRectEmpty(existing);
    const margin = 40;
    const left = empty ? margin : existing.maxX + margin;
    const top = empty ? margin : existing.minY;
    const ids = createLayoutIdAllocator();

    const newNodes = graph.nodes.map(point => ({
        id: ids.allocate(), x: left + (point.x - minX), y: top + (point.y - minY), adjacentLineIDList: [],
    }));
    if (newNodes.some(node => !Number.isFinite(node.x) || !Number.isFinite(node.y))) return 0;
    const newTracks = [];
    for (const edge of graph.tracks) {
        if (!Number.isInteger(edge?.from) || !Number.isInteger(edge?.to)) return 0;
        const from = newNodes[edge.from];
        const to = newNodes[edge.to];
        if (!from || !to || (from.x === to.x && from.y === to.y)) return 0;
        const id = ids.allocate();
        from.adjacentLineIDList.push(id);
        to.adjacentLineIDList.push(id);
        newTracks.push({
            id, name: String(edge.name ?? ""), x1: from.x, y1: from.y, x2: to.x, y2: to.y,
            fromNodeID: from.id, toNodeID: to.id,
        });
    }

    return executeMutation(() => {
        nodes.value = nodes.value.concat(newNodes);
        tracks.value = tracks.value.concat(newTracks);
        latestElementID.value = ids.next;
        return newTracks.length;
    });
}

function clearElements() {
    cancelFineRotation();
    cancelPaste();
    cancelInlineRename();
    bindingFailure.value = null;
    latestElementID.value = 0;
    layoutMetadata.value = {};
    layoutRootExtras.value = {};
    importedCells.value = [];
    preserveDocument.value = false;
    importedGridBaseline.value = null;
    importedLatestElementID.value = 0;
    tracks.value = [];
    curves.value = [];
    nodes.value = [];
    signals.value = [];
    insulationJoints.value = [];
    bufferStops.value = [];
    platforms.value = [];
    switches.value = [];
    annotations.value = [];
    clearSelectedLines();
    clearSelectedNodes();
    clearSelectedEquipment();
    resetGridOrigin();
    resetCanvasBounds();
}

function prepareLayoutDocument(jsonObj, options) {
    if (!jsonObj || typeof jsonObj !== "object" || Array.isArray(jsonObj)) {
        throw new TypeError("The station layout must be a JSON object.");
    }
    // Complete cloning, shape checks and conversion before touching current
    // state or history, including any nested data supplied by a host component.
    const document = JSON.parse(JSON.stringify(jsonObj));
    if (document.metadata != null && (typeof document.metadata !== "object" || Array.isArray(document.metadata))) {
        throw new TypeError("Layout metadata must be an object.");
    }
    for (const name of layoutCollectionNames) {
        if (document[name] == null && !options.preserveDocument) document[name] = [];
        if (document[name] === undefined) document[name] = [];
        if (!Array.isArray(document[name]) || document[name].some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
            throw new TypeError(`Layout ${name} must be an array of objects.`);
        }
    }
    const metadata = document.metadata || {};
    const rootExtras = Object.fromEntries(Object.entries(document).filter(([key]) => key !== "metadata" && !layoutCollectionNames.includes(key)));
    let nextElementID = options.preserveDocument ? (metadata.latestElementID ?? 0) : Number(metadata.latestElementID || 0);
    if (!options.preserveDocument) {
        const usedIds = new Set(layoutCollectionNames.flatMap((name) => document[name]).map((item) => String(item.id)));
        const withId = (item) => {
            if (item.id != null) return item;
            const allocated = allocateElementId(nextElementID, usedIds);
            nextElementID = allocated.next;
            return { ...item, id: allocated.id };
        };
        document.tracks = document.tracks.map((track) => ({ name: "", ...track }));
        document.curves = document.curves.map((curve) => normalizeCurve(withId(curve)));
        document.signals = document.signals.map(normalizeNamedBoundEquipment);
        document.insulationJoints = document.insulationJoints.map(normalizeBoundEquipment);
        document.bufferStops = document.bufferStops.map(normalizeBufferStop);
        document.platforms = document.platforms.map(normalizeNamedEquipment);
        document.switches = document.switches.map(normalizeNamedBoundEquipment);
        document.annotations = document.annotations.map((annotation) => normalizeAnnotation(withId(annotation)));
    }
    return { document, metadata, rootExtras, nextElementID };
}

function loadDataFromJson(jsonObj, options = {}) {
    // A saved editor snapshot already contains the normalized geometry, including manual topology.
    const prepared = prepareLayoutDocument(jsonObj, options.restoreSnapshot ? { ...options, preserveDocument: true } : options);
    const previousCanvasBounds = options.preserveViewport ? { ...canvasBounds.value } : null;
    executeMutation(() => {
        clearElements();
        layoutMetadata.value = prepared.metadata;
        layoutRootExtras.value = prepared.rootExtras;
        latestElementID.value = prepared.nextElementID;
        importedLatestElementID.value = prepared.nextElementID;
        preserveDocument.value = options.preserveDocument === true;
        tracks.value = prepared.document.tracks;
        curves.value = prepared.document.curves;
        nodes.value = prepared.document.nodes;
        signals.value = prepared.document.signals;
        insulationJoints.value = prepared.document.insulationJoints;
        bufferStops.value = prepared.document.bufferStops;
        platforms.value = prepared.document.platforms;
        switches.value = prepared.document.switches;
        annotations.value = prepared.document.annotations;
        importedCells.value = prepared.document.cells;
        if (preserveDocument.value) {
            const settings = prepared.metadata.gridSettings;
            grid.originX = toFiniteNumber(settings?.originX ?? settings?.OriginX);
            grid.originY = toFiniteNumber(settings?.originY ?? settings?.OriginY);
            importedGridBaseline.value = {
                showGrid: props.showGrid, spacing: props.gridSpacing,
                originX: grid.originX, originY: grid.originY,
            };
        } else if (!options.restoreSnapshot) {
            // Existing backend layouts retain topology repair and position sync.
            rebuildNodeAdjacentLineIds();
            syncBoundEquipmentToBindingNodes();
        }
        if (!preserveDocument.value && !applyGridSettingsMetadata(prepared.metadata.gridSettings)) {
            alignGridOriginToCurrentContent();
        }
        // Background refreshes retain the visible origin. Expand from these
        // bounds so only genuinely new extents need scroll compensation.
        if (previousCanvasBounds) canvasBounds.value = previousCanvasBounds;
        else resetCanvasBounds();
        ensureCanvasForAllElements();
    }, { allowReadonly: true });
    if (options.resetHistory === true) {
        finishedCmdList.value = [];
        revokedCmdList.value = [];
    }
    emitSelectedAnnotationChange();
}

function handleTrackGeometryMouseDown(event, kind, id) {
    stopMouseDownUnlessPlacingEquipment(event);
    if (editModeCode.value !== 0 || event.button !== 0) return;
    // macOS can dispatch contextmenu instead of click for a Ctrl+left press.
    selectElement(kind, id, event);
}

function stopMouseDownUnlessPlacingEquipment(event) {
    if (!isPlacingBoundEquipment.value) event.stopPropagation();
}

function shouldHandleElementMouseDown(event) {
    if (editModeCode.value !== 0) return false;
    event?.stopPropagation();
    return true;
}

function prepareNodeCoordinateFocus(event, nodeId) {
    pendingNodeCoordinateFocus = null;
    if (editModeCode.value !== 0 || freeZoomActive.value || props.routePickTarget
        || (event.button != null && event.button !== 0) || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const node = getNodeById(nodeId);
    if (!node) return;
    pendingNodeCoordinateFocus = {
        nodeId: String(node.id), clientX: event.clientX, clientY: event.clientY,
        actualCoordinates: props.actualCoordinatePreview,
    };
}

function handleNodeCoordinateClick(event, nodeId) {
    const pending = pendingNodeCoordinateFocus;
    pendingNodeCoordinateFocus = null;
    if (!pending || pending.nodeId !== String(nodeId) || !getNodeById(nodeId)
        || editModeCode.value !== 0 || freeZoomActive.value || props.routePickTarget
        || pending.actualCoordinates !== props.actualCoordinatePreview
        || (event.button != null && event.button !== 0) || event.ctrlKey || event.metaKey || event.shiftKey
        || event.detail > 1
        || Math.hypot(event.clientX - pending.clientX, event.clientY - pending.clientY) > selectionBoxDragThreshold) return;
    event.stopPropagation();
    emit("node-coordinate-focus", pending.nodeId);
}

function handleNodeClick(event, nodeId) {
    // Keep input focus until click so it cannot interrupt a drag.
    // Capture the mode before route picking emits and the parent clears its target.
    prepareNodeCoordinateFocus(event, nodeId);
    if (freeZoomActive.value || (event.button != null && event.button !== 0)) return;
    if (props.routePickTarget) {
        event.preventDefault();
        event.stopPropagation();
        emitRouteNodePick(nodeId);
        return;
    }

    if (isDrawingMode.value && drawingObject.value === "w") {
        event.preventDefault();
        event.stopPropagation();
        onMouseDown(event, getNodeById(nodeId));
        return;
    }

    if (!shouldHandleElementMouseDown(event)) return;
    event.preventDefault();
    cancelSelectionBox();
    if (beginSelectedNodeGroupMove(event, nodeId, "node", nodeId)) return;
    selectElement("node", nodeId, event);
    beginNodeMove(event, nodeId);
}

function emitRouteNodePick(nodeId) {
    const normalizedNodeId = String(nodeId ?? "").trim();
    if (!normalizedNodeId) return false;

    emit("route-node-pick", {
        target: props.routePickTarget,
        nodeId: normalizedNodeId,
    });
    return true;
}

function handleRouteEquipmentPick(event, equipment) {
    if (!props.routePickTarget) return false;

    const bindingNodeID = getEquipmentBindingNodeId(equipment);
    if (!bindingNodeID) return false;

    event.preventDefault();
    event.stopPropagation();
    return emitRouteNodePick(bindingNodeID);
}

function handleBoundEquipmentMouseDown(event, kind, equipment) {
    const nodeId = getEquipmentBindingNodeId(equipment);
    prepareNodeCoordinateFocus(event, nodeId);
    if (handleRouteEquipmentPick(event, equipment)) return;
    if (!shouldHandleElementMouseDown(event)) return;
    // Equipment is drawn above its node and can cover the node's entire hit area.
    if (beginSelectedNodeGroupMove(event, nodeId, kind, equipment.id)) return;
    selectElement(kind, equipment.id, event);
}

function handlePlatformClick(event, id) {
    if (handleRouteEquipmentPick(event, platforms.value.find((platform) => platform.id === id))) return;
    if (!shouldHandleElementMouseDown(event)) return;
    selectElement("platform", id, event);
}

function handleAnnotationClick(event, id) {
    if (!shouldHandleElementMouseDown(event)) return;
    selectElement("annotation", id, event);
}

function getAnnotationById(id) {
    return annotations.value.find((annotation) => annotation.id === id) || null;
}

function updateSelectedEquipment(kind, id, patch) {
    if (canvasReadonly.value) return false;

    const collection = getEquipmentCollection(kind);
    const target = collection.find((item) => item.id === id);
    if (!target) return false;

    executeMutation(() => {
        applyEquipmentPatch(kind, target, patch);
    });

    emitSelectedEquipmentChange();
    return true;
}

function updateSelectedEquipmentBatch(kind, ids, patch) {
    if (canvasReadonly.value) return false;

    const selectedIds = new Set((Array.isArray(ids) ? ids : []).map((id) => String(id ?? "")));
    if (selectedIds.size === 0) return false;

    const normalizedPatch = { ...patch };
    delete normalizedPatch.id;

    const collection = getEquipmentCollection(kind);
    const targets = collection.filter((item) => selectedIds.has(String(item.id)));
    if (targets.length === 0) return false;

    executeMutation(() => {
        for (const target of targets) {
            applyEquipmentPatch(kind, target, normalizedPatch, { allowIdUpdate: false });
        }
    });

    emitSelectedEquipmentChange();
    return true;
}

function applyEquipmentPatch(kind, target, patch, options = {}) {
    const allowIdUpdate = !["signal", "switch", "insulationJoint", "bufferStop"].includes(kind)
        && options.allowIdUpdate !== false;
    const previousId = target.id;
    const previousLinkState = kind === "link"
        ? {
            fromNodeID: target.fromNodeID,
            toNodeID: target.toNodeID,
            x1: target.x1,
            y1: target.y1,
            x2: target.x2,
            y2: target.y2,
        }
        : null;
    const normalizedPatch = { ...patch };
    if (!allowIdUpdate) {
        delete normalizedPatch.id;
    }
    if (normalizedPatch.position) {
        target.position = {
            ...(target.position || {}),
            ...normalizedPatch.position,
        };
        normalizedPatch.position = target.position;
    }
    Object.assign(target, normalizedPatch);

    if (kind === "signal" || kind === "switch" || kind === "platform") {
        Object.assign(target, normalizeNamedEquipment(target));
    }
    if (kind === "bufferStop") {
        Object.assign(target, normalizeBufferStop(target));
    }
    if (["signal", "insulationJoint", "bufferStop", "switch"].includes(kind)) {
        setEquipmentBindingNodeId(target, getEquipmentBindingNodeId(target));
        const bindingNode = syncEquipmentPositionToBindingNode(target);
        if (kind === "switch" && bindingNode) {
            target.branchVectorList = buildSwitchBranchVectorList(bindingNode);
        }
    }

    if (allowIdUpdate && kind === "link" && normalizedPatch.id != null && normalizedPatch.id !== previousId) {
        updateLinkReferences(previousId, normalizedPatch.id);
        replaceSelectedEquipmentId(kind, previousId, normalizedPatch.id);
    } else if (allowIdUpdate && normalizedPatch.id != null && normalizedPatch.id !== previousId) {
        replaceSelectedEquipmentId(kind, previousId, normalizedPatch.id);
    }

    if (kind === "link" && previousLinkState) {
        syncLineEndpointMoveEffects(target, previousLinkState);
    }
}

function hasOwnProperty(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
}

function updateLinkReferences(previousId, nextId) {
    for (const node of nodes.value) {
        if (!Array.isArray(node.adjacentLineIDList)) continue;
        node.adjacentLineIDList = node.adjacentLineIDList.map((lineID) => lineID === previousId ? nextId : lineID);
    }

    for (const sw of switches.value) {
        for (const vector of sw.branchVectorList || []) {
            if (vector.lineID === previousId) {
                vector.lineID = nextId;
            }
        }
    }

    for (const curve of curves.value) {
        if (curve.tangentLinkID1 === previousId) {
            curve.tangentLinkID1 = nextId;
        }
        if (curve.tangentLinkID2 === previousId) {
            curve.tangentLinkID2 = nextId;
        }
    }
}

function hasCoordinateChanged(values, key, previousValue) {
    if (!hasOwnProperty(values, key)) return false;
    return Math.abs(toFiniteNumber(values[key]) - toFiniteNumber(previousValue)) > 0.000001;
}

function updateLinesForNode(node, changedLineIds) {
    const nodeId = String(node.id);
    for (const line of tracks.value) {
        if (String(line.fromNodeID ?? "") === nodeId && (line.x1 !== node.x || line.y1 !== node.y)) {
            line.x1 = node.x;
            line.y1 = node.y;
            changedLineIds?.add(line.id);
        }
        if (String(line.toNodeID ?? "") === nodeId && (line.x2 !== node.x || line.y2 !== node.y)) {
            line.x2 = node.x;
            line.y2 = node.y;
            changedLineIds?.add(line.id);
        }
    }
}

function syncBoundEquipmentForNode(node) {
    const isBoundToNode = (equipment) => getEquipmentBindingNodeId(equipment) === String(node.id);
    const moveEquipmentToNode = (equipment) => {
        setEquipmentBindingNodeId(equipment, node.id);
        equipment.position = {
            ...(equipment.position || {}),
            x: toFiniteNumber(node.x),
            y: toFiniteNumber(node.y),
        };
    };

    for (const signal of signals.value) {
        if (isBoundToNode(signal)) moveEquipmentToNode(signal);
    }
    for (const insulationJoint of insulationJoints.value) {
        if (isBoundToNode(insulationJoint)) moveEquipmentToNode(insulationJoint);
    }
    for (const bufferStop of bufferStops.value) {
        if (isBoundToNode(bufferStop)) moveEquipmentToNode(bufferStop);
    }
    for (const sw of switches.value) {
        if (!isBoundToNode(sw)) continue;
        moveEquipmentToNode(sw);
        sw.branchVectorList = buildSwitchBranchVectorList(node);
    }
}

function getEquipmentPositionForBindingCorrection(equipment) {
    if (!equipment?.position) return null;
    const x = Number(equipment.position.x);
    const y = Number(equipment.position.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
}

function getBindingCorrectionEquipmentCollection(kind) {
    if (kind === "signal") return signals.value;
    if (kind === "insulationJoint") return insulationJoints.value;
    if (kind === "bufferStop") return bufferStops.value;
    if (kind === "switch") return switches.value;
    return [];
}

function getBindingCorrectionKindLabel(kind) {
    if (kind === "signal") return t('stationLayout.draw.signal');
    if (kind === "insulationJoint") return t('stationLayout.draw.insulation');
    if (kind === "bufferStop") return t('stationLayout.draw.buffer');
    if (kind === "switch") return t('stationLayout.draw.switch');
    return t('stationLayout.equipment.generic');
}

function getEquipmentBindingNodeCorrectionPlan() {
    if (canvasReadonly.value) {
        return { totalCount: 0, items: [], alreadyCorrectCount: 0, unmatchedCount: 0 };
    }

    const items = [];
    let totalCount = 0;
    let alreadyCorrectCount = 0;
    let unmatchedCount = 0;

    const collectItem = (kind, equipment) => {
        totalCount += 1;
        const position = getEquipmentPositionForBindingCorrection(equipment);
        if (!position) {
            unmatchedCount += 1;
            return;
        }

        const node = findNodeAtPosition(position.x, position.y);
        if (!node) {
            unmatchedCount += 1;
            return;
        }

        const previousBindingNodeID = getEquipmentBindingNodeId(equipment);
        const nextBindingNodeID = String(node.id ?? "").trim();
        if (previousBindingNodeID === nextBindingNodeID) {
            alreadyCorrectCount += 1;
            return;
        }

        const kindLabel = getBindingCorrectionKindLabel(kind);
        const equipmentId = String(equipment?.id ?? "");
        const equipmentName = getEquipmentDisplayName(equipment, kindLabel);
        items.push({
            key: `${kind}:${equipmentId}:${previousBindingNodeID}:${nextBindingNodeID}`,
            kind,
            kindLabel,
            equipmentId,
            equipmentName,
            previousBindingNodeID,
            nextBindingNodeID,
            nodeName: String(node.name || node.id || ""),
            position: {
                x: roundLayoutNumber(position.x),
                y: roundLayoutNumber(position.y),
            },
        });
    };

    signals.value.forEach((signal) => collectItem("signal", signal));
    insulationJoints.value.forEach((insulationJoint) => collectItem("insulationJoint", insulationJoint));
    bufferStops.value.forEach((bufferStop) => collectItem("bufferStop", bufferStop));
    switches.value.forEach((sw) => collectItem("switch", sw));

    return {
        totalCount,
        items,
        alreadyCorrectCount,
        unmatchedCount,
    };
}

function applyEquipmentBindingNodeCorrections(items = []) {
    if (canvasReadonly.value) {
        return { requestedCount: 0, fixedCount: 0, alreadyCorrectCount: 0, unmatchedCount: 0 };
    }

    const selectedItems = Array.isArray(items) ? items : [];
    const updates = [];
    let alreadyCorrectCount = 0;
    let unmatchedCount = 0;

    for (const item of selectedItems) {
        const kind = String(item?.kind || "");
        const equipmentId = String(item?.equipmentId ?? "");
        const equipment = getBindingCorrectionEquipmentCollection(kind)
            .find((candidate) => String(candidate?.id ?? "") === equipmentId);
        if (!equipment) {
            unmatchedCount += 1;
            continue;
        }

        const position = getEquipmentPositionForBindingCorrection(equipment);
        if (!position) {
            unmatchedCount += 1;
            continue;
        }

        const node = findNodeAtPosition(position.x, position.y);
        if (!node) {
            unmatchedCount += 1;
            continue;
        }

        const previousBindingNodeID = getEquipmentBindingNodeId(equipment);
        const plannedBindingNodeID = String(item?.nextBindingNodeID ?? "").trim();
        const nextBindingNodeID = String(node.id ?? "").trim();
        if (plannedBindingNodeID && plannedBindingNodeID !== nextBindingNodeID) {
            unmatchedCount += 1;
            continue;
        }
        if (previousBindingNodeID === nextBindingNodeID) {
            alreadyCorrectCount += 1;
            continue;
        }

        updates.push({
            kind,
            equipment,
            node,
            previousBindingNodeID,
            nextBindingNodeID,
        });
    }

    if (updates.length > 0) {
        executeMutation(() => {
            for (const update of updates) {
                setEquipmentBindingNodeId(update.equipment, update.nextBindingNodeID);
                if (update.kind === "switch") {
                    update.equipment.branchVectorList = buildSwitchBranchVectorList(update.node);
                }
            }
        });
        emitSelectedEquipmentChange();
    }

    return {
        requestedCount: selectedItems.length,
        fixedCount: updates.length,
        alreadyCorrectCount,
        unmatchedCount,
        fixedEquipment: updates.map((update) => ({
            kind: update.kind,
            id: update.equipment.id,
            previousBindingNodeID: update.previousBindingNodeID,
            nextBindingNodeID: update.nextBindingNodeID,
        })),
    };
}

function correctEquipmentBindingNodesByPosition() {
    const plan = getEquipmentBindingNodeCorrectionPlan();
    return {
        ...plan,
        ...applyEquipmentBindingNodeCorrections(plan.items),
    };
}

function refreshCurvesForChangedGeometry({ lineIds = new Set(), nodeIds = new Set() } = {}) {
    if (curves.value.length === 0) return;
    if (lineIds.size === 0 && nodeIds.size === 0) return;

    const changedNodes = new Set([...nodeIds].map(String));
    const changedLines = new Set([...lineIds].map(String));
    const nodeByID = new Map(nodes.value.map((item) => [String(item.id), item]));
    const lineByID = new Map(tracks.value.map((line) => [String(line.id), line]));
    curves.value = curves.value.map((curve) => {
        const nodeId = String(curve.nodeID ?? "");
        const tangent1 = String(curve.tangentLinkID1 ?? "");
        const tangent2 = String(curve.tangentLinkID2 ?? "");
        if (!changedNodes.has(nodeId) && !changedLines.has(tangent1) && !changedLines.has(tangent2)) return curve;

        const curveNode = nodeByID.get(nodeId);
        const line1 = lineByID.get(tangent1);
        const line2 = lineByID.get(tangent2);
        if (!curveNode || !line1 || !line2) return curve;

        const rebuilt = buildCurveForCorner(
            curveNode,
            line1,
            line2,
            toFiniteNumber(curve.radius) || defaultCurveRadius,
            curve.id, curve
        );
        return rebuilt ? mergeCurveGeometry(curve, rebuilt) : curve;
    });
}

function mergeCurveGeometry(curve, rebuilt) {
    return { ...curve, ...rebuilt,
        start: { ...curve.start, ...rebuilt.start }, end: { ...curve.end, ...rebuilt.end },
        center: { ...curve.center, ...rebuilt.center } };
}

function translateStoredCurve(curve, dx, dy) {
    const translated = { ...curve };
    for (const key of ["start", "end", "center"]) {
        const point = curve[key];
        if (point) translated[key] = { ...point, x: toFiniteNumber(point.x) + dx, y: toFiniteNumber(point.y) + dy };
        // Older documents also store these points as flat coordinates.
        if (hasOwnProperty(curve, key + "X")) translated[key + "X"] = toFiniteNumber(curve[key + "X"]) + dx;
        if (hasOwnProperty(curve, key + "Y")) translated[key + "Y"] = toFiniteNumber(curve[key + "Y"]) + dy;
    }
    return translated;
}

function captureNodeMoveCurves(nodeStarts, movedLineIds, stretchedLines) {
    if (!curves.value.length) return [];
    const linesById = new Map(tracks.value.map(line => [String(line.id), line]));
    const affected = [];
    curves.value.forEach((original, index) => {
        const nodeId = String(original.nodeID ?? original.vertexNodeID ?? "");
        const firstId = String(original.tangentLinkID1 ?? original.linkID1 ?? "");
        const secondId = String(original.tangentLinkID2 ?? original.linkID2 ?? "");
        const vertexMoves = nodeStarts.has(nodeId);
        if (!vertexMoves && !movedLineIds.has(firstId) && !movedLineIds.has(secondId)) return;
        const node = displayNodeById.value.get(nodeId);
        const first = linesById.get(firstId);
        const second = linesById.get(secondId);
        const rigid = vertexMoves && [firstId, secondId].every(id => movedLineIds.has(id) && !stretchedLines.has(id));
        affected.push((dx, dy) => {
            let curve = original;
            if (dx !== 0 || dy !== 0) {
                const rebuilt = !rigid && node && first && second
                    && buildCurveForCorner(node, first, second, original.radius, original.id, original);
                if (rebuilt) curve = mergeCurveGeometry(original, rebuilt);
                else if (vertexMoves) curve = translateStoredCurve(original, dx, dy);
            }
            curves.value[index] = curve;
        });
    });
    return affected;
}

function captureNodeMoveGeometry(nodeStarts) {
    const endpoints = [];
    const movedLineIds = new Set();
    const stretchedLines = new Map();
    for (const line of tracks.value) {
        const start = nodeStarts.get(String(line.fromNodeID ?? line.FromNodeID ?? ""));
        const end = nodeStarts.get(String(line.toNodeID ?? line.ToNodeID ?? ""));
        if (!start && !end) continue;
        const lineId = String(line.id);
        movedLineIds.add(lineId);
        if (!start || !end) stretchedLines.set(lineId, line);
        if (start) endpoints.push({ line, xKey: "x1", yKey: "y1",
            x: toFiniteNumber(line.x1 ?? start.x), y: toFiniteNumber(line.y1 ?? start.y) });
        if (end) endpoints.push({ line, xKey: "x2", yKey: "y2",
            x: toFiniteNumber(line.x2 ?? end.x), y: toFiniteNumber(line.y2 ?? end.y) });
    }

    const boundEquipment = [];
    for (const items of [signals.value, insulationJoints.value, bufferStops.value, switches.value]) {
        for (const item of items) {
            const start = nodeStarts.get(getEquipmentBindingNodeId(item));
            if (!start) continue;
            const position = item.position;
            boundEquipment.push({ item, position,
                x: toFiniteNumber(position?.x ?? start.x), y: toFiniteNumber(position?.y ?? start.y) });
        }
    }

    // A change in track direction affects the switch at either end, even when
    // its own node stayed in place. A rigidly translated track keeps its vector.
    const branches = [];
    for (const sw of switches.value) {
        const nodeId = getEquipmentBindingNodeId(sw);
        if (!nodeId) continue;
        for (const branch of sw.branchVectorList || []) {
            const line = stretchedLines.get(String(branch.lineID ?? branch.linkID ?? branch.bindingLinkID));
            if (!line) continue;
            const from = String(line.fromNodeID ?? line.FromNodeID ?? "") === nodeId;
            if (from || String(line.toNodeID ?? line.ToNodeID ?? "") === nodeId) {
                branches.push({ branch, line, direction: from ? 1 : -1, x: branch.x, y: branch.y });
            }
        }
    }
    const updateCurves = captureNodeMoveCurves(nodeStarts, movedLineIds, stretchedLines);

    return (dx, dy) => {
        const atOrigin = dx === 0 && dy === 0;
        for (const { line, xKey, yKey, x, y } of endpoints) {
            line[xKey] = x + dx;
            line[yKey] = y + dy;
        }
        for (const { item, position, x, y } of boundEquipment) {
            if (!atOrigin) item.position = { ...position, x: x + dx, y: y + dy };
            else if (position !== undefined) item.position = position;
            else delete item.position;
        }
        for (const { branch, line, direction, x, y } of branches) {
            branch.x = atOrigin ? x : direction * (toFiniteNumber(line.x2) - toFiniteNumber(line.x1));
            branch.y = atOrigin ? y : direction * (toFiniteNumber(line.y2) - toFiniteNumber(line.y1));
        }
        for (const update of updateCurves) update(dx, dy);
    };
}

function getNodeById(nodeId) {
    const id = String(nodeId ?? "");
    return nodes.value.find((node) => String(node.id ?? "") === id) || null;
}

function pushNodeInteractionUndoSnapshot() {
    const interaction = nodeInteraction.value;
    if (!interaction || interaction.undoCaptured) return;
    finishedCmdList.value.push(cloneState());
    if (finishedCmdList.value.length > 30) {
        finishedCmdList.value.shift();
    }
    revokedCmdList.value = [];
    interaction.undoCaptured = true;
}

function addNodeInteractionWindowListeners() {
    window.addEventListener("mousemove", onNodeInteractionWindowMouseMove);
    window.addEventListener("mouseup", onNodeInteractionWindowMouseUp);
    window.addEventListener("blur", finishNodeInteraction);
}

function removeNodeInteractionWindowListeners() {
    window.removeEventListener("mousemove", onNodeInteractionWindowMouseMove);
    window.removeEventListener("mouseup", onNodeInteractionWindowMouseUp);
    window.removeEventListener("blur", finishNodeInteraction);
}

function beginSelectedNodeGroupMove(event, nodeId, kind, id) {
    if (isAdditiveSelection(event) || selectedNodeIds.value.size < 2) return false;
    const node = getNodeById(nodeId);
    if (!node || !selectedNodeIds.value.has(node.id)) return false;
    return beginNodeMove(event, node.id, { kind, id });
}

function beginNodeMove(event, nodeId, clickSelection = null) {
    if (props.readonly || freeZoomActive.value || props.routePickTarget || editModeCode.value !== 0
        || (event.button != null && event.button !== 0)) return false;

    finishNodeInteraction();

    const node = getNodeById(nodeId);
    const startPointer = clientPointToDataPoint(event.clientX, event.clientY);
    if (!node || !startPointer) return false;

    const actualCoordinates = props.actualCoordinatePreview;
    const nodeStarts = new Map();
    const group = selectedNodeIds.value.size > 1 && selectedNodeIds.value.has(node.id)
        ? nodes.value.filter(item => selectedNodeIds.value.has(item.id)) : [node];
    const bounds = createEmptyCanvasContentRect();
    for (const item of group) {
        const x = toFiniteNumber(actualCoordinates ? actualNodeX(item) : item.x);
        const y = toFiniteNumber(item.y);
        nodeStarts.set(String(item.id), { node: item, x, y, actualX: item.actualX });
        includeDataRectInCanvasContentRect(bounds, x, y, x, y);
    }
    nodeInteraction.value = {
        actualCoordinates,
        nodeStarts,
        bounds,
        anchor: nodeStarts.get(String(node.id)),
        startPointer,
        clientX: event.clientX, clientY: event.clientY,
        clickSelection,
        dx: 0, dy: 0,
        undoCaptured: false,
    };
    addNodeInteractionWindowListeners();
    return true;
}

function updateNodeInteraction(event) {
    const interaction = nodeInteraction.value;
    if (!interaction) return;
    // Never let an in-flight drag cross into a different coordinate system,
    // including events delivered before Vue's watchers have run.
    if (props.readonly || freeZoomActive.value || props.routePickTarget || editModeCode.value !== 0
        || interaction.actualCoordinates !== props.actualCoordinatePreview) {
        finishNodeInteraction();
        return;
    }

    // A click on a selected node (or overlying device) still selects just that item.
    if (interaction.nodeStarts.size > 1 && !interaction.dragStarted) {
        if (Math.hypot(event.clientX - interaction.clientX, event.clientY - interaction.clientY) <= selectionBoxDragThreshold) return;
        interaction.dragStarted = true;
        interaction.clickSelection = null;
        pendingNodeCoordinateFocus = null;
    }

    const currentPointer = clientPointToDataPoint(event.clientX, event.clientY);
    if (!currentPointer) return;

    const { anchor, actualCoordinates, nodeStarts } = interaction;
    const pointerDx = currentPointer.x - interaction.startPointer.x;
    const pointerDy = actualCoordinates ? 0 : currentPointer.y - interaction.startPointer.y;
    let dx = roundLayoutNumber(pointerDx);
    let dy = roundLayoutNumber(pointerDy);
    if (mouseGridSnapModeCode.value === 1 && (pointerDx !== 0 || pointerDy !== 0)) {
        const snapped = snapPointToGrid({ x: anchor.x + pointerDx, y: anchor.y + pointerDy });
        dx = roundLayoutNumber(snapped.x) - anchor.x;
        dy = actualCoordinates ? 0 : roundLayoutNumber(snapped.y) - anchor.y;
    }
    if (dx === interaction.dx && dy === interaction.dy) return;

    if (!interaction.undoCaptured) {
        pushNodeInteractionUndoSnapshot();
        if (!actualCoordinates) interaction.moveGeometry = captureNodeMoveGeometry(nodeStarts);
    }
    pendingNodeCoordinateFocus = null;
    interaction.dx = dx;
    interaction.dy = dy;
    for (const { node, x, y, actualX } of nodeStarts.values()) {
        if (actualCoordinates) {
            if (dx !== 0) node.actualX = x + dx;
            else if (actualX === undefined) delete node.actualX;
            else node.actualX = actualX;
        } else {
            node.x = x + dx;
            node.y = y + dy;
        }
    }
    interaction.moveGeometry?.(dx, dy);
    const bounds = interaction.bounds;
    expandCanvasToIncludeRect({
        minX: bounds.minX + dx, maxX: bounds.maxX + dx,
        minY: bounds.minY + dy, maxY: bounds.maxY + dy,
    }, { triggerMargin: canvasEdgeTriggerMargin });
}

function finishNodeInteraction() {
    nodeInteraction.value = null;
    removeNodeInteractionWindowListeners();
}

function onNodeInteractionWindowMouseMove(event) {
    event.preventDefault();
    if (pendingNodeCoordinateFocus && Math.hypot(
        event.clientX - pendingNodeCoordinateFocus.clientX,
        event.clientY - pendingNodeCoordinateFocus.clientY,
    ) > selectionBoxDragThreshold) pendingNodeCoordinateFocus = null;
    updateNodeInteraction(event);
}

function onNodeInteractionWindowMouseUp(event) {
    event.preventDefault();
    updateNodeInteraction(event);
    const interaction = nodeInteraction.value;
    finishNodeInteraction();
    if (interaction?.clickSelection) {
        const { kind, id } = interaction.clickSelection;
        selectElement(kind, id);
    } else if (interaction?.undoCaptured) {
        emitSelectedEquipmentChange();
    }
}

function rebuildNodeAdjacentLineIds() {
    const adjacentLineIDSetByNodeID = new Map(nodes.value.map((node) => [String(node.id), new Set()]));
    for (const line of tracks.value) {
        const fromLineIDSet = adjacentLineIDSetByNodeID.get(String(line.fromNodeID ?? ""));
        const toLineIDSet = adjacentLineIDSetByNodeID.get(String(line.toNodeID ?? ""));
        if (fromLineIDSet) fromLineIDSet.add(line.id);
        if (toLineIDSet) toLineIDSet.add(line.id);
    }

    for (const node of nodes.value) {
        node.adjacentLineIDList = [...(adjacentLineIDSetByNodeID.get(String(node.id)) || [])];
    }
}

function syncLinkEndpointNode(line, previousState, endpointConfig) {
    const { nodeIDKey, xKey, yKey } = endpointConfig;
    const node = getNodeById(line[nodeIDKey]);
    if (!node) return;

    const nodeChanged = line[nodeIDKey] !== previousState[nodeIDKey];
    const coordinateChanged =
        hasCoordinateChanged(line, xKey, previousState[xKey]) ||
        hasCoordinateChanged(line, yKey, previousState[yKey]);

    if (coordinateChanged) {
        node.x = toFiniteNumber(line[xKey]);
        node.y = toFiniteNumber(line[yKey]);
        updateLinesForNode(node);
        return;
    }

    if (nodeChanged) {
        line[xKey] = toFiniteNumber(node.x);
        line[yKey] = toFiniteNumber(node.y);
    }
}

function syncLinkEndpointNodes(line, previousState) {
    const fromNodeChanged = line.fromNodeID !== previousState.fromNodeID;
    const toNodeChanged = line.toNodeID !== previousState.toNodeID;

    syncLinkEndpointNode(line, previousState, {
        nodeIDKey: "fromNodeID",
        xKey: "x1",
        yKey: "y1",
    });
    syncLinkEndpointNode(line, previousState, {
        nodeIDKey: "toNodeID",
        xKey: "x2",
        yKey: "y2",
    });

    if (fromNodeChanged || toNodeChanged) {
        rebuildNodeAdjacentLineIds();
    }
}

function getAnnotationInteractionStartState(annotation) {
    return {
        position: {
            x: toFiniteNumber(annotation.position?.x),
            y: toFiniteNumber(annotation.position?.y),
        },
    };
}

function pushAnnotationInteractionUndoSnapshot() {
    const interaction = annotationInteraction.value;
    if (!interaction || interaction.undoCaptured) return;
    finishedCmdList.value.push(cloneState());
    if (finishedCmdList.value.length > 30) {
        finishedCmdList.value.shift();
    }
    revokedCmdList.value = [];
    interaction.undoCaptured = true;
}

function addAnnotationInteractionWindowListeners() {
    window.addEventListener("mousemove", onAnnotationInteractionWindowMouseMove);
    window.addEventListener("mouseup", onAnnotationInteractionWindowMouseUp);
}

function removeAnnotationInteractionWindowListeners() {
    window.removeEventListener("mousemove", onAnnotationInteractionWindowMouseMove);
    window.removeEventListener("mouseup", onAnnotationInteractionWindowMouseUp);
}

function beginAnnotationTextMove(event, annotationId) {
    if (canvasReadonly.value) return;

    if (!shouldHandleElementMouseDown(event)) return;
    event.preventDefault();
    cancelSelectionBox();

    const annotation = getAnnotationById(annotationId);
    if (!annotation) return;
    if (!isAnnotationSelected(annotationId)) {
        setSelectedAnnotationIds([...selectedAnnotationIds.value, annotationId]);
    }

    const startState = getAnnotationInteractionStartState(annotation);
    const startPointer = clientPointToDataPoint(event.clientX, event.clientY);
    if (!startPointer) return;

    annotationInteraction.value = {
        annotationId,
        startState,
        startPointer,
        undoCaptured: false,
    };
    addAnnotationInteractionWindowListeners();
}

function updateAnnotationTextInteraction(annotation, interaction, currentPointer) {
    const dx = currentPointer.x - interaction.startPointer.x;
    const dy = currentPointer.y - interaction.startPointer.y;
    pushAnnotationInteractionUndoSnapshot();
    annotation.position = {
        x: roundLayoutNumber(interaction.startState.position.x + dx),
        y: roundLayoutNumber(interaction.startState.position.y + dy),
    };
    expandCanvasToIncludePoint(annotation.position, { triggerMargin: canvasEdgeTriggerMargin });
    emitSelectedAnnotationChange();
}

function updateAnnotationInteraction(event) {
    const interaction = annotationInteraction.value;
    if (!interaction) return;
    const annotation = getAnnotationById(interaction.annotationId);
    if (!annotation) {
        finishAnnotationInteraction();
        return;
    }

    const currentPointer = clientPointToDataPoint(event.clientX, event.clientY);
    if (!currentPointer) return;
    updateAnnotationTextInteraction(annotation, interaction, currentPointer);
}

function finishAnnotationInteraction() {
    annotationInteraction.value = null;
    removeAnnotationInteractionWindowListeners();
}

function onAnnotationInteractionWindowMouseMove(event) {
    event.preventDefault();
    updateAnnotationInteraction(event);
}

function onAnnotationInteractionWindowMouseUp(event) {
    event.preventDefault();
    updateAnnotationInteraction(event);
    finishAnnotationInteraction();
}

function getLinkEndpointState(line) {
    return {
        fromNodeID: line.fromNodeID,
        toNodeID: line.toNodeID,
        x1: line.x1,
        y1: line.y1,
        x2: line.x2,
        y2: line.y2,
    };
}

function getLineById(lineId) {
    return tracks.value.find((line) => line.id === lineId) || null;
}

function pushAnchorInteractionUndoSnapshot() {
    const interaction = movingAnchor.value;
    if (!interaction || interaction.undoCaptured) return;
    finishedCmdList.value.push(cloneState());
    if (finishedCmdList.value.length > 30) {
        finishedCmdList.value.shift();
    }
    revokedCmdList.value = [];
    interaction.undoCaptured = true;
}

function addAnchorInteractionWindowListeners() {
    window.addEventListener("mousemove", onAnchorInteractionWindowMouseMove);
    window.addEventListener("mouseup", onAnchorInteractionWindowMouseUp);
}

function removeAnchorInteractionWindowListeners() {
    window.removeEventListener("mousemove", onAnchorInteractionWindowMouseMove);
    window.removeEventListener("mouseup", onAnchorInteractionWindowMouseUp);
}

function handleAnchorDown(event, anchor) {
    if (canvasReadonly.value) return;

    if (!shouldHandleElementMouseDown(event)) return;
    event.preventDefault();
    finishAnchorInteraction();
    cancelSelectionBox();
    finishAnnotationInteraction();

    const line = getLineById(anchor.lineId);
    const startPointer = clientPointToDataPoint(event.clientX, event.clientY);
    if (!line || !startPointer) return;

    movingAnchor.value = {
        lineId: anchor.lineId,
        type: anchor.type,
        startPointer,
        startLine: getLinkEndpointState(line),
        undoCaptured: false,
    };
    addAnchorInteractionWindowListeners();
}

function getAnchorInteractionTargetPosition(interaction, currentPointer) {
    const dx = currentPointer.x - interaction.startPointer.x;
    const dy = currentPointer.y - interaction.startPointer.y;
    const startX = interaction.type === "sp"
        ? interaction.startLine.x1
        : interaction.startLine.x2;
    const startY = interaction.type === "sp"
        ? interaction.startLine.y1
        : interaction.startLine.y2;
    const nextPosition = applyGridSnapWhenEnabled({
        x: toFiniteNumber(startX) + dx,
        y: toFiniteNumber(startY) + dy,
    });
    return {
        x: roundLayoutNumber(nextPosition.x),
        y: roundLayoutNumber(nextPosition.y),
    };
}

function syncLineEndpointMoveEffects(line, previousState) {
    syncLinkEndpointNodes(line, previousState);

    const affectedNodeIds = new Set([
        previousState.fromNodeID,
        previousState.toNodeID,
        line.fromNodeID,
        line.toNodeID,
    ].filter((nodeId) => nodeId != null && nodeId !== ""));

    for (const nodeId of affectedNodeIds) {
        const node = getNodeById(nodeId);
        if (!node) continue;
        syncBoundEquipmentForNode(node);
    }

    refreshCurvesForChangedGeometry({
        lineIds: new Set([line.id]),
        nodeIds: affectedNodeIds,
    });
}

function updateAnchorInteraction(event) {
    const interaction = movingAnchor.value;
    if (!interaction) return;

    const line = getLineById(interaction.lineId);
    if (!line) {
        finishAnchorInteraction();
        return;
    }

    const currentPointer = clientPointToDataPoint(event.clientX, event.clientY);
    if (!currentPointer) return;

    const nextPosition = getAnchorInteractionTargetPosition(interaction, currentPointer);
    const xKey = interaction.type === "sp" ? "x1" : "x2";
    const yKey = interaction.type === "sp" ? "y1" : "y2";
    if (nextPosition.x === toFiniteNumber(line[xKey]) && nextPosition.y === toFiniteNumber(line[yKey])) return;

    pushAnchorInteractionUndoSnapshot();
    const previousState = getLinkEndpointState(line);
    line[xKey] = nextPosition.x;
    line[yKey] = nextPosition.y;
    syncLineEndpointMoveEffects(line, previousState);
    expandCanvasToIncludePoint(nextPosition, { triggerMargin: canvasEdgeTriggerMargin });
    emitSelectedEquipmentChange();
}

function finishAnchorInteraction() {
    movingAnchor.value = null;
    removeAnchorInteractionWindowListeners();
}

function onAnchorInteractionWindowMouseMove(event) {
    event.preventDefault();
    updateAnchorInteraction(event);
}

function onAnchorInteractionWindowMouseUp(event) {
    event.preventDefault();
    updateAnchorInteraction(event);
    finishAnchorInteraction();
}

function isEditableShortcutTarget(target) {
    return Boolean(target?.isContentEditable || target?.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']"));
}

function focusCanvasForPointer(event) {
    if (!isEditableShortcutTarget(event.target)) svgRef.value?.focus({ preventScroll: true });
}

function onMouseMove(event) {
    if (fineRotationActive.value || freeZoomActive.value) return;
    if (inlineRename.value) return;
    updateCursorPosition(event.clientX, event.clientY);
    if (!isEditableShortcutTarget(document.activeElement)) svgRef.value?.focus({ preventScroll: true });
    if (pasteActive.value) {
        pastePointerVisible.value = true;
        return;
    }
    const x = cursorParam.value.x;
    const y = cursorParam.value.y;

    if (selectionBox.value) {
        updateSelectionBox(event.clientX, event.clientY);
        return;
    }

    if (editModeCode.value === 0) {
        return;
    }

    if (drawingObject.value === "l") {
        drawingLineMouseMove(x, y);
    } else if (drawingObject.value === "s") {
        drawingSignalMouseMove(x, y);
    } else if (drawingObject.value === "i") {
        drawingInsulationJointMouseMove(x, y);
    } else if (drawingObject.value === "e") {
        drawingBufferStopMouseMove(x, y);
    } else if (drawingObject.value === "n") {
        drawingNodeMouseMove(x, y);
    } else if (drawingObject.value === "p") {
        drawingPlatformMouseMove(x, y);
    }
}

function onMouseDown(event, targetNode) {
    const point = updateCursorPosition(event.clientX, event.clientY);
    const x = cursorParam.value.x;
    const y = cursorParam.value.y;

    if (editModeCode.value === 0) {
        if (event.button === 0) {
            event.preventDefault();
            if (!isAdditiveSelection(event)) clearAllSelectedElements();
            startSelectionBox(event);
        }
        return;
    }
    if (!isDrawingMode.value) return;

    const placeEquipment = boundEquipmentPlacers.get(drawingObject.value);
    if (placeEquipment) {
        if (event.button !== 0 || !isPlacingBoundEquipment.value || !point) return;
        const node = targetNode ?? findNodeAtPosition(x, y);
        const reason = node ? placeEquipment(node, x, y) : "bindingNodeRequired";
        bindingFailure.value = reason ? { ...point, reason, key: ++bindingFailureId } : null;
    } else if (drawingObject.value === "l") {
        if (!tempLine.value) beginDrawLine(x, y);
        else endDrawLine();
    } else if (drawingObject.value === "n") {
        drawingNodeMouseDown(x, y);
    } else if (drawingObject.value === "p") {
        drawingPlatformMouseDown(x, y);
    } else if (drawingObject.value === "a") {
        drawingAnnotationMouseDown(x, y);
    }
}

function onMouseUp(event) {
    if (!selectionBox.value) return;
    updateSelectionBox(event.clientX, event.clientY);
    finishSelectionBox();
}

function onKeydown(event) {
    if (fineRotationActive.value) {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancelFineRotation();
        }
        return;
    }
    if (freeZoomActive.value) return;
    if (inlineRename.value || isEditableShortcutTarget(event.target)) return;
    if (pasteActive.value && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancelPaste();
        return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && !props.routePickTarget) {
        const key = event.key.toLowerCase();
        if ((key === "c" && canCopySelection.value) || (key === "v" && !canvasReadonly.value)) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) emit(key === "c" ? "copy-selection-request" : "paste-selection-request");
            return;
        }
    }
    if (event.key === "Delete" && !canvasReadonly.value) {
        event.preventDefault();
        emit("delete-selection-request");
    }
    if (event.key === "Escape") {
        event.preventDefault();
        if (isDrawingMode.value) {
            clearTemporaryDrawingState();
            setDrawingObject(drawingObject.value);
        }
        cancelSelectionBox();
        finishNodeInteraction();
        finishAnnotationInteraction();
        clearSelectedEquipment();
        clearSelectedLines();
        clearSelectedNodes();
    }
    if (event.ctrlKey && event.key === "z") {
        event.preventDefault();
        revoke();
    }
    if (event.ctrlKey && event.key === "y") {
        event.preventDefault();
        redo();
    }
    if (editModeCode.value === 1 && drawingObject.value === "s") {
        const candidateDirection = ["w", "e", "s", "d"];
        if (candidateDirection.includes(event.key)) {
            tempSignal.value.direction = event.key;
            drawingSignalMouseMove(cursorParam.value.x, cursorParam.value.y);
        }
    }
    if (editModeCode.value === 1 && drawingObject.value === "e") {
        const bufferStopDirectionByKey = {
            ArrowLeft: "left",
            ArrowRight: "right",
            l: "left",
            r: "right",
        };
        const nextDirection = bufferStopDirectionByKey[event.key];
        if (nextDirection) {
            event.preventDefault();
            tempBufferStop.value.direction = nextDirection;
            drawingBufferStopMouseMove(cursorParam.value.x, cursorParam.value.y);
        }
    }
}

function isSignalSelected(id) {
    return selectedSignalIds.value.has(id);
}

function isSignalHighlighted(id) {
    return isSignalSelected(id) || isElementHovered("signal", id) || Boolean(routeEquipmentHighlightColor("signal", id));
}

function isLineSelected(id) {
    return selectedLineIds.value.has(id);
}

function isLineHighlighted(id) {
    return isLineSelected(id) || isElementHovered("link", id);
}

function isNodeSelected(id) {
    return selectedNodeIds.value.has(id);
}

function isNodeHighlighted(id) {
    return isNodeSelected(id) || isElementHovered("node", id);
}

function buildRouteTransitionKey(firstLinkID, secondLinkID) {
    const first = String(firstLinkID ?? "");
    const second = String(secondLinkID ?? "");
    return first < second ? `${first}|${second}` : `${second}|${first}`;
}

function mapRouteNodesByIds(nodeIds) {
    const nodeByID = new Map(displayNodes.value.map((node) => [String(node.id ?? ""), node]));
    return (Array.isArray(nodeIds) ? nodeIds : [])
        .map((id) => nodeByID.get(String(id)))
        .filter((node) => node != null);
}

function isRouteCurveHighlighted(curve, route) {
    const firstLinkID = String(curve?.tangentLinkID1 ?? "");
    const secondLinkID = String(curve?.tangentLinkID2 ?? "");
    if (!firstLinkID || !secondLinkID) return false;

    const nodeID = String(curve?.nodeID ?? "");
    if (nodeID && !route.nodeIdSet.has(nodeID)) return false;

    return route.transitionKeySet.has(buildRouteTransitionKey(firstLinkID, secondLinkID));
}

function isInsulationJointSelected(id) {
    return selectedInsulationJointIds.value.has(id);
}

function isInsulationJointHighlighted(id) {
    return isInsulationJointSelected(id) || isElementHovered("insulationJoint", id) || Boolean(routeEquipmentHighlightColor("insulationJoint", id));
}

function isBufferStopSelected(id) {
    return selectedBufferStopIds.value.has(id);
}

function isBufferStopHighlighted(id) {
    return isBufferStopSelected(id) || isElementHovered("bufferStop", id);
}

function isSwitchSelected(id) {
    return selectedSwitchIds.value.has(id);
}

function isSwitchHighlighted(id) {
    return isSwitchSelected(id) || isElementHovered("switch", id);
}

function isPlatformSelected(id) {
    return selectedPlatformIds.value.has(id);
}

function isPlatformHighlighted(id) {
    return isPlatformSelected(id) || isElementHovered("platform", id);
}

function isAnnotationSelected(id) {
    return selectedAnnotationIds.value.has(id);
}

function isAnnotationHighlighted(id) {
    return isAnnotationSelected(id) || isElementHovered("annotation", id);
}

function getSignalDirectionView(signal) {
    const directionViews = {
        e: { coefScaleX: 1, coefShiftY: 1, horizontalSide: "right", verticalSide: "top" },
        w: { coefScaleX: -1, coefShiftY: 1, horizontalSide: "left", verticalSide: "top" },
        s: { coefScaleX: -1, coefShiftY: 0, horizontalSide: "left", verticalSide: "bottom" },
        d: { coefScaleX: 1, coefShiftY: 0, horizontalSide: "right", verticalSide: "bottom" },
    };
    return directionViews[signal.direction || "e"] || directionViews.e;
}

function signalAssetDimension(asset, key) {
    const value = Number(asset?.[key]);
    return Number.isFinite(value) && value > 0 ? value : 0;
}

function signalAssetBounds(asset) {
    const width = signalAssetDimension(asset, "width");
    const height = signalAssetDimension(asset, "height");
    const bounds = asset?.bounds || {};
    const minX = Number(bounds.minX);
    const minY = Number(bounds.minY);
    const maxX = Number(bounds.maxX);
    const maxY = Number(bounds.maxY);
    if ([minX, minY, maxX, maxY].every(Number.isFinite)) {
        return {
            minX,
            minY,
            maxX,
            maxY,
            width: Math.abs(maxX - minX),
            height: Math.abs(maxY - minY),
        };
    }

    return {
        minX: 0,
        minY: 0,
        maxX: width,
        maxY: height,
        width,
        height,
    };
}

function signalNodeGap() {
    return editorDisplayStyles.value.node.radius + signalNodeExtraGap;
}

function signalHorizontalGap() {
    return 0;
}

function signalVerticalGap(directionView) {
    return directionView.verticalSide === "top" ? -signalNodeGap() : signalNodeGap();
}

function symbolViewRadians(item) {
    const radians = toFiniteNumber(item.layoutRotation) * Math.PI / 180;
    if (!radians) return 0;
    // Fixed-size symbols follow the projected track direction without stretching their glyphs.
    return Math.atan2(screenDeltaY(Math.sin(radians)), screenDeltaX(Math.cos(radians)));
}

function symbolRotation(item, anchor = item.position) {
    const radians = symbolViewRadians(item);
    return radians ? `rotate(${radians * 180 / Math.PI},${screenX(anchor?.x)},${screenY(anchor?.y)}) ` : "";
}

function signalTransform(signal) {
    const d = getSignalDirectionView(signal);
    const scale = editorDisplayStyles.value.signal.scale;
    const asset = signalStyleAsset(signal);
    if (asset.placement === "quadrant") {
        const bounds = signalAssetBounds(asset);
        const anchorX = signalAssetDimension(asset, "width");
        const svgCoefScaleX = d.horizontalSide === "right" ? -1 : 1;
        const x = screenX(signal.position?.x) - svgCoefScaleX * anchorX * scale + signalHorizontalGap(d);
        const y = d.verticalSide === "top"
            ? screenY(signal.position?.y) - bounds.maxY * scale + signalVerticalGap(d)
            : screenY(signal.position?.y) - bounds.minY * scale + signalVerticalGap(d);
        return `${symbolRotation(signal)}translate(${x},${y})scale(${scale * svgCoefScaleX},${scale})`;
    }

    const x = screenX(signal.position?.x) - scale * d.coefScaleX + signalHorizontalGap(d);
    return `${symbolRotation(signal)}translate(${x},${screenY(signal.position?.y) - 40 * scale * d.coefShiftY + signalVerticalGap(d)})scale(${scale * d.coefScaleX},${scale})`;
}

function getSignalTypeValue(signal) {
    return signal?.type ?? signal?.SignalType ?? signal?.signalType ?? DEFAULT_SIGNAL_TYPE;
}

function signalStyleAsset(signal) {
    return getSignalStyleAsset(getSignalTypeValue(signal));
}

function signalStyleClass(signal) {
    return signalStyleAsset(signal).className;
}

function signalStyleElements(signal) {
    return signalStyleAsset(signal).elements;
}

function signalScreenBounds(signal) {
    const d = getSignalDirectionView(signal);
    const scale = editorDisplayStyles.value.signal.scale;
    const asset = signalStyleAsset(signal);
    const bounds = signalAssetBounds(asset);
    if (asset.placement === "quadrant") {
        const width = bounds.width * scale;
        const height = bounds.height * scale;
        const anchorX = screenX(signal.position?.x) + signalHorizontalGap(d);
        const anchorY = screenY(signal.position?.y) + signalVerticalGap(d);
        const left = d.horizontalSide === "right" ? anchorX : anchorX - width;
        const right = d.horizontalSide === "right" ? anchorX + width : anchorX;
        const top = d.verticalSide === "top" ? anchorY - height : anchorY;
        const bottom = d.verticalSide === "top" ? anchorY : anchorY + height;
        return { left, right, top, bottom };
    }

    const x = screenX(signal.position?.x) - scale * d.coefScaleX + signalHorizontalGap(d);
    const y = screenY(signal.position?.y) - 40 * scale * d.coefShiftY + signalVerticalGap(d);
    const x1 = x + bounds.minX * scale * d.coefScaleX;
    const x2 = x + bounds.maxX * scale * d.coefScaleX;
    const y1 = y + bounds.minY * scale;
    const y2 = y + bounds.maxY * scale;
    return {
        left: Math.min(x1, x2),
        right: Math.max(x1, x2),
        top: Math.min(y1, y2),
        bottom: Math.max(y1, y2),
    };
}

function signalNameX(signal) {
    const d = getSignalDirectionView(signal);
    const bounds = signalScreenBounds(signal);
    return d.horizontalSide === "right" ? bounds.left - signalNameGap : bounds.right + signalNameGap;
}

function signalNameY(signal) {
    const bounds = signalScreenBounds(signal);
    return (bounds.top + bounds.bottom) / 2;
}

function signalNameTextAnchor(signal) {
    return getSignalDirectionView(signal).horizontalSide === "right" ? "end" : "start";
}

function getBufferStopDirectionValue(bufferStop) {
    return bufferStop?.direction ?? bufferStop?.Direction ?? DEFAULT_BUFFER_STOP_DIRECTION;
}

function getBufferStopTypeValue(bufferStop) {
    return bufferStop?.type ?? bufferStop?.Type ?? bufferStop?.style ?? bufferStop?.Style ?? DEFAULT_BUFFER_STOP_TYPE;
}

function bufferStopStyleAsset(bufferStop) {
    return getBufferStopStyleAsset(getBufferStopTypeValue(bufferStop));
}

function bufferStopStyleClass(bufferStop) {
    return bufferStopStyleAsset(bufferStop).className;
}

function bufferStopStyleElements(bufferStop) {
    return bufferStopStyleAsset(bufferStop).elements;
}

function bufferStopAssetWidth(bufferStop) {
    return bufferStopStyleAsset(bufferStop).width;
}

function bufferStopAssetHeight(bufferStop) {
    return bufferStopStyleAsset(bufferStop).height;
}

function bufferStopAssetY(bufferStop) {
    return -bufferStopAssetHeight(bufferStop) / 2;
}

function bufferStopShapeTransform(bufferStop) {
    return `translate(0,${bufferStopAssetY(bufferStop)})`;
}

function bufferStopLineStyle(bufferStop) {
    const style = editorDisplayStyles.value.track;
    const routeColor = bufferStop && routeEquipmentHighlightColor("bufferStop", bufferStop.id);
    return {
        fill: "none",
        stroke: routeColor ? elementHighlightColor("bufferStop", bufferStop.id) : style.color,
        strokeWidth: style.strokeWidth,
    };
}

function bufferStopTransform(bufferStop) {
    const direction = normalizeBufferStopDirection(getBufferStopDirectionValue(bufferStop));
    const coefScaleX = direction === "left" ? -1 : 1;
    return `${symbolRotation(bufferStop)}translate(${screenX(bufferStop.position?.x)},${screenY(bufferStop.position?.y)})scale(${coefScaleX},1)`;
}

function textDisplayStyle(styleKey, highlighted = false, highlightColor = selectedHighlightColor) {
    const style = editorDisplayStyles.value[styleKey];
    return {
        fill: highlighted ? highlightColor : style.color,
        fontFamily: style.fontFamily,
        fontSize: `${style.fontSize}px`,
        fontWeight: highlighted ? "700" : style.fontWeight,
        fontStyle: style.fontStyle,
    };
}

function getCellLinkMembershipCount(lineId) {
    const normalizedLineId = String(lineId ?? "").trim();
    if (!normalizedLineId || !props.cellLinkMembershipCounts) return 0;

    const rawCount = props.cellLinkMembershipCounts[normalizedLineId];
    const count = Number(rawCount);
    return Number.isFinite(count) && count > 0 ? count : 0;
}

function hasBothEndpointNodes(line) {
    return [line?.fromNodeID, line?.toNodeID]
        .every((nodeId) => String(nodeId ?? "").trim() !== "");
}

function trackDisplayStyle(line) {
    const style = editorDisplayStyles.value.track;
    const lineId = line?.id;
    const selected = isLineSelected(lineId);
    const hovered = isElementHovered("link", lineId);
    const highlighted = selected || hovered;
    const highlightColor = elementHighlightColor("link", lineId);
    const baseColor = hasBothEndpointNodes(line) ? boundTrackColor : unboundTrackColor;
    const baseStrokeWidth = highlighted
        ? Math.max(style.strokeWidth + 2, style.strokeWidth * 2)
        : style.strokeWidth;

    if (isCellEditingState.value) {
        const membershipCount = getCellLinkMembershipCount(lineId);
        if (membershipCount > 1) {
            return {
                stroke: "#f56c6c",
                strokeWidth: Math.max(baseStrokeWidth, style.strokeWidth + 2),
                strokeDasharray: "none",
            };
        }

        if (membershipCount === 1) {
            return {
                stroke: highlightColor || baseColor,
                strokeWidth: baseStrokeWidth,
                strokeDasharray: "none",
            };
        }

        return {
            stroke: highlightColor || baseColor,
            strokeWidth: baseStrokeWidth,
            strokeDasharray: "10 7",
        };
    }

    return {
        stroke: highlightColor || baseColor,
        strokeWidth: baseStrokeWidth,
    };
}

function curveDisplayStyle(id) {
    const style = editorDisplayStyles.value.curve;
    if (selectedCurveIds.value.has(id)) return { stroke: selectedHighlightColor, strokeWidth: style.strokeWidth + 2 };
    return {
        stroke: style.color,
        strokeWidth: style.strokeWidth,
    };
}

function nodeDisplayStyle(nodeId) {
    if (nodeId != null && isNodeHighlighted(nodeId)) {
        return {
            fill: elementHighlightColor("node", nodeId),
            stroke: elementOutlineColor("node", nodeId),
            strokeWidth: 2,
        };
    }
    return {
        fill: editorDisplayStyles.value.node.color,
    };
}

function platformLineDisplayStyle(platformId) {
    const style = editorDisplayStyles.value.platform;
    const selected = platformId != null && isPlatformSelected(platformId);
    const hovered = platformId != null && isElementHovered("platform", platformId);
    const highlightColor = platformId != null ? elementHighlightColor("platform", platformId) : "";
    return {
        stroke: highlightColor || style.color,
        strokeWidth: selected || hovered ? style.strokeWidth + 2 : style.strokeWidth,
    };
}

function switchBranchDisplayStyle(switchId) {
    const style = editorDisplayStyles.value.switch;
    const highlightColor = elementHighlightColor("switch", switchId);
    if (highlightColor) {
        return {
            stroke: highlightColor,
            strokeWidth: style.strokeWidth,
        };
    }
    return {
        stroke: style.color,
        strokeWidth: style.strokeWidth,
    };
}

function lineMidpointX(line) {
    return screenX((toFiniteNumber(line.x1) + toFiniteNumber(line.x2)) / 2);
}

function lineMidpointY(line) {
    return screenY((toFiniteNumber(line.y1) + toFiniteNumber(line.y2)) / 2);
}

function getLineName(line) {
    return String(line?.name || "").trim();
}

function getTextMeasureContext() {
    if (textMeasureContext) return textMeasureContext;
    if (typeof document === "undefined") return null;

    textMeasureContext = document.createElement("canvas").getContext("2d");
    return textMeasureContext;
}

function formatCanvasFontFamily(fontFamily) {
    return String(fontFamily || "Arial")
        .split(",")
        .map((family) => family.trim())
        .filter((family) => family !== "")
        .map((family) => {
            if (/^["'].*["']$/.test(family) || /^[\w-]+$/.test(family)) return family;
            return `"${family.replace(/"/g, "\\\"")}"`;
        })
        .join(", ") || "Arial";
}

function approximateTextWidth(text, fontSize) {
    return Array.from(String(text || "")).reduce((width, char) => {
        return width + (/^[\x00-\x7F]$/.test(char) ? lineNameWidthFallbackRatio : 1);
    }, 0) * fontSize;
}

function measureLineNameWidth(line) {
    const lineName = getLineName(line);
    if (!lineName) return 0;

    const style = editorDisplayStyles.value.lineName;
    const fontSize = Math.max(0, toFiniteNumber(style.fontSize));
    const context = getTextMeasureContext();
    if (context) {
        context.font = `${style.fontStyle || "normal"} ${style.fontWeight || "normal"} ${fontSize}px ${formatCanvasFontFamily(style.fontFamily)}`;
        const metrics = context.measureText(lineName);
        if (Number.isFinite(metrics.width)) return metrics.width;
    }

    return approximateTextWidth(lineName, fontSize);
}

function getLinkArrowCenterGap(line, vector) {
    const lineNameWidth = measureLineNameWidth(line);
    if (lineNameWidth <= 0) return linkArrowShape.gap;

    const lineNameFontSize = Math.max(0, toFiniteNumber(editorDisplayStyles.value.lineName.fontSize));
    const projectedHalfNameSize = (
        lineNameWidth * Math.abs(vector.ux) +
        lineNameFontSize * Math.abs(vector.uy)
    ) / 2;

    return Math.max(linkArrowShape.gap, projectedHalfNameSize + linkArrowShape.namePadding);
}

function getLinkArrowDirection(line) {
    return String(line?.arrowDirection ?? line?.ArrowDirection ?? "").trim().toUpperCase();
}

function getLinkArrowType(line) {
    return String(line?.arrowType ?? line?.ArrowType ?? "").trim().toUpperCase();
}

function getLinkArrowCount(line) {
    const arrowType = getLinkArrowType(line);
    if (arrowType === "F") return 1;
    if (arrowType === "P") return 2;
    if (arrowType === "PF") return 3;
    if (["LO", "LI", "LIRO", "LORI", "OF"].includes(arrowType)) return 1;
    return 0;
}

function getLinkArrowSides(line) {
    const arrowDirection = getLinkArrowDirection(line);
    const arrowType = getLinkArrowType(line);
    if ((arrowType === "LIRO" || arrowType === "LORI") && arrowDirection) return ["L", "R"];
    if (arrowDirection === "L") return ["L"];
    if (arrowDirection === "R") return ["R"];
    if (arrowDirection === "LR") return ["L", "R"];
    return [];
}

function formatSvgNumber(value) {
    return Number.isFinite(value) ? Number(value.toFixed(3)) : 0;
}

function getLinkArrowTailMarkerType(arrowType, side) {
    if (arrowType === "LO") return "out";
    if (arrowType === "LI") return "in";
    if (arrowType === "LIRO") return side === "L" ? "in" : "out";
    if (arrowType === "LORI") return side === "L" ? "out" : "in";
    if (arrowType === "OF") return "oversize";
    return "";
}

function getLinkArrowTailDepth(arrowType) {
    const tailGap = linkArrowShape.tailGap;
    if (arrowType === "LI" || arrowType === "LIRO" || arrowType === "LORI") {
        return tailGap + linkArrowShape.tailLineSpacing;
    }
    if (arrowType === "OF") {
        return tailGap + linkArrowShape.tailCircleRadius * 2 + linkArrowShape.tailCircleGap;
    }
    if (arrowType === "LO") return tailGap;
    return 0;
}

function buildLinkArrowGeometry(tip, direction, arrowLength, halfWidth) {
    const base = {
        x: tip.x - direction.x * arrowLength,
        y: tip.y - direction.y * arrowLength,
    };
    const perpendicular = { x: -direction.y, y: direction.x };
    const baseA = {
        x: base.x + perpendicular.x * halfWidth,
        y: base.y + perpendicular.y * halfWidth,
    };
    const baseB = {
        x: base.x - perpendicular.x * halfWidth,
        y: base.y - perpendicular.y * halfWidth,
    };

    return {
        base,
        perpendicular,
        path: [
            "M", formatSvgNumber(tip.x), formatSvgNumber(tip.y),
            "L", formatSvgNumber(baseA.x), formatSvgNumber(baseA.y),
            "L", formatSvgNumber(baseB.x), formatSvgNumber(baseB.y),
            "Z",
        ].join(" "),
    };
}

function buildTailLine(center, perpendicular, length) {
    const halfLength = length / 2;
    return {
        x1: formatSvgNumber(center.x + perpendicular.x * halfLength),
        y1: formatSvgNumber(center.y + perpendicular.y * halfLength),
        x2: formatSvgNumber(center.x - perpendicular.x * halfLength),
        y2: formatSvgNumber(center.y - perpendicular.y * halfLength),
    };
}

function buildLinkArrowTailMarkers(markerType, base, direction, perpendicular, tailLineLength) {
    if (!markerType) {
        return { lines: [], circles: [] };
    }

    const firstMarkerCenter = {
        x: base.x - direction.x * linkArrowShape.tailGap,
        y: base.y - direction.y * linkArrowShape.tailGap,
    };
    if (markerType === "out") {
        return {
            lines: [buildTailLine(firstMarkerCenter, perpendicular, tailLineLength)],
            circles: [],
        };
    }

    if (markerType === "in") {
        const secondLineCenter = {
            x: firstMarkerCenter.x - direction.x * linkArrowShape.tailLineSpacing,
            y: firstMarkerCenter.y - direction.y * linkArrowShape.tailLineSpacing,
        };
        return {
            lines: [
                buildTailLine(firstMarkerCenter, perpendicular, tailLineLength),
                buildTailLine(secondLineCenter, perpendicular, tailLineLength),
            ],
            circles: [],
        };
    }

    if (markerType === "oversize") {
        const radius = linkArrowShape.tailCircleRadius;
        return {
            lines: [],
            circles: [{
                cx: formatSvgNumber(base.x - direction.x * (radius + linkArrowShape.tailCircleGap + linkArrowShape.tailGap)),
                cy: formatSvgNumber(base.y - direction.y * (radius + linkArrowShape.tailCircleGap + linkArrowShape.tailGap)),
                r: radius,
            }],
        };
    }

    return { lines: [], circles: [] };
}

function getLinkScreenVector(line) {
    const x1 = screenX(line?.x1);
    const y1 = screenY(line?.y1);
    const x2 = screenX(line?.x2);
    const y2 = screenY(line?.y2);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || length <= 0) return null;

    const visualSign = x1 < x2 || (x1 === x2 && y1 <= y2) ? 1 : -1;
    return {
        center: {
            x: (x1 + x2) / 2,
            y: (y1 + y2) / 2,
        },
        ux: (dx / length) * visualSign,
        uy: (dy / length) * visualSign,
        length,
    };
}

function buildLinkArrowViews(line) {
    const sides = getLinkArrowSides(line);
    const count = getLinkArrowCount(line);
    if (sides.length === 0 || count === 0) return [];

    const arrowType = getLinkArrowType(line);
    const vector = getLinkScreenVector(line);
    if (!vector) return [];

    const centerGap = getLinkArrowCenterGap(line, vector);
    const availableLength = vector.length / 2 - centerGap - getLinkArrowTailDepth(arrowType);
    if (availableLength < linkArrowShape.minLength) return [];

    const arrowLength = Math.min(linkArrowShape.length, availableLength / count);
    if (arrowLength < linkArrowShape.minLength) return [];

    const halfWidth = Math.min(linkArrowShape.halfWidth, arrowLength * 0.45);
    const arrows = [];

    for (const side of sides) {
        const direction = side === "L"
            ? { x: vector.ux, y: vector.uy }
            : { x: -vector.ux, y: -vector.uy };
        const nearestTip = {
            x: vector.center.x - direction.x * centerGap,
            y: vector.center.y - direction.y * centerGap,
        };

        for (let index = 0; index < count; index++) {
            const tip = {
                x: nearestTip.x - direction.x * arrowLength * index,
                y: nearestTip.y - direction.y * arrowLength * index,
            };
            const geometry = buildLinkArrowGeometry(tip, direction, arrowLength, halfWidth);
            const markerType = index === count - 1
                ? getLinkArrowTailMarkerType(arrowType, side)
                : "";
            const tailMarkers = buildLinkArrowTailMarkers(
                markerType,
                geometry.base,
                direction,
                geometry.perpendicular,
                halfWidth * 2
            );
            arrows.push({
                id: `${line.id}-arrow-${side}-${index}`,
                lineId: line.id,
                path: geometry.path,
                tailLines: tailMarkers.lines,
                tailCircles: tailMarkers.circles,
            });
        }
    }

    return arrows;
}

function curvePath(curve) {
    const start = normalizePosition(curve?.start);
    const end = normalizePosition(curve?.end);
    const axes = curveAxes(curve, defaultCurveRadius);
    const view = transformEllipseAxes(axes.radiusX, axes.radiusY, axes.angle, safeDisplayScaleX.value, safeDisplayScaleY.value);
    const rx = Math.max(0.001, view.radiusX), ry = Math.max(0.001, view.radiusY);
    const largeArcFlag = Number(curve?.largeArcFlag) === 1 ? 1 : 0;
    const sweepFlag = Number(curve?.sweepFlag) === 1 ? 1 : 0;
    return `M ${screenX(start.x)} ${screenY(start.y)} A ${rx} ${ry} ${view.angle} ${largeArcFlag} ${sweepFlag} ${screenX(end.x)} ${screenY(end.y)}`;
}

function tempSignalTransform() {
    return signalTransform({
        position: { x: tempSignal.value.x, y: tempSignal.value.y },
        direction: tempSignal.value.direction,
        type: tempSignal.value.type,
    });
}

function tempBufferStopTransform() {
    return bufferStopTransform({
        position: { x: tempBufferStop.value.x, y: tempBufferStop.value.y },
        direction: tempBufferStop.value.direction,
        type: tempBufferStop.value.type,
    });
}

function switchTransform(sw) {
    return `translate(${screenX(sw.position?.x)},${screenY(sw.position?.y)})`;
}

function switchBranch(sw, lineVec) {
    const len = 10;
    const displayVec = {
        x: toFiniteNumber(lineVec.x) * safeDisplayScaleX.value,
        y: toFiniteNumber(lineVec.y) * safeDisplayScaleY.value,
    };

    if (displayVec.x === 0) {
        return { x1: 0, y1: 0, x2: 0, y2: displayVec.y > 0 ? len : -len };
    }

    const k = displayVec.y / displayVec.x;
    const solx1 = Math.sqrt((len * len) / (1 + k * k));
    const soly1 = solx1 * k;
    const solx2 = -Math.sqrt((len * len) / (1 + k * k));
    const soly2 = solx2 * k;

    const innerProduct = solx1 * displayVec.x + soly1 * displayVec.y;
    const absVec = Math.hypot(displayVec.x, displayVec.y);
    const absSol = Math.hypot(solx1, soly1);
    const cos = innerProduct / (absVec * absSol);

    if (Math.abs(cos - 1) < 0.01) {
        return { x1: 0, y1: 0, x2: solx1, y2: soly1 };
    }
    return { x1: 0, y1: 0, x2: solx2, y2: soly2 };
}

onMounted(() => {
    svgRef.value?.focus({ preventScroll: true });
    bindWheelZoomViewport();
});

watch(() => props.zoomViewport, bindWheelZoomViewport, { flush: "post" });
watch(() => props.routePickTarget, cancelPaste, { flush: "sync" });
watch(() => props.routePickTarget, cancelFineRotation, { flush: "sync" });

watch([() => props.readonly, () => props.actualCoordinatePreview], () => {
    if (canvasReadonly.value) {
        setEditMode(0);
        finishAnchorInteraction();
        finishAnnotationInteraction();
    }
    finishNodeInteraction();
    cancelInlineRename();
    clearTemporaryDrawingState();
    ensureCanvasForAllElements();
}, { flush: "sync" });

watch(() => [props.routePickTarget, props.editorState, props.displayScaleX, props.displayScaleY], cancelInlineRename);
watch(() => [props.routePickTarget, props.editorState, props.displayScaleX, props.displayScaleY], () => {
    if (freeZoomActive.value) cancelFreeZoom();
});

onBeforeUnmount(() => {
    cancelFineRotation();
    finishViewportPan(true);
    viewportZoomRevision++;
    pointerZoomAnchor = null;
    pendingWheelZoom = null;
    for (const id of viewportFrames) window.cancelAnimationFrame(id);
    viewportFrames.clear();
    wheelZoomViewport?.removeEventListener("wheel", handleWheelZoom, true);
    wheelZoomViewport?.removeEventListener("mousedown", startViewportPan, true);
    wheelZoomViewport?.removeEventListener("contextmenu", preventPanContextMenu, true);
    wheelZoomViewport = null;
    cancelFreeZoom();
    cancelInlineRename();
    removeSelectionBoxWindowListeners();
    removeAnchorInteractionWindowListeners();
    removeNodeInteractionWindowListeners();
    removeAnnotationInteractionWindowListeners();
});

defineExpose({
    canFineRotate,
    fineRotationActive,
    beginFineRotation,
    previewFineRotation,
    cancelFineRotation,
    commitFineRotation,
    canCopySelection,
    copySelectedElements,
    beginPaste,
    cancelPaste,
    pasteActive,
    findObjectsById,
    selectFoundObject,
    hasPendingEdits: () => Boolean(inlineRename.value || tempLine.value || tempPlatformPosition.value),
    hasUnfinishedDrawing,
    hasEditedInlineText,
    commitInlineRename,
    discardPendingEdits,
    preservesLayoutDocument: () => preserveDocument.value,
    nodeCoordinateRows,
    updateNodeActualX,
    applySavedLayout,
    applyPersistedIds,
    editModeCode,
    drawingObject,
    mouseGridSnapModeCode,
    mouseObjectSnapModeCode,
    setEditMode,
    setDrawingObject,
    setDrawingSignalType,
    setDrawingBufferStopDirection,
    setDrawingBufferStopType,
    setMouseGridSnapModeCode,
    setMouseObjectSnapModeCode,
    clearSelectedLines,
    clearSelectedNodes,
    clearSelectedEquipment,
    deleteLine,
    getZeroLengthTrackCount,
    deleteZeroLengthTracks,
    getSelectedNodeDeletePlan,
    deleteNode,
    deleteEquipment,
    revoke,
    redo,
    buildJsonData,
    appendOsmTracks,
    loadDataFromJson,
    autoSeparateLine,
    crossPointsVisible,
    markCrossPoint,
    removeCrossPoint,
    snapLine,
    autoMergeNode,
    autoGenerateNodes,
    getEquipmentBindingNodeCorrectionPlan,
    applyEquipmentBindingNodeCorrections,
    correctEquipmentBindingNodesByPosition,
    getAutoGenerateSwitchPlan,
    autoGenerateSwitches,
    autoGenerateCurves,
    startDrawingSignal,
    startDrawingInsulationJoint,
    startDrawingBufferStop,
    startDrawingNode,
    startDrawingPlatform,
    updateSelectedAnnotation,
    updateSelectedEquipment,
    updateSelectedEquipmentBatch,
    clearElements,
    fitFullView,
    toggleFreeZoom,
    zoomAtClientPoint,
    freeZoomActive,
    getFullViewRect,
    scrollDataRectIntoView,
    getCanvasViewportState,
});
</script>

<template>
    <svg id="layout-editor-svg" ref="svgRef" tabindex="0" :width="svgScreenWidth" :height="svgScreenHeight"
        :class="{ 'showing-cross-points': crossPointsVisible && !props.actualCoordinatePreview }"
        @mousedown.capture="handleInlineRenameOutside($event); focusCanvasForPointer($event)"
        :style="svgStyle" @mousemove="onMouseMove" @mousedown="onMouseDown" @mouseup="onMouseUp"
        @mouseleave="clearHoveredElement(); pastePointerVisible = false" @keydown="onKeydown" @selectstart.prevent @dragstart.prevent>
        <g v-if="gridPattern" id="grid" pointer-events="none">
            <defs>
                <pattern :id="gridPatternId" patternUnits="userSpaceOnUse"
                    :x="gridPattern.x" :y="gridPattern.y" :width="gridPattern.width" :height="gridPattern.height">
                    <circle class="griddot" :cx="gridPattern.width / 2" :cy="gridPattern.height / 2" r="0.7" />
                </pattern>
            </defs>
            <rect :width="svgScreenWidth" :height="svgScreenHeight" :fill="`url(#${gridPatternId})`" />
        </g>

        <g id="linegroup">
            <line v-for="segment in renderedTrackSegments" :id="segment.id" :key="`line-${segment.id}`" class="track"
                :class="{ 'track-selected': isLineHighlighted(segment.line.id) }" :x1="screenX(segment.x1)"
                :y1="screenY(segment.y1)" :x2="screenX(segment.x2)" :y2="screenY(segment.y2)"
                :style="trackDisplayStyle(segment.line)"
                @mouseenter="setHoveredElement('link', segment.line.id)"
                @mouseleave="clearHoveredElement('link', segment.line.id)"
                @mousedown="handleTrackGeometryMouseDown($event, 'link', segment.line.id)" @click.stop
                @dblclick.stop.prevent="beginInlineRename($event, 'link', segment.line.id)" />
            <text v-for="lineName in lineNameViews" v-show="getLineName(lineName.line)" :key="`line-name-${lineName.id}`"
                :data-fit-x="lineName.x" :data-fit-y="lineName.y"
                class="trackname" :class="{ 'name-selected': isLineHighlighted(lineName.line.id) }"
                :style="textDisplayStyle('lineName', isLineHighlighted(lineName.line.id), elementHighlightColor('link', lineName.line.id))" :x="screenX(lineName.x)"
                :y="screenY(lineName.y)" @mouseenter="setHoveredElement('link', lineName.line.id)"
                @mouseleave="clearHoveredElement('link', lineName.line.id)"
                @mousedown="handleTrackGeometryMouseDown($event, 'link', lineName.line.id)" @click.stop
                @dblclick.stop.prevent="beginInlineRename($event, 'link', lineName.line.id)">
                {{ getLineName(lineName.line) }}
            </text>

            <path v-for="curve in displayedCurves" :id="String(curve.id)" :key="`curve-${curve.id}`" class="curve"
                :class="{ 'curve-selected': selectedCurveIds.has(curve.id), 'curve-selectable': editModeCode === 0 && !props.routePickTarget }"
                :d="curvePath(curve)" :style="curveDisplayStyle(curve.id)"
                @mousedown="handleTrackGeometryMouseDown($event, 'curve', curve.id)" @click.stop />

            <g v-for="arrow in linkArrowViews" :key="arrow.id" class="link-arrow"
                :class="{ 'link-arrow-selected': isLineHighlighted(arrow.lineId) }"
                :style="elementHighlightStyle('link', arrow.lineId)">
                <path :d="arrow.path" />
                <line v-for="(tailLine, tailLineIndex) in arrow.tailLines" :key="`tail-line-${tailLineIndex}`"
                    class="link-arrow-tail-line" :x1="tailLine.x1" :y1="tailLine.y1" :x2="tailLine.x2"
                    :y2="tailLine.y2" />
                <circle v-for="(tailCircle, tailCircleIndex) in arrow.tailCircles"
                    :key="`tail-circle-${tailCircleIndex}`" class="link-arrow-tail-circle" :cx="tailCircle.cx"
                    :cy="tailCircle.cy" :r="tailCircle.r" />
            </g>

            <line v-if="isDrawingMode && drawingObject === 'l' && tempLine" class="track track-temp" :x1="screenX(tempLine.x1)" :y1="screenY(tempLine.y1)"
                :x2="screenX(tempLine.x2)" :y2="screenY(tempLine.y2)"
                :style="{ strokeWidth: editorDisplayStyles.track.strokeWidth }" />

            <rect v-for="anchor in anchorRects" :id="anchor.id" :key="anchor.id" class="anchor snapobj"
                :x="anchorScreenX(anchor)" :y="anchorScreenY(anchor)" :width="anchorParam.size" :height="anchorParam.size"
                @mousedown="handleAnchorDown($event, anchor)" />

            <circle v-if="isDrawingMode && perpendicularPoint" class="perpendicular" :cx="screenX(perpendicularPoint.x)"
                :cy="screenY(perpendicularPoint.y)" r="4" />
        </g>

        <g v-if="props.showNodes" id="nodegroup">
            <circle v-for="node in displayNodes" :id="node.id" :key="`node-${node.id}`" class="node snapobj"
                :data-fit-x="node.x" :data-fit-y="node.y"
                :class="{ 'node-selected': isNodeHighlighted(node.id), 'node-actual-coordinate': props.actualCoordinatePreview && !props.readonly }"
                :cx="screenX(node.x)" :cy="screenY(node.y)"
                :r="editorDisplayStyles.node.radius" :style="nodeDisplayStyle(node.id)"
                @mouseenter="setHoveredElement('node', node.id)"
                @mouseleave="clearHoveredElement('node', node.id)"
                @mousedown="handleNodeClick($event, node.id)"
                @click="handleNodeCoordinateClick($event, node.id)" />

            <circle v-if="isDrawingMode && drawingObject === 'n' && tempNode.visible" class="node node-temp" :cx="screenX(tempNode.x)" :cy="screenY(tempNode.y)"
                :r="editorDisplayStyles.node.radius" />
        </g>

        <g v-if="highlightedRouteLayerVisible" id="route-highlight-layer" class="route-highlight-layer">
            <g v-for="route in highlightedRouteViews" :key="route.key" :data-route-key="route.key">
                <line v-for="segment in route.segments" :key="`route-line-${segment.id}`"
                    class="route-highlight-line" :x1="screenX(segment.x1)" :y1="screenY(segment.y1)"
                    :x2="screenX(segment.x2)" :y2="screenY(segment.y2)" :style="route.strokeStyle" />
                <path v-for="curve in route.curves" :key="`route-curve-${curve.id}`"
                    class="route-highlight-curve" :d="curvePath(curve)" :style="route.strokeStyle"
                    :pathLength="curve.occupancyHalf ? 2 : undefined"
                    :stroke-dasharray="curve.occupancyHalf ? '1 1' : undefined"
                    :stroke-dashoffset="curve.occupancyHalf === 'end' ? -1 : undefined" />
                <circle v-for="node in route.nodes" :key="`route-node-${node.id}`"
                    class="route-highlight-node" :cx="screenX(node.x)" :cy="screenY(node.y)"
                    :r="routeHighlightNodeRadius" :style="route.nodeStyle" />
                <polygon v-if="route.arrowView" class="route-highlight-arrow"
                    :points="route.arrowView.points" :style="route.arrowStyle" />
            </g>
        </g>

        <g v-if="props.showCellNames && cellNameViews.length > 0" id="cell-name-layer" class="cell-name-layer">
            <text v-for="cellName in cellNameViews" :key="`cell-name-${cellName.key}`" class="cell-name"
                :data-fit-x="cellName.x" :data-fit-y="cellName.y"
                :class="{ 'cell-name-hovered': isElementHovered('cellName', cellName.key) }"
                :style="textDisplayStyle('cellName', isElementHovered('cellName', cellName.key), hoverHighlightColor)"
                :x="screenX(cellName.x)" :y="screenY(cellName.y)"
                @mouseenter="setHoveredElement('cellName', cellName.key)"
                @mouseleave="clearHoveredElement('cellName', cellName.key)"
                @mousedown.prevent="stopMouseDownUnlessPlacingEquipment"
                @click.stop.prevent="!isPlacingBoundEquipment && emitCellNameClick(cellName)"
                @dblclick.stop.prevent="beginInlineRename($event, 'cell', cellName.id)">
                {{ cellName.name }}
            </text>
        </g>

        <g id="signalgroup">
            <g v-for="signal in displaySignals" :id="String(signal.id)" :key="`signal-${signal.id}`"
                :data-window-key="`signal:${signal.id}`"
                :data-fit-x="signal.position?.x" :data-fit-y="signal.position?.y"
                :class="['signal', signalStyleClass(signal), { 'signal-selected': isSignalHighlighted(signal.id) }]"
                :transform="signalTransform(signal)" :style="elementHighlightStyle('signal', signal.id)"
                @mouseenter="setHoveredElement('signal', signal.id)"
                @mouseleave="clearHoveredElement('signal', signal.id)"
                @mousedown="handleBoundEquipmentMouseDown($event, 'signal', signal)"
                @click="handleNodeCoordinateClick($event, getEquipmentBindingNodeId(signal))"
                @dblclick.stop.prevent="beginInlineRename($event, 'signal', signal.id)">
                <component :is="element.tag" v-for="(element, index) in signalStyleElements(signal)"
                    :key="`signal-element-${signal.id}-${index}`" v-bind="element.attrs" />
            </g>
            <text v-for="signal in displaySignals" v-show="getEquipmentDisplayName(signal, 'SIGNAL')"
                :data-fit-x="signal.position?.x" :data-fit-y="signal.position?.y"
                :key="`signal-name-${signal.id}`" class="signalname"
                :class="{ 'name-selected': isSignalHighlighted(signal.id) }"
                :style="textDisplayStyle('signalName', isSignalHighlighted(signal.id), elementHighlightColor('signal', signal.id))"
                :x="signalNameX(signal)" :y="signalNameY(signal)" :text-anchor="signalNameTextAnchor(signal)"
                :transform="symbolRotation(signal) || undefined"
                dominant-baseline="middle"
                @mouseenter="setHoveredElement('signal', signal.id)"
                @mouseleave="clearHoveredElement('signal', signal.id)"
                @mousedown="handleBoundEquipmentMouseDown($event, 'signal', signal)"
                @click="handleNodeCoordinateClick($event, getEquipmentBindingNodeId(signal))"
                @dblclick.stop.prevent="beginInlineRename($event, 'signal', signal.id)">
                {{ getEquipmentDisplayName(signal, "SIGNAL") }}
            </text>

            <g v-if="isDrawingMode && drawingObject === 's' && tempSignal.visible" id="tempsignal"
                :class="['signal', signalStyleClass(tempSignal), 'signal-temp']"
                :transform="tempSignalTransform()">
                <component :is="element.tag" v-for="(element, index) in signalStyleElements(tempSignal)"
                    :key="`temp-signal-element-${index}`" v-bind="element.attrs" />
            </g>
        </g>

        <g id="insulationjointgroup">
            <g v-for="ij in displayInsulationJoints" :id="String(ij.id)" :key="`ij-${ij.id}`"
                :data-fit-x="ij.position?.x" :data-fit-y="ij.position?.y"
                class="insulationjoint insulationjoint-normal"
                :class="{ 'insulationjoint-selected': isInsulationJointHighlighted(ij.id) }"
                :transform="`${symbolRotation(ij)}translate(${screenX(ij.position?.x)},${screenY(ij.position?.y)})`"
                :style="elementHighlightStyle('insulationJoint', ij.id)"
                @mouseenter="setHoveredElement('insulationJoint', ij.id)"
                @mouseleave="clearHoveredElement('insulationJoint', ij.id)"
                @mousedown="handleBoundEquipmentMouseDown($event, 'insulationJoint', ij)"
                @click="handleNodeCoordinateClick($event, getEquipmentBindingNodeId(ij))">
                <line x1="0" y1="-5" x2="0" y2="5" />
            </g>

            <g v-if="isDrawingMode && drawingObject === 'i' && tempInsulationJoint.visible" id="tempinsulationjoint" class="insulationjoint insulationjoint-temp">
                <line :x1="screenX(tempInsulationJoint.x)" :x2="screenX(tempInsulationJoint.x)"
                    :y1="screenY(tempInsulationJoint.y) - 5" :y2="screenY(tempInsulationJoint.y) + 5" />
            </g>
        </g>

        <g id="bufferstopgroup">
            <g v-for="bufferStop in displayBufferStops" :id="String(bufferStop.id)" :key="`buffer-stop-${bufferStop.id}`"
                :data-fit-x="bufferStop.position?.x" :data-fit-y="bufferStop.position?.y"
                :class="['bufferstop', bufferStopStyleClass(bufferStop), { 'bufferstop-selected': isBufferStopHighlighted(bufferStop.id) }]"
                :transform="bufferStopTransform(bufferStop)"
                @mouseenter="setHoveredElement('bufferStop', bufferStop.id)"
                @mouseleave="clearHoveredElement('bufferStop', bufferStop.id)"
                @mousedown="handleBoundEquipmentMouseDown($event, 'bufferStop', bufferStop)"
                @click="handleNodeCoordinateClick($event, getEquipmentBindingNodeId(bufferStop))">
                <g class="bufferstop-shape" :style="bufferStopLineStyle(bufferStop)"
                    :transform="bufferStopShapeTransform(bufferStop)">
                    <component :is="element.tag" v-for="(element, index) in bufferStopStyleElements(bufferStop)"
                        :key="`buffer-stop-element-${bufferStop.id}-${index}`" v-bind="element.attrs" />
                </g>
                <rect v-if="isBufferStopHighlighted(bufferStop.id)" class="bufferstop-selection" x="0"
                    :y="bufferStopAssetY(bufferStop)" :width="bufferStopAssetWidth(bufferStop)"
                    :height="bufferStopAssetHeight(bufferStop)"
                    :style="elementHighlightStyle('bufferStop', bufferStop.id)" />
            </g>

            <g v-if="isDrawingMode && drawingObject === 'e' && tempBufferStop.visible" id="tempbufferstop"
                :class="['bufferstop', bufferStopStyleClass(tempBufferStop), 'bufferstop-temp']"
                :transform="tempBufferStopTransform()">
                <g class="bufferstop-shape" :style="bufferStopLineStyle()"
                    :transform="bufferStopShapeTransform(tempBufferStop)">
                    <component :is="element.tag" v-for="(element, index) in bufferStopStyleElements(tempBufferStop)"
                        :key="`temp-buffer-stop-element-${index}`" v-bind="element.attrs" />
                </g>
            </g>
        </g>

        <g id="switchgroup">
            <g v-for="sw in displaySwitches" :id="String(sw.id)" :key="`sw-${sw.id}`" class="switch"
                :class="{ 'switch-selected': isSwitchHighlighted(sw.id) }" :transform="switchTransform(sw)"
                @mouseenter="setHoveredElement('switch', sw.id)"
                @mouseleave="clearHoveredElement('switch', sw.id)"
                @mousedown="handleBoundEquipmentMouseDown($event, 'switch', sw)"
                @click="handleNodeCoordinateClick($event, getEquipmentBindingNodeId(sw))"
                @dblclick.stop.prevent="beginInlineRename($event, 'switch', sw.id)">
                <line v-for="(lineVec, idx) in sw.branchVectorList" :key="`sw-line-${sw.id}-${idx}`"
                    class="switchbranch" :x1="switchBranch(sw, lineVec).x1" :y1="switchBranch(sw, lineVec).y1"
                    :x2="switchBranch(sw, lineVec).x2" :y2="switchBranch(sw, lineVec).y2"
                    :style="switchBranchDisplayStyle(sw.id)" />
                <circle v-if="props.switchMarkers?.has(String(sw.id))" class="switch-marker"
                    :r="props.switchMarkers.get(String(sw.id)).selected ? 7 : 5.5"
                    :fill="props.switchMarkers.get(String(sw.id)).color"
                    :stroke="props.switchMarkers.get(String(sw.id)).selected ? '#fff' : '#182232'" stroke-width="2">
                    <title>{{ props.switchMarkers.get(String(sw.id)).label }}</title>
                </circle>
                <text class="switchname" :class="{ 'name-selected': isSwitchHighlighted(sw.id) }"
                    :data-fit-x="sw.position?.x" :data-fit-y="sw.position?.y"
                    :style="textDisplayStyle('switchName', isSwitchHighlighted(sw.id), elementHighlightColor('switch', sw.id))" x="4" y="-4">
                    {{ getEquipmentDisplayName(sw, "SWITCH") }}
                </text>
            </g>
        </g>

        <g id="platformgroup">
            <g v-for="{ platform, outline, center } in platformViews" :id="String(platform.id)" :key="`platform-${platform.id}`" class="platform"
                :class="{ 'platform-selected': isPlatformHighlighted(platform.id) }"
                @mouseenter="setHoveredElement('platform', platform.id)"
                @mouseleave="clearHoveredElement('platform', platform.id)"
                @mousedown="handlePlatformClick($event, platform.id)"
                @dblclick.stop.prevent="beginInlineRename($event, 'platform', platform.id)">
                <polygon :points="outline" :style="platformLineDisplayStyle(platform.id)" />
                <text class="platformname" :x="screenX(center.x)" :y="screenY(center.y)"
                    :data-fit-x="center.x" :data-fit-y="center.y" :transform="symbolRotation(platform, center) || undefined"
                    :class="{ 'name-selected': isPlatformHighlighted(platform.id) }"
                    :style="textDisplayStyle('platformName', isPlatformHighlighted(platform.id), elementHighlightColor('platform', platform.id))">
                    {{ getEquipmentDisplayName(platform, "PLATFORM") }}
                </text>
            </g>

            <rect v-if="isDrawingMode && drawingObject === 'p' && tempPlatformPosition" class="platform platform-temp" :x="screenX(tempPlatformView.x)" :y="screenY(tempPlatformView.y)"
                :width="screenDeltaX(tempPlatformView.width)" :height="screenDeltaY(tempPlatformView.height)"
                :style="platformLineDisplayStyle()" />
        </g>

        <g id="annotationgroup">
            <g v-for="annotation in annotations" :id="String(annotation.id)" :key="`annotation-${annotation.id}`"
                class="annotation" :class="{ 'annotation-selected': isAnnotationHighlighted(annotation.id) }"
                :transform="annotationTransform(annotation)"
                @mouseenter="setHoveredElement('annotation', annotation.id)"
                @mouseleave="clearHoveredElement('annotation', annotation.id)"
                @mousedown="handleAnnotationClick($event, annotation.id)">
                <text class="annotation-text" x="0" y="0" :font-family="annotation.fontFamily"
                    :data-window-key="`annotation:${annotation.id}`"
                    :data-fit-x="annotation.position?.x" :data-fit-y="annotation.position?.y"
                    @dblclick.stop.prevent="beginInlineRename($event, 'annotation', annotation.id)"
                    :font-size="annotation.fontSize" :font-weight="annotation.fontWeight" :font-style="annotation.fontStyle"
                    :class="{ 'name-selected': isAnnotationHighlighted(annotation.id) }"
                    :fill="elementHighlightColor('annotation', annotation.id) || annotation.textColor">
                    {{ annotation.text }}
                </text>
                <circle v-if="shouldShowAnnotationControls(annotation)" class="annotation-text-anchor" cx="0"
                    :cy="Math.max(8, toFiniteNumber(annotation.fontSize)) / 2 + annotationTextAnchorRadius + 4"
                    :r="annotationTextAnchorRadius" @mousedown="beginAnnotationTextMove($event, annotation.id)" />
            </g>
        </g>

        <g v-if="props.actualCoordinatePreview && props.showNodes" class="node-coordinate-labels">
            <text v-for="node in displayNodes" :key="`node-coordinate-${node.id}`" class="node-coordinate-label"
                :data-fit-x="node.x" :data-fit-y="node.y"
                :x="screenX(node.x)" :y="screenY(node.y) + editorDisplayStyles.node.radius + 11">
                {{ node.x }}
            </text>
        </g>

        <g v-if="!props.actualCoordinatePreview" class="crosspoint-layer" pointer-events="none" aria-hidden="true">
            <circle v-for="(cp, idx) in crossPointMarkers" :key="`cp-${idx}`" class="crosspoint" :class="`rela${cp.code}`"
                :cx="screenX(cp.x)" :cy="screenY(cp.y)" r="8" />
        </g>

        <g id="cursor">
            <rect v-if="selectionBoxView.visible" class="selection-box"
                :class="selectionBoxView.windowSelection ? 'selection-box--window' : 'selection-box--crossing'" :x="selectionBoxView.x"
                :y="selectionBoxView.y" :width="selectionBoxView.width" :height="selectionBoxView.height" />
            <g v-if="isDrawingMode && drawingObject === 's'" class="drawing-hint signal-direction-hint">
                <rect x="12" y="12" width="245" height="28" rx="4" />
                <text x="24" y="31">{{ t('stationLayout.editor.equipment.directionHint') }}</text>
            </g>
            <template v-if="isDrawingMode">
                <rect class="cursor" :x="screenX(cursorParam.x) - cursorParam.size / 2"
                    :y="screenY(cursorParam.y) - cursorParam.size / 2" :width="cursorParam.size"
                    :height="cursorParam.size" />
                <line id="cursorlineh" class="cursor" :x1="screenX(cursorParam.x) - cursorParam.barLength / 2"
                    :x2="screenX(cursorParam.x) + cursorParam.barLength / 2" :y1="screenY(cursorParam.y)"
                    :y2="screenY(cursorParam.y)" />
                <line id="cursorlinev" class="cursor" :x1="screenX(cursorParam.x)" :x2="screenX(cursorParam.x)"
                    :y1="screenY(cursorParam.y) - cursorParam.barLength / 2"
                    :y2="screenY(cursorParam.y) + cursorParam.barLength / 2" />
                <g v-if="drawingObject === 's'" class="signal-direction-compass"
                    :transform="`translate(${screenX(cursorParam.x)},${screenY(cursorParam.y)})`">
                    <text v-for="keyView in signalDirectionKeyViews" :key="keyView.key" :x="keyView.x"
                        :y="keyView.y">
                        {{ keyView.label }}
                    </text>
                </g>
            </template>
            <g v-if="bindingFailureView && isPlacingBoundEquipment" :key="bindingFailureView.key"
                class="drawing-hint binding-failure" role="status"
                :transform="`translate(${bindingFailureView.x},${bindingFailureView.y})`"
                @animationend.self="bindingFailure = null">
                <rect :width="bindingFailureView.width" :height="bindingFailureView.height" rx="4" />
                <text x="8" :y="bindingFailureView.height / 2">{{ bindingFailureView.text }}</text>
            </g>
        </g>
        <foreignObject v-if="inlineRename" ref="inlineRenameContainerRef" class="inline-rename"
            :x="inlineRename.x" :y="inlineRename.y" :width="inlineRename.width" height="54"
            @mousedown.stop @mousemove.stop @mouseup.stop @click.stop @dblclick.stop
            @selectstart.stop @dragstart.stop>
            <div xmlns="http://www.w3.org/1999/xhtml" class="inline-rename-content">
                <input ref="inlineRenameInputRef" v-model="inlineRename.value" class="inline-rename-input"
                    :aria-label="t('stationLayout.editor.rename.label')" :title="t('stationLayout.editor.rename.hint')"
                    @keydown="handleInlineRenameKeydown" @blur="commitInlineRename" />
                <div class="inline-rename-hint">{{ t('stationLayout.editor.rename.hint') }}</div>
            </div>
        </foreignObject>
        <rect v-if="freeZoomBoxView" class="selection-box free-zoom-box"
            :x="freeZoomBoxView.x" :y="freeZoomBoxView.y"
            :width="freeZoomBoxView.width" :height="freeZoomBoxView.height" />
        <g v-if="pendingPaste && pastePointerVisible" class="paste-preview" pointer-events="none">
            <g :transform="`translate(${screenDeltaX(cursorParam.x - pendingPaste.anchor.x)},${screenDeltaY(cursorParam.y - pendingPaste.anchor.y)})`">
                <line v-for="line in pendingPaste.elements.tracks" :key="`paste-line-${line.id}`"
                    :x1="screenX(line.x1)" :y1="screenY(line.y1)" :x2="screenX(line.x2)" :y2="screenY(line.y2)" />
                <path v-for="curve in pendingPaste.elements.curves" :key="`paste-curve-${curve.id}`" :d="curvePath(curve)" />
                <polygon v-for="p in pendingPaste.elements.platforms" :key="`paste-platform-${p.id}`"
                    :points="platformOutline(rotatedPlatformCorners(p))" />
                <circle v-for="node in pendingPaste.elements.nodes" :key="`paste-node-${node.id}`"
                    :cx="screenX(node.x)" :cy="screenY(node.y)" :r="editorDisplayStyles.node.radius" />
                <template v-for="kind in ['signals', 'insulationJoints', 'bufferStops', 'switches']" :key="kind">
                    <rect v-for="device in pendingPaste.elements[kind]" :key="device.id" width="8" height="8"
                        :x="screenX(device.position.x) - 4" :y="screenY(device.position.y) - 4" />
                </template>
                <text v-for="a in pendingPaste.elements.annotations" :key="`paste-text-${a.id}`"
                    :transform="annotationTransform(a)" :font-size="a.fontSize" :font-family="a.fontFamily">{{ a.text }}</text>
            </g>
            <g :transform="`translate(${screenX(cursorParam.x)},${screenY(cursorParam.y)})`">
                <path d="M -8 0 H 8 M 0 -8 V 8" />
                <text class="paste-hint" x="12" y="-10">{{ t('stationLayout.clipboard.placeHint') }}</text>
            </g>
        </g>
        <rect v-if="pasteActive" class="paste-target" :width="svgScreenWidth" :height="svgScreenHeight"
            @mousedown.stop.prevent @click.stop.prevent="placeClipboardAtClick" />
        <g v-if="fineRotation" class="rotation-pivot" pointer-events="none"
            :transform="`translate(${screenX(fineRotation.pivot.x)},${screenY(fineRotation.pivot.y)})`">
            <circle r="5" />
            <path d="M -10 0 H 10 M 0 -10 V 10" />
        </g>
        <rect v-if="fineRotationActive" fill="transparent" :width="svgScreenWidth" :height="svgScreenHeight"
            @mousedown.stop.prevent @click.stop="cancelFineRotation" />
    </svg>
</template>

<style scoped>
@import "./StationLayoutEditor.css";
@import "./crossPointMarkers.css";
</style>
