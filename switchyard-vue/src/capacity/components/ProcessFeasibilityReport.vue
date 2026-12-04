<script setup lang="ts">
import { computed } from 'vue'
import type { ProcessFeasibilityIssue, ProcessFeasibilityResult } from '../operationProcess'

const props = defineProps<{
    result: ProcessFeasibilityResult
    title?: string
    showParameterSet?: boolean
    ui: (zh: string, en: string) => string
    onLocate?: (issue: ProcessFeasibilityIssue) => void
}>()
const parameterSetLabel = computed(() => props.result.calculationParameterSetName?.trim() || props.result.calculationParameterSetID?.trim())

function categoryLabel(category: ProcessFeasibilityIssue['category']) {
    return {
        structure: props.ui('模板结构', 'Structure'),
        space: props.ui('空间', 'Space'),
        time: props.ui('时间', 'Time'),
        resource: props.ui('资源占用', 'Resources'),
        parameters: props.ui('计算参数', 'Parameters'),
    }[category]
}

function minutes(seconds: number) { return Number((seconds / 60).toFixed(4)) }
</script>

<template>
    <div class="feasibility-report">
        <el-alert :title="title || result.summary" :description="title ? result.summary : undefined"
            :type="result.status === 'feasible' ? 'success' : result.status === 'infeasible' ? 'error' : 'warning'" show-icon :closable="false" />
        <p v-if="showParameterSet && parameterSetLabel">{{ ui('检测使用的参数集', 'Parameter set used for this check') }} · {{ parameterSetLabel }}</p>
        <el-table v-if="result.issues.length" :data="result.issues" size="small" max-height="320">
            <el-table-column :label="ui('类别', 'Category')" width="90"><template #default="{ row }">{{ categoryLabel(row.category) }}</template></el-table-column>
            <el-table-column prop="message" :label="ui('检测详情', 'Details')" min-width="200" />
            <el-table-column v-if="onLocate" width="80"><template #default="{ row }">
                <el-button v-if="row.activityIDs.length || row.eventIDs.length" link type="primary" @click="onLocate(row)">{{ ui('定位', 'Locate') }}</el-button>
            </template></el-table-column>
        </el-table>
        <template v-if="result.status === 'feasible' && result.schedule.length">
            <p>{{ ui('以下是一组可行的进路与时间安排（相对模板起点，单位为分钟）。', 'One feasible set of routes and times (minutes from the template origin).') }}</p>
            <el-table :data="result.schedule" size="small" max-height="320">
                <el-table-column prop="name" :label="ui('活动', 'Activity')" min-width="100" />
                <el-table-column prop="routeName" :label="ui('进路', 'Route')" min-width="120" />
                <el-table-column :label="ui('开始', 'Start')" width="80"><template #default="{ row }">{{ minutes(row.startSeconds) }}</template></el-table-column>
                <el-table-column :label="ui('结束', 'End')" width="80"><template #default="{ row }">{{ minutes(row.endSeconds) }}</template></el-table-column>
            </el-table>
        </template>
    </div>
</template>

<style scoped>
.feasibility-report { display: grid; gap: 10px; min-width: 0; }
.feasibility-report > * { min-width: 0; }
.feasibility-report p { margin: 2px 0 0; color: var(--el-text-color-secondary); font-size: 13px; }
</style>
