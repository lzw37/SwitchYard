<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { Upload } from "@element-plus/icons-vue";
import type { StationLayoutTranslate } from "../gateway";
import { defaultOsmBendAngle, parseOsmTracks, simplifyOsmTracks, transformOsmTracks, type OsmTrackGraph } from "../osmTracks";

const props = defineProps<{ translate: StationLayoutTranslate }>();
const visible = defineModel<boolean>({ required: true });
const emit = defineEmits<{ import: [graph: OsmTrackGraph] }>();

const picker = ref<HTMLInputElement | null>(null);
const fileName = ref("");
const source = shallowRef<OsmTrackGraph | null>(null);
const simplified = shallowRef<OsmTrackGraph | null>(null);
const reading = ref(false);
const fileError = ref("");
const rotation = ref(0);
const scaleX = ref<number | null>(1);
const scaleY = ref<number | null>(1);
const angleThreshold = ref<number | null>(defaultOsmBendAngle);
let readVersion = 0;

function resetPreview() {
    simplified.value = null;
    angleThreshold.value = defaultOsmBendAngle;
    rotation.value = 0;
    scaleX.value = 1;
    scaleY.value = 1;
}

function clearFile() {
    readVersion++;
    source.value = null;
    reading.value = false;
    fileName.value = "";
    fileError.value = "";
    if (picker.value) picker.value.value = "";
    resetPreview();
}

watch(visible, clearFile, { flush: "sync" });
onBeforeUnmount(clearFile);

async function selectFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    clearFile();
    const version = readVersion;
    fileName.value = file.name;
    reading.value = true;
    let read = false;
    try {
        const text = await file.text();
        if (version !== readVersion) return;
        read = true;
        source.value = parseOsmTracks(JSON.parse(text.replace(/^\uFEFF/, "")));
    } catch (error) {
        if (version !== readVersion) return;
        const code = error instanceof Error ? error.message : "";
        fileError.value = !read ? "readFailed"
            : code === "invalidCoordinates" || code === "noTracks" ? code : "invalidGeoJson";
    } finally {
        if (version === readVersion) reading.value = false;
    }
}

function bounds(graph: OsmTrackGraph | null) {
    if (!graph?.nodes.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { x, y } of graph.nodes) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    }
    return { minX, minY, maxX, maxY };
}

const originalBounds = computed(() => bounds(source.value));
function transform(graph: OsmTrackGraph | null) {
    const extent = originalBounds.value;
    if (!graph || !extent || scaleX.value === null || scaleY.value === null) return null;
    const pivot = { x: (extent.minX + extent.maxX) / 2, y: (extent.minY + extent.maxY) / 2 };
    try {
        return transformOsmTracks(graph, rotation.value, scaleX.value, scaleY.value, pivot);
    } catch {
        return null;
    }
}

const fullTransformed = computed(() => transform(source.value));
const transformed = computed(() => simplified.value ? transform(simplified.value) : fullTransformed.value);
const error = computed(() => fileError.value || (source.value && !transformed.value ? "invalidTransform" : ""));
const canSimplify = computed(() => !!fullTransformed.value && angleThreshold.value !== null &&
    Number.isFinite(angleThreshold.value) && angleThreshold.value >= 0 && angleThreshold.value <= 180);

function applySimplification() {
    if (!source.value || !fullTransformed.value || !canSimplify.value || angleThreshold.value === null) return;
    // Measure the displayed angles, but keep the original positions for later transform edits.
    simplified.value = simplifyOsmTracks(source.value, angleThreshold.value, fullTransformed.value.nodes);
}

const viewBox = computed(() => {
    const original = originalBounds.value;
    const current = bounds(fullTransformed.value);
    if (!original || !current) return undefined;
    const left = Math.min(original.minX, current.minX);
    const top = Math.min(original.minY, current.minY);
    const width = Math.max(original.maxX, current.maxX) - left;
    const height = Math.max(original.maxY, current.maxY) - top;
    const padding = Math.max(width, height) * 0.04;
    return [left - padding, top - padding, width + padding * 2, height + padding * 2].join(" ");
});

const previewPath = computed(() => {
    const graph = transformed.value;
    if (!graph) return "";
    return graph.tracks.map(({ from, to }) => {
        const a = graph.nodes[from]!;
        const b = graph.nodes[to]!;
        return `M${a.x},${a.y}L${b.x},${b.y}`;
    }).join("");
});

function confirmImport() {
    if (visible.value && transformed.value) emit("import", transformed.value);
}
</script>

<template>
    <el-dialog v-model="visible" :title="props.translate('stationLayout.osm.title')"
        width="min(760px, 94vw)" align-center :close-on-click-modal="false" destroy-on-close>
        <div class="osm-helper">
            <div class="osm-file-row">
                <input ref="picker" type="file" accept=".geojson,.json,application/geo+json,application/json" hidden
                    @change="selectFile" />
                <el-button :icon="Upload" @click="picker?.click()">{{ props.translate('stationLayout.osm.chooseFile') }}</el-button>
                <span v-if="fileName" class="osm-file-name" :title="fileName">{{ fileName }}</span>
            </div>
            <div class="osm-preview-heading">
                <strong>{{ props.translate('stationLayout.osm.preview') }}</strong>
                <span v-if="transformed" role="status">{{ props.translate('stationLayout.osm.summary', {
                    nodes: transformed.nodes.length, tracks: transformed.tracks.length,
                }) }}</span>
            </div>
            <div class="osm-preview">
                <svg v-if="transformed && originalBounds" :viewBox="viewBox" role="img"
                    :aria-label="props.translate('stationLayout.osm.preview')">
                    <path class="osm-original" :d="`M${originalBounds.minX},${originalBounds.minY}H${originalBounds.maxX}V${originalBounds.maxY}H${originalBounds.minX}Z`"
                        vector-effect="non-scaling-stroke" />
                    <path class="osm-tracks" :d="previewPath" vector-effect="non-scaling-stroke" />
                </svg>
                <span v-else-if="error" class="osm-error" role="alert">{{ props.translate(`stationLayout.osm.${error}`) }}</span>
                <span v-else role="status">{{ props.translate(reading ? 'stationLayout.osm.reading' : 'stationLayout.osm.empty') }}</span>
            </div>
            <template v-if="source">
                <span class="osm-legend">{{ props.translate('stationLayout.osm.originalExtent') }}</span>
                <div class="osm-controls">
                    <div class="osm-rotation">
                        <div class="osm-rotation-heading">
                            <span>{{ props.translate('stationLayout.osm.rotation') }}</span>
                            <output>{{ rotation }}°</output>
                        </div>
                        <el-slider v-model="rotation" :min="-180" :max="180" :step="0.1"
                            :aria-label="props.translate('stationLayout.osm.rotation')" />
                    </div>
                    <label class="osm-factor">
                        <span>{{ props.translate('stationLayout.osm.scaleX') }}</span>
                        <el-input-number v-model="scaleX" :min="0" :step="0.1" controls-position="right"
                            :aria-label="props.translate('stationLayout.osm.scaleX')" />
                    </label>
                    <label class="osm-factor">
                        <span>{{ props.translate('stationLayout.osm.scaleY') }}</span>
                        <el-input-number v-model="scaleY" :min="0" :step="0.1" controls-position="right"
                            :aria-label="props.translate('stationLayout.osm.scaleY')" />
                    </label>
                </div>
                <div class="osm-simplify">
                    <label class="osm-angle-threshold">
                        <span>{{ props.translate('stationLayout.osm.angleThreshold') }}</span>
                        <el-input-number v-model="angleThreshold" :min="0" :max="180" :step="1" controls-position="right"
                            :aria-label="props.translate('stationLayout.osm.angleThreshold')" />
                    </label>
                    <el-button :disabled="!canSimplify" :title="props.translate('stationLayout.osm.simplifyHint')"
                        @click="applySimplification">{{ props.translate('stationLayout.osm.simplify') }}</el-button>
                    <span v-if="simplified" role="status">{{ props.translate('stationLayout.osm.simplified', {
                        count: source.nodes.length - simplified.nodes.length,
                    }) }}</span>
                </div>
            </template>
        </div>
        <template #footer>
            <div class="osm-footer">
                <el-button v-if="source" class="osm-reset" text @click="resetPreview">{{ props.translate('stationLayout.osm.reset') }}</el-button>
                <el-button @click="visible = false">{{ props.translate('stationLayout.editor.common.cancel') }}</el-button>
                <el-button type="primary" :disabled="!transformed" @click="confirmImport">{{ props.translate('stationLayout.osm.append') }}</el-button>
            </div>
        </template>
    </el-dialog>
</template>

<style scoped>
.osm-helper { display: grid; gap: 10px; max-height: 66vh; overflow-y: auto; }
.osm-file-row, .osm-preview-heading, .osm-rotation-heading, .osm-footer { display: flex; align-items: center; gap: 12px; }
.osm-file-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.osm-preview-heading, .osm-rotation-heading { justify-content: space-between; }
.osm-preview-heading { margin-top: 6px; flex-wrap: wrap; }
.osm-preview-heading > span, .osm-legend { color: var(--el-text-color-secondary); font-size: 12px; }
.osm-preview { display: grid; place-items: center; height: clamp(160px, 32vh, 330px); border: 1px solid var(--el-border-color); border-radius: 4px; background: var(--el-fill-color-blank); }
.osm-preview > span { padding: 12px; text-align: center; }
.osm-preview svg { width: 100%; height: 100%; min-height: 0; }
.osm-tracks { fill: none; stroke: var(--el-color-primary); stroke-width: 1.5; stroke-linecap: round; }
.osm-original { fill: none; stroke: var(--el-text-color-placeholder); stroke-width: 1; stroke-dasharray: 4 4; }
.osm-error { color: var(--el-color-danger); }
.osm-legend { display: flex; align-items: center; gap: 7px; }
.osm-legend::before { content: ""; width: 20px; border-top: 1px dashed var(--el-text-color-placeholder); }
.osm-controls { display: grid; align-items: start; grid-template-columns: minmax(0, 1fr) repeat(2, 125px); gap: 20px; padding: 4px 2px; }
.osm-rotation { padding-inline: 6px; }
.osm-rotation-heading output { font-variant-numeric: tabular-nums; }
.osm-factor { display: grid; gap: 4px; }
.osm-factor .el-input-number { width: 100%; }
.osm-simplify, .osm-angle-threshold { display: flex; align-items: center; gap: 8px; }
.osm-simplify { flex-wrap: wrap; }
.osm-angle-threshold .el-input-number { width: 96px; }
.osm-simplify > span { font-size: 12px; color: var(--el-text-color-secondary); }
.osm-footer { gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
.osm-footer .el-button { margin: 0; }
.osm-footer .osm-reset { margin-right: auto; }
@media (max-width: 600px) {
    .osm-controls { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 14px; }
    .osm-rotation { grid-column: 1 / -1; }
}
</style>
