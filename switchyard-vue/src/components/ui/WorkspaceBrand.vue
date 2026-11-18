<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ name?: string }>(), { name: 'Switchyard.Capacity' })
const wordmark = computed(() => {
    const separator = props.name.indexOf('.')
    return separator < 0
        ? { brand: props.name, module: '' }
        : { brand: props.name.slice(0, separator), module: props.name.slice(separator) }
})
</script>

<template>
    <div class="workspace-wordmark" role="img" :aria-label="name" :title="name">
        <span class="brand-wordmark" aria-hidden="true">{{ wordmark.brand }}<span class="brand-module">{{ wordmark.module }}</span></span>
    </div>
</template>

<style scoped>
.workspace-wordmark { display:inline-flex; align-items:center; min-width:0; height:40px; white-space:nowrap; user-select:none; }
.brand-wordmark { color:var(--workspace-brand-color,#263c50); font-family:'Helvetica Neue',Helvetica,Arial,sans-serif; font-size:20px; font-weight:700; line-height:1; letter-spacing:-.4px; }
.brand-module { color:var(--workspace-module-color,#5b6068); font-weight:inherit; }
@media (max-width:768px) {
    .brand-wordmark { font-size:18px; letter-spacing:-.35px; }
}
</style>
