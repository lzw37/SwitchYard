<template>
    <div class="hump-instance-manager">
        <div v-if="currentInstance" class="current-instance-banner">
            <div class="current-instance-copy"><span>{{ t('humpMain.instances.current') }}</span><strong>{{ currentInstance.name }}</strong><span>{{ currentInstance.id }}</span></div>
            <el-button type="warning" :disabled="busy" @click="emit('unload')">{{ t('humpMain.instances.leave') }}</el-button>
        </div>
        <el-alert v-else :title="t('humpMain.instances.noInstance')" :description="t('humpMain.instances.loadHint')" type="warning" :closable="false" show-icon />
        <el-alert v-if="unavailable" :title="t('humpMain.instances.unavailableHint')" type="warning" :closable="false" show-icon />
        <div class="instance-page" :style="{ '--instance-list-width': `${listWidth}px` }">
            <section class="instance-list">
                <div class="panel-header">
                    <h3>{{ t('humpMain.instances.list') }}</h3>
                    <div class="header-actions">
                        <el-button size="small" :icon="Refresh" :loading="parentLoading" :disabled="busy" @click="emit('refresh')">{{ t('humpInstance.buttons.refresh') }}</el-button>
                        <el-button size="small" type="primary" :icon="Plus" :disabled="busy" @click="openCreate">{{ t('humpInstance.buttons.create') }}</el-button>
                    </div>
                </div>
                <el-input v-model="filter" :placeholder="t('humpMain.instances.search')" :aria-label="t('humpMain.instances.search')" clearable :prefix-icon="Search" />
                <el-table :data="pagedInstances" class="instance-table" height="100%" v-loading="parentLoading" highlight-current-row row-key="id" :current-row-key="selectedId" @row-click="selectRow">
                    <el-table-column prop="id" label="ID" width="180" show-overflow-tooltip />
                    <el-table-column prop="name" :label="t('humpInstance.columns.name')" min-width="140" show-overflow-tooltip />
                    <el-table-column prop="owner" :label="t('humpInstance.columns.owner')" min-width="140" show-overflow-tooltip>
                        <template #default="{ row }">{{ ownerLabel(row) }}</template>
                    </el-table-column>
                    <el-table-column :label="t('humpInstance.columns.isActive')" width="90">
                        <template #default="{ row }"><el-tag :type="row.isActive === 1 ? 'success' : 'info'" size="small">{{ t(row.isActive === 1 ? 'humpInstance.status.active' : 'humpInstance.status.inactive') }}</el-tag></template>
                    </el-table-column>
                    <el-table-column :label="t('humpInstance.columns.actions')" width="100" fixed="right">
                        <template #default="{ row }"><el-button type="primary" size="small" :disabled="row.isActive !== 1 || parentLoading || busy" @click.stop="loadInstance(row)">{{ t('humpMain.instances.load') }}</el-button></template>
                    </el-table-column>
                </el-table>
                <div class="table-footer">
                    <el-pagination background v-model:current-page="pagination.pageNumber" v-model:page-size="pagination.pageSize" :page-sizes="pageSizes"
                        :total="filteredInstances.length" :pager-count="5" layout="total, sizes, prev, pager, next" small />
                </div>
            </section>

            <PaneDivider v-model="listWidth" class="instance-divider" :min="380" :max="Math.max(380, viewportWidth - 420)" :reset-value="720" />

            <section class="instance-detail">
                <div class="panel-header">
                    <h3>{{ t('humpMain.instances.details') }}</h3>
                    <div v-if="selectedInstance" class="header-actions">
                        <el-button size="small" type="success" :icon="CopyDocument" :disabled="busy || parentLoading" @click="openCopy(selectedInstance)">{{ t('humpInstance.buttons.copy') }}</el-button>
                        <el-button size="small" :icon="Edit" :disabled="busy || parentLoading" @click="openEdit(selectedInstance)">{{ t('humpInstance.buttons.edit') }}</el-button>
                        <el-button v-if="canDeleteInstance(selectedInstance)" size="small" type="danger" :icon="Delete" :disabled="busy || parentLoading" @click="confirmDelete(selectedInstance)">{{ t('humpInstance.buttons.delete') }}</el-button>
                    </div>
                </div>
                <el-descriptions v-if="selectedInstance" :column="1" border>
                    <el-descriptions-item label="ID">{{ selectedInstance.id }}</el-descriptions-item>
                    <el-descriptions-item :label="t('humpInstance.columns.name')">{{ selectedInstance.name }}</el-descriptions-item>
                    <el-descriptions-item :label="t('humpInstance.columns.createdDate')">{{ formatDate(selectedInstance.createdDate) }}</el-descriptions-item>
                    <el-descriptions-item :label="t('humpInstance.columns.isActive')"><el-tag :type="selectedInstance.isActive === 1 ? 'success' : 'info'">{{ t(selectedInstance.isActive === 1 ? 'humpInstance.status.active' : 'humpInstance.status.inactive') }}</el-tag></el-descriptions-item>
                </el-descriptions>
                <ProjectAccessEditor v-if="selectedInstance" :project="selectedAccess" :api="accessApi" :disabled="saving || copying || deleting || parentLoading" :before-owner-change="beforeOwnerChange" @busy="accessBusy = $event" @owner-changed="handleOwnerChanged" />
                <el-empty v-else :description="t('humpMain.instances.selectDetails')" />
            </section>
        </div>

        <el-dialog
            :title="dialogMode === 'create' ? t('humpInstance.dialogs.createTitle') : t('humpInstance.dialogs.editTitle')"
            v-model="dialogVisible"
            width="500px"
            :close-on-click-modal="false"
            :close-on-press-escape="!saving"
            :show-close="!saving"
            append-to-body
        >
            <el-form ref="formRef" :model="formData" :rules="rules" label-width="120px">
                <el-form-item :label="t('humpInstance.columns.name')" prop="name">
                    <el-input v-model="formData.name" :placeholder="t('humpInstance.placeholder.name')" />
                </el-form-item>
                <el-form-item :label="t('humpInstance.columns.isActive')" prop="isActive">
                    <el-switch
                        v-model="formData.isActive"
                        :active-value="1"
                        :inactive-value="0"
                        :active-text="t('humpInstance.status.active')"
                        :inactive-text="t('humpInstance.status.inactive')"
                    />
                </el-form-item>
            </el-form>
            <template #footer>
                <el-button :disabled="saving" @click="dialogVisible = false">
                    {{ t('humpInstance.buttons.cancel') }}
                </el-button>
                <el-button type="primary" :loading="saving" @click="handleSubmit">
                    {{ t('humpInstance.buttons.save') }}
                </el-button>
            </template>
        </el-dialog>

        <el-dialog
            :title="tr('humpInstanceManagement.dialogs.copyTitle', '复制驼峰实例', 'Copy Hump Instance')"
            v-model="copyDialogVisible"
            width="500px"
            :close-on-click-modal="false"
            :close-on-press-escape="!copying"
            :show-close="!copying"
            append-to-body
        >
            <el-form ref="copyFormRef" :model="copyForm" :rules="copyRules" label-width="120px">
                <el-form-item :label="tr('humpInstanceManagement.copy.source', '原实例', 'Source Instance')">
                    <el-input :model-value="copySourceLabel" disabled />
                </el-form-item>
                <el-form-item
                    :label="tr('humpInstanceManagement.copy.newName', '新实例名称', 'New Instance Name')"
                    prop="newInstanceName"
                >
                    <el-input
                        v-model="copyForm.newInstanceName"
                        :placeholder="
                            tr(
                                'humpInstanceManagement.placeholder.newName',
                                '请输入新实例名称',
                                'Please enter a new instance name',
                            )
                        "
                    />
                </el-form-item>
                <el-alert
                    class="copy-hint"
                    :title="
                        tr(
                            'humpInstanceManagement.copy.generatedIdHint',
                            '新实例编号将由系统自动生成',
                            'The new instance ID will be generated automatically',
                        )
                    "
                    type="info"
                    :closable="false"
                    show-icon
                />
            </el-form>
            <template #footer>
                <el-button :disabled="copying" @click="copyDialogVisible = false">
                    {{ t('humpInstance.buttons.cancel') }}
                </el-button>
                <el-button type="primary" :loading="copying" @click="handleCopy">
                    {{ tr('humpInstance.buttons.copy', '复制', 'Copy') }}
                </el-button>
            </template>
        </el-dialog>
    </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { CopyDocument, Delete, Edit, Plus, Refresh, Search } from '@element-plus/icons-vue'
import PaneDivider from '@/components/ui/PaneDivider.vue'
import { useViewportSize } from '@/components/ui/useViewportSize'
import axios from '@/utils/axios'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useI18n } from 'vue-i18n'
import type { FormInstance, FormRules } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import { DEFAULT_PAGE_SIZES } from '@/types/pagination'
import { getHumpMissingReferenceMessage } from '@/utils/humpMissingReference'
import ProjectAccessEditor from '@/components/projects/ProjectAccessEditor.vue'
import { accessTarget, createProjectAccessApi, userLabel } from '@/components/projects/projectAccess'
import type { ProjectOwnerUpdate } from '@/components/projects/projectAccess'

interface HumpInstance {
    id: string
    name: string
    owner: string
    ownerDisplayName?: string | null
    canManage?: boolean
    canDelete?: boolean
    createdDate: string
    isActive: number
}

const props = withDefaults(defineProps<{
    instances?: HumpInstance[]
    currentInstance?: HumpInstance | null
    parentLoading?: boolean
    unavailable?: boolean
    beforeProjectUnavailable?: (id: string) => boolean | Promise<boolean>
}>(), { instances: () => [], currentInstance: null, parentLoading: false, unavailable: false })
const emit = defineEmits<{
    refresh: []
    load: [id: string]
    unload: []
    instancesChanged: [confirmedProjectId?: string, updatedProject?: HumpInstance]
    deleted: [id: string]
}>()

const { t, te, locale } = useI18n()
const authStore = useAuthStore()
authStore.hydrateFromStorage()

const filter = ref('')
const selectedId = ref('')
const listWidth = ref(720)
const { width: viewportWidth } = useViewportSize()
const selectedInstance = computed(() => props.instances.find(item => item.id === selectedId.value) || null)
const filteredInstances = computed(() => {
    const query = filter.value.trim().toLowerCase()
    return query ? props.instances.filter(item => [item.id, item.name, item.owner, item.ownerDisplayName].some(value => (value || '').toLowerCase().includes(query))) : props.instances
})
const ownerLabel = (instance: HumpInstance) => userLabel(instance.owner || '', instance.ownerDisplayName)
const selectedAccess = computed(() => accessTarget(selectedInstance.value, authStore))
const accessApi = createProjectAccessApi(axios, 'Hump')
const accessBusy = ref(false)
let confirmedOwnerProject = ''
const saving = ref(false)
const copying = ref(false)
const deleting = ref(false)
const busy = computed(() => saving.value || copying.value || deleting.value || accessBusy.value)
const dialogVisible = ref(false)
const copyDialogVisible = ref(false)
const dialogMode = ref<'create' | 'edit'>('create')
const formRef = ref<FormInstance>()
const copyFormRef = ref<FormInstance>()
const copySourceLabel = ref('')
const pageSizes = [...DEFAULT_PAGE_SIZES]
const pagination = reactive({
    pageNumber: 1,
    pageSize: 10,
})

const formData = reactive<HumpInstance>({
    id: '',
    name: '',
    owner: '',
    createdDate: '',
    isActive: 1,
})

const copyForm = reactive({
    sourceInstanceID: '',
    newInstanceName: '',
    owner: '',
})

const isZhLocale = computed(() => locale.value.toLowerCase().startsWith('zh'))

const interpolateText = (text: string, params?: Record<string, string | number>) => {
    if (!params) return text

    return Object.entries(params).reduce((result, [key, value]) => {
        return result.split(`{${key}}`).join(String(value))
    }, text)
}

const tr = (
    key: string,
    zhFallback: string,
    enFallback: string,
    params?: Record<string, string | number>,
) => {
    const currentLocale = locale.value
    if (te(key, currentLocale)) {
        return params ? t(key, params) : t(key)
    }

    return interpolateText(isZhLocale.value ? zhFallback : enFallback, params)
}

const rules = reactive<FormRules>({
    name: [
        { required: true, message: t('humpInstance.validation.nameRequired'), trigger: 'blur' },
        { min: 2, max: 100, message: t('humpInstance.validation.nameLength'), trigger: 'blur' },
    ],
})

const copyRules = reactive<FormRules>({
    newInstanceName: [
        { required: true, message: t('humpInstance.validation.nameRequired'), trigger: 'blur' },
        { min: 2, max: 100, message: t('humpInstance.validation.nameLength'), trigger: 'blur' },
    ],
})

const pagedInstances = computed(() => filteredInstances.value.slice((pagination.pageNumber - 1) * pagination.pageSize, pagination.pageNumber * pagination.pageSize))
watch([filter, () => pagination.pageSize], () => { pagination.pageNumber = 1 })
watch(() => props.instances, rows => {
    if (!rows.some(item => item.id === selectedId.value)) {
        selectedId.value = rows.find(item => item.id === props.currentInstance?.id)?.id || rows[0]?.id || ''
    }
}, { immediate: true })
watch(() => filteredInstances.value.length, count => {
    pagination.pageNumber = Math.min(pagination.pageNumber, Math.max(1, Math.ceil(count / pagination.pageSize)))
})

function selectRow(row: HumpInstance) { selectedId.value = row.id || '' }
function canDeleteInstance(row?: HumpInstance | null) { return accessTarget(row, authStore)?.canDelete === true }
async function beforeOwnerChange(id: string, username: string) {
    const project = props.instances.find(item => item.id === id)
    confirmedOwnerProject = ''
    if (props.currentInstance?.id !== id || authStore.isAdmin || username === project?.owner) return true
    if (!props.beforeProjectUnavailable || !await props.beforeProjectUnavailable(id)) return false
    confirmedOwnerProject = id
    return true
}
function handleOwnerChanged(update: ProjectOwnerUpdate) {
    emit('instancesChanged', confirmedOwnerProject === update.project.id ? confirmedOwnerProject : undefined, update.data as HumpInstance)
    confirmedOwnerProject = ''
}
function loadInstance(row: HumpInstance) {
    if (!row.id || row.isActive !== 1 || busy.value || props.parentLoading) return
    selectedId.value = row.id
    emit('load', row.id)
}

const openCreate = () => {
    dialogMode.value = 'create'
    Object.assign(formData, {
        id: '',
        name: '',
        owner: authStore.username.trim(),
        createdDate: '',
        isActive: 1,
    })
    dialogVisible.value = true
    formRef.value?.clearValidate()
}

const openEdit = (row: HumpInstance) => {
    dialogMode.value = 'edit'
    Object.assign(formData, {
        id: row.id,
        name: row.name,
        owner: row.owner,
        createdDate: row.createdDate,
        isActive: row.isActive,
    })
    dialogVisible.value = true
    formRef.value?.clearValidate()
}

const openCopy = (row: HumpInstance) => {
    copyForm.sourceInstanceID = row.id || ''
    copyForm.newInstanceName = tr(
        'humpInstanceManagement.copy.defaultName',
        '{name}副本',
        '{name} Copy',
        { name: row.name },
    )
    copyForm.owner = row.owner || authStore.username.trim()
    copySourceLabel.value = `${row.name} (${row.id})`
    copyDialogVisible.value = true
    copyFormRef.value?.clearValidate()
}

const handleSubmit = async () => {
    if (!formRef.value || busy.value) return

    try {
        await formRef.value.validate()
    } catch {
        return
    }

    saving.value = true
    try {
        if (dialogMode.value === 'create') {
            await createInstance()
        } else {
            await editInstance()
        }
    } finally {
        saving.value = false
    }
}

const handleCopy = async () => {
    if (!copyFormRef.value || busy.value) return

    try {
        await copyFormRef.value.validate()
    } catch {
        return
    }

    copying.value = true
    try {
        const response = await axios.post<HumpInstance>('/Hump/CopyHumpInstance', {
            sourceInstanceID: copyForm.sourceInstanceID,
            newInstanceName: copyForm.newInstanceName.trim(),
            owner: copyForm.owner || authStore.username.trim(),
        }, { timeout: 0 })

        pagination.pageNumber = 1
        filter.value = ''
        selectedId.value = response.data.id || ''
        ElMessage.success(
            tr(
                'humpInstanceManagement.messages.copySuccess',
                '实例复制成功，新实例编号：{id}',
                'Instance copied successfully. New ID: {id}',
                { id: response.data?.id || '-' },
            ),
        )
        copyDialogVisible.value = false
        emit('instancesChanged')
    } catch (error: any) {
        console.error('Failed to copy instance:', error)
        ElMessage.error(getHumpMissingReferenceMessage(error, 'humpInstanceManagement.messages.copyError'))
    } finally {
        copying.value = false
    }
}

const createInstance = async () => {
    try {
        const response = await axios.post<HumpInstance>('/Hump/CreateInstance', {
            name: formData.name.trim(),
            owner: formData.owner || authStore.username.trim(),
            isActive: formData.isActive,
        })
        pagination.pageNumber = 1
        filter.value = ''
        selectedId.value = response.data.id || ''
        ElMessage.success(t('humpInstance.messages.createSuccess'))
        dialogVisible.value = false
        emit('instancesChanged')
    } catch (error: any) {
        console.error('Failed to create instance:', error)
        ElMessage.error(t('humpInstance.messages.createError'))
    }
}

const editInstance = async () => {
    try {
        await axios.put('/Hump/EditInstance', {
            id: formData.id,
            name: formData.name.trim(),
            isActive: formData.isActive,
        })
        ElMessage.success(t('humpInstance.messages.editSuccess'))
        dialogVisible.value = false
        emit('instancesChanged')
    } catch (error: any) {
        console.error('Failed to edit instance:', error)
        ElMessage.error(t('humpInstance.messages.editError'))
    }
}

const confirmDelete = (row: HumpInstance) => {
    if (busy.value || props.parentLoading || !canDeleteInstance(props.instances.find(item => item.id === row.id))) return
    ElMessageBox.confirm(
        t('humpInstance.messages.deleteConfirm', { name: row.name }),
        t('humpInstance.dialogs.deleteTitle'),
        {
            confirmButtonText: t('humpInstance.buttons.confirm'),
            cancelButtonText: t('humpInstance.buttons.cancel'),
            type: 'warning',
        },
    )
        .then(() => {
            if (!row.id) return
            void deleteInstance(row.id)
        })
        .catch(() => {
            return
        })
}

const deleteInstance = async (id: string) => {
    if (busy.value || props.parentLoading || !canDeleteInstance(props.instances.find(item => item.id === id))) return
    deleting.value = true
    try {
        if (props.beforeProjectUnavailable && !await props.beforeProjectUnavailable(id)) return
        if (!canDeleteInstance(props.instances.find(item => item.id === id))) return
        await axios.delete('/Hump/DeleteInstance', {
            params: { id }, timeout: 0,
        })
        ElMessage.success(t('humpInstance.messages.deleteSuccess'))
        emit('deleted', id)
        emit('instancesChanged')
    } catch (error: any) {
        console.error('Failed to delete instance:', error)
        ElMessage.error(t('humpInstance.messages.deleteError'))
    } finally {
        deleting.value = false
    }
}

const formatDate = (dateString?: string) => {
    if (!dateString) return ''
    const date = new Date(dateString)
    return Number.isNaN(date.getTime()) ? dateString : date.toLocaleString()
}

</script>

<style scoped>
.hump-instance-manager { display:flex; flex:1; flex-direction:column; gap:14px; width:100%; height:100%; min-height:0; overflow:hidden; }
.current-instance-banner { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:12px 16px; border:1px solid #d9ecff; border-radius:8px; background:#ecf5ff; }
.current-instance-copy { display:flex; align-items:baseline; flex-wrap:wrap; gap:8px 12px; min-width:0; overflow-wrap:anywhere; }
.current-instance-copy > span { color:#909399; font-size:12px; }
.current-instance-copy strong { color:#303133; font-weight:600; }
.instance-page { display:flex; flex:1; min-width:0; min-height:0; overflow:hidden; }
.instance-list { display:flex; flex:0 0 min(var(--instance-list-width), calc(100% - 320px)); flex-direction:column; gap:12px; min-width:380px; min-height:0; padding:4px 8px 4px 0; }
.panel-header { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; }
.panel-header h3 { margin:0; color:#303133; font-size:14px; font-weight:600; }
.header-actions { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.header-actions > .el-button + .el-button { margin-left:0; }
.instance-table { flex:1; min-height:180px; }
.table-footer { overflow-x:auto; padding:2px 0; }
.instance-detail { display:flex; flex:1; flex-direction:column; gap:16px; min-width:300px; padding:4px 0 4px 12px; overflow:auto; }
.instance-detail :deep(.el-descriptions__content) { overflow-wrap:anywhere; }
.copy-hint { margin-top:8px; }
@media (max-width:900px) {
    .hump-instance-manager { overflow:auto; }
    .instance-page { flex:none; flex-direction:column; overflow:visible; gap:20px; }
    .instance-list { flex:none; width:100%; height:440px; min-width:0; padding:4px 0; }
    .instance-divider { display:none; }
    .instance-detail { flex:none; min-width:0; padding:4px 0; overflow:visible; }
}
</style>
