<template>
    <details class="solver-parameters" data-testid="solver-parameters">
        <summary class="parameters-heading" :title="solverName"><span>{{ t('modelSolving.parameters.title') }}</span><span class="parameters-summary">{{ t('modelSolving.parameters.summary', { seconds: modelValue.timeLimitSeconds, threads: modelValue.threadCount }) }}</span></summary>
        <el-form size="small" label-position="top" :disabled="disabled" class="parameters-grid">
            <el-form-item :label="t('modelSolving.presets.fields.timeLimit')" for="solve-time-limit">
                <el-input-number id="solve-time-limit" :model-value="modelValue.timeLimitSeconds" :value-on-clear="modelValue.timeLimitSeconds" :min="1" :max="86400" :precision="0" controls-position="right" @change="commitNumber($event, value => update('timeLimitSeconds', value))" />
            </el-form-item>
            <el-form-item :label="t('modelSolving.presets.fields.threadCount')" for="solve-thread-count">
                <el-input-number id="solve-thread-count" :model-value="modelValue.threadCount" :value-on-clear="modelValue.threadCount" :min="1" :max="128" :precision="0" controls-position="right" @change="commitNumber($event, value => update('threadCount', value))" />
            </el-form-item>
            <el-form-item :label="t('modelSolving.presets.fields.objective')" for="solve-objective">
                <el-select id="solve-objective" :model-value="modelValue.objective" @update:model-value="update('objective', $event)">
                    <el-option value="min-end-time" :label="t('modelSolving.presets.objectives.minEndTime')" />
                    <el-option value="min-duration" :label="t('modelSolving.presets.objectives.minDuration')" />
                    <el-option value="min-start-and-end" :label="t('modelSolving.presets.objectives.minStartAndEnd')" />
                </el-select>
            </el-form-item>
            <el-form-item :label="t('modelSolving.presets.fields.leftTolerance')" for="solve-left-tolerance">
                <el-input-number id="solve-left-tolerance" :model-value="modelValue.leftShiftToleranceSeconds" :value-on-clear="modelValue.leftShiftToleranceSeconds" :min="0" :max="172800" :precision="0" controls-position="right" @change="commitNumber($event, value => update('leftShiftToleranceSeconds', value))" />
            </el-form-item>
            <el-form-item :label="t('modelSolving.presets.fields.rightTolerance')" for="solve-right-tolerance">
                <el-input-number id="solve-right-tolerance" :model-value="modelValue.rightShiftToleranceSeconds" :value-on-clear="modelValue.rightShiftToleranceSeconds" :min="0" :max="172800" :precision="0" controls-position="right" @change="commitNumber($event, value => update('rightShiftToleranceSeconds', value))" />
            </el-form-item>
        </el-form>
        <p class="parameters-hint">{{ t(disabled ? 'modelSolving.parameters.readOnly' : 'modelSolving.parameters.hint') }}</p>
    </details>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { commitNumber } from '@/utils/numberInput'
import { normalizeSolveSettings, type SolveSettings } from '../solveSettings'
const props = defineProps<{ modelValue: SolveSettings; solverName: string; disabled: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: SolveSettings] }>()
const { t } = useI18n()
function update(key: keyof SolveSettings, value: number | string | undefined) {
    if (props.disabled || value === undefined) return
    emit('update:modelValue', normalizeSolveSettings({ ...props.modelValue, [key]: value }))
}
</script>

<style scoped>
.solver-parameters { margin-top: 8px; border-top: 1px solid var(--el-border-color-lighter); }
.parameters-heading { display: flex; align-items: center; gap: 6px; min-height: 30px; color: var(--el-text-color-regular); font-size: 12px; cursor: pointer; list-style: none; }
.parameters-heading::-webkit-details-marker { display: none; }
.parameters-heading::before { content: '›'; font-size: 18px; line-height: 1; transition: transform .15s; }
.solver-parameters[open] .parameters-heading::before { transform: rotate(90deg); }
.parameters-heading:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
.parameters-summary { color: var(--el-text-color-secondary); margin-left: auto; font-size: 11px; }
.parameters-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 12px; padding-top: 4px; }
.parameters-grid :deep(.el-form-item) { margin-bottom: 8px; min-width: 0; }
.parameters-grid :deep(.el-form-item__label) { font-size: 12px; margin-bottom: 4px; line-height: 18px; }
.parameters-grid :deep(.el-input-number), .parameters-grid :deep(.el-select) { width: 100%; }
.parameters-grid :deep(.el-input__inner) { text-align: left; }
.parameters-hint { color: var(--el-text-color-secondary); font-size: 11px; margin: 0 0 6px; line-height: 1.5; }
@media (max-width: 1100px) { .parameters-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 760px) { .parameters-grid { grid-template-columns: 1fr; } }
</style>
