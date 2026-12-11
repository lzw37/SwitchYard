<script setup lang="ts">
import {
    StationLayout as SharedStationLayout,
    createStationLayoutTranslator,
    type StationLayoutTranslate,
} from "@switchyard/station-layout";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { useCapacityStore } from "@/stores/capacity";
import { useAuthStore } from "@/stores/auth";
import { useStationSchemeSelection } from "./useStationSchemeSelection";
import {
    formatSwitchYardStationLayoutError,
    switchyardStationLayoutGateway,
} from "./switchyardStationLayoutGateway";

const props = defineProps({
    active: { type: Boolean, default: true },
    selectedInstanceId: {
        type: String,
        default: "",
    },
});

const capacityStore = useCapacityStore();
const authStore = useAuthStore();
const sharedLayout = ref<InstanceType<typeof SharedStationLayout> | null>(null);
async function confirmLeave(): Promise<boolean> {
    return sharedLayout.value ? sharedLayout.value.confirmLeave() : true;
}
defineExpose({ confirmLeave });
const currentStationSchemeId = useStationSchemeSelection(() => props.selectedInstanceId);
function updateStationScheme(stationSchemeId: string) {
    if (stationSchemeId) {
        currentStationSchemeId.value = stationSchemeId;
    } else {
        capacityStore.clearStationScheme(props.selectedInstanceId);
    }
}

const { t, te, locale } = useI18n();
const fallbackTranslators = {
    zh: createStationLayoutTranslator("zh"),
    en: createStationLayoutTranslator("en"),
};
const getFallbackTranslate = () => (
    String(locale.value || "zh").toLowerCase().startsWith("en")
        ? fallbackTranslators.en
        : fallbackTranslators.zh
);
const translate: StationLayoutTranslate = (key, parameters) => (
    te(key)
        ? String(t(key, parameters as any))
        : getFallbackTranslate()(key, parameters)
);
</script>

<template>
    <SharedStationLayout
        ref="sharedLayout"
        :active="props.active"
        :selected-instance-id="props.selectedInstanceId"
        :clipboard-owner="authStore.username"
        :station-scheme-id="currentStationSchemeId"
        @update:station-scheme-id="updateStationScheme"
        :gateway="switchyardStationLayoutGateway"
        :translate="translate"
        :format-error="formatSwitchYardStationLayoutError"
    />
</template>
