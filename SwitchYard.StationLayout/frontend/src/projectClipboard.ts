import { computed, onBeforeUnmount, onMounted, ref, toRaw } from "vue";
import { isLayoutClipboard, type LayoutClipboard } from "./layoutClipboard";

const prefix = "switchyard:station-layout:clipboard:v1:";
const revision = ref(0);
const storageFallback = new Map<string, LayoutClipboard>();
const gatewayClipboards = new WeakMap<object, Map<string, LayoutClipboard>>();

export function useProjectClipboard(projectId: () => string, owner: () => string, gateway: () => object) {
    const storageKey = computed(() => owner() && projectId()
        ? prefix + JSON.stringify([owner(), projectId()]) : "");

    const entry = computed(() => {
        // The browser sends storage events to other tabs only.
        void revision.value;
        const project = projectId();
        if (!project) return null;
        const key = storageKey.value;
        if (!key) return gatewayClipboards.get(toRaw(gateway()))?.get(project) ?? null;
        if (storageFallback.has(key)) return storageFallback.get(key)!;
        try {
            const serialized = window.localStorage.getItem(key);
            if (!serialized) return null;
            const value: unknown = JSON.parse(serialized);
            return isLayoutClipboard(value) ? value : null;
        } catch {
            return null;
        }
    });

    function write(value: LayoutClipboard) {
        const project = projectId();
        if (!project || !isLayoutClipboard(value)) return false;
        const key = storageKey.value;
        if (key) {
            try {
                window.localStorage.setItem(key, JSON.stringify(value));
                storageFallback.delete(key);
            } catch {
                // Private browsing and large diagrams can exceed the browser quota.
                storageFallback.set(key, value);
            }
        } else {
            // Embeddings without an account namespace share only within the same gateway.
            const provider = toRaw(gateway());
            let projects = gatewayClipboards.get(provider);
            if (!projects) gatewayClipboards.set(provider, projects = new Map());
            projects.set(project, value);
        }
        revision.value++;
        return true;
    }

    function onStorage(event: StorageEvent) {
        if (event.key !== null && !event.key.startsWith(prefix)) return;
        if (event.key === null) storageFallback.clear();
        else storageFallback.delete(event.key);
        revision.value++;
    }
    onMounted(() => window.addEventListener("storage", onStorage));
    onBeforeUnmount(() => window.removeEventListener("storage", onStorage));
    return { entry, write };
}
