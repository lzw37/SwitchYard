<template>
    <div class="capacity-instance-manager">
        <div v-if="currentInstance" class="current-project-banner">
            <div class="current-project-copy"><span>{{ t('capacityProjects.current') }}</span><strong>{{ currentInstance.name }}</strong><span class="project-id">{{ currentInstance.id }}</span></div>
            <ActionButton variant="text" type="warning" :disabled="busy" @click="emit('unload')" :label="t('capacityProjects.leave')" />
        </div>
        <el-alert v-else :title="t('capacityProjects.noProject')" :description="t('capacityProjects.loadHint')" type="warning" :closable="false" show-icon />
        <el-alert v-if="unavailable" :title="t('capacityProjects.unavailableHint')" type="warning" :closable="false" show-icon />

        <div class="project-page" :style="{ '--project-list-width': `${listWidth}px` }">
            <section class="project-list">
                <div class="panel-header">
                    <h3>{{ t('capacityProjects.list') }}</h3>
                    <div class="header-actions">
                        <ActionButton variant="icon-text" :loading="loading" :disabled="busy" @click="emit('refresh')" :icon="Refresh" :label="t('capacityInstance.buttons.refresh')" />
                        <ActionButton variant="icon-text" :disabled="busy || loading" @click="openImport" :icon="Upload" :label="t('capacityProjects.archive.import')" />
                        <ActionButton variant="icon-text" type="primary" :disabled="busy" @click="openCreate" :icon="Plus" :label="t('capacityInstance.buttons.create')" />
                    </div>
                </div>
                <el-input v-model="filter" :placeholder="t('capacityProjects.search')" :aria-label="t('capacityProjects.search')" clearable :prefix-icon="Search" />
                <el-table :data="pagedInstances" class="project-table" height="100%" v-loading="loading" highlight-current-row row-key="id" :current-row-key="selectedId" @row-click="selectRow">
                    <el-table-column prop="id" label="ID" width="180" show-overflow-tooltip />
                    <el-table-column prop="name" :label="t('capacityInstance.columns.name')" min-width="140" show-overflow-tooltip />
                    <el-table-column prop="owner" :label="t('capacityInstance.columns.owner')" min-width="110" show-overflow-tooltip />
                    <el-table-column :label="t('capacityInstance.columns.isActive')" width="90">
                        <template #default="{ row }"><el-tag :type="row.isActive === 1 ? 'success' : 'info'" size="small">{{ t(row.isActive === 1 ? 'capacityInstance.status.active' : 'capacityInstance.status.inactive') }}</el-tag></template>
                    </el-table-column>
                    <el-table-column :label="t('capacityInstance.columns.actions')" width="100" fixed="right">
                        <template #default="{ row }">
                            <el-button type="primary" size="small" :disabled="row.isActive !== 1 || busy || loading" @click.stop="loadProject(row)">{{ t('capacityProjects.load') }}</el-button>
                        </template>
                    </el-table-column>
                </el-table>
                <div class="table-footer">
                    <el-pagination background v-model:current-page="pagination.pageNumber" v-model:page-size="pagination.pageSize" :page-sizes="pageSizes"
                        :total="filteredInstances.length" :pager-count="5" layout="total, sizes, prev, pager, next" small />
                </div>
            </section>

            <PaneDivider v-model="listWidth" class="project-divider" :min="380" :max="Math.max(380, viewportWidth - 420)" :reset-value="720" />

            <section class="project-detail">
                <div class="panel-header">
                    <h3>{{ t('capacityProjects.details') }}</h3>
                    <div v-if="selectedProject" class="header-actions">
                        <ActionButton variant="icon-text" :loading="exporting" :disabled="busy || loading" @click="exportProject(selectedProject)" :icon="Download" :label="t('capacityProjects.archive.export')" />
                        <ActionButton variant="icon-text" :disabled="busy || loading" type="success" @click="openCopy(selectedProject)" :icon="CopyDocument" :label="t('capacityInstance.buttons.copy')" />
                        <ActionButton variant="icon-text" :disabled="busy || loading" @click="openEdit(selectedProject)" :icon="Edit" :label="t('capacityInstance.buttons.edit')" />
                        <ActionButton variant="icon-text" :disabled="busy || loading" type="danger" @click="confirmDelete(selectedProject)" :icon="Delete" :label="t('capacityInstance.buttons.delete')" />
                    </div>
                </div>
                <el-descriptions v-if="selectedProject" :column="1" border>
                    <el-descriptions-item label="ID">{{ selectedProject.id }}</el-descriptions-item>
                    <el-descriptions-item :label="t('capacityInstance.columns.name')">{{ selectedProject.name }}</el-descriptions-item>
                    <el-descriptions-item :label="t('capacityInstance.columns.owner')">{{ selectedProject.owner }}</el-descriptions-item>
                    <el-descriptions-item :label="t('capacityInstance.columns.createdDate')">{{ formatDate(selectedProject.createdDate) }}</el-descriptions-item>
                    <el-descriptions-item :label="t('capacityInstance.columns.isActive')"><el-tag :type="selectedProject.isActive === 1 ? 'success' : 'info'">{{ t(selectedProject.isActive === 1 ? 'capacityInstance.status.active' : 'capacityInstance.status.inactive') }}</el-tag></el-descriptions-item>
                </el-descriptions>
                <el-empty v-else :description="t('capacityProjects.selectDetails')" />
                <p v-if="selectedProject" class="archive-hint">{{ t('capacityProjects.archive.exportHint') }}</p>
            </section>
        </div>

        <el-dialog
            :title="
                dialogMode === 'create'
                    ? t('capacityInstance.dialogs.createTitle')
                    : t('capacityInstance.dialogs.editTitle')
            "
            v-model="dialogVisible"
            width="500px"
            :close-on-click-modal="false"
            :close-on-press-escape="!saving"
            :show-close="!saving"
            append-to-body
        >
            <el-form ref="formRef" :model="formData" :rules="rules" label-width="120px">
                <el-form-item :label="t('capacityInstance.columns.name')" prop="name">
                    <el-input v-model="formData.name" :placeholder="t('capacityInstance.placeholder.name')" />
                </el-form-item>
                <el-form-item v-if="dialogMode === 'edit'" :label="t('capacityInstance.columns.owner')" prop="owner">
                    <el-input v-model="formData.owner" :placeholder="t('capacityInstanceManagement.placeholder.owner')" />
                    <div class="owner-hint">{{ t('capacityInstanceManagement.ownerHint') }}</div>
                </el-form-item>
                <el-form-item :label="t('capacityInstance.columns.isActive')" prop="isActive">
                    <el-switch
                        v-model="formData.isActive"
                        :active-value="1"
                        :inactive-value="0"
                        :active-text="t('capacityInstance.status.active')"
                        :inactive-text="t('capacityInstance.status.inactive')"
                    />
                </el-form-item>
            </el-form>
            <template #footer>
                <ActionButton variant="text" :disabled="saving" @click="dialogVisible = false" :icon="Close" :label="t('capacityInstance.buttons.cancel')" />
                <ActionButton variant="text" type="primary" :loading="saving" @click="handleSubmit" :icon="Check" :label="t('capacityInstance.buttons.save')" />
            </template>
        </el-dialog>

        <el-dialog
            :title="t('capacityInstanceManagement.dialogs.copyTitle')"
            v-model="copyDialogVisible"
            width="500px"
            :close-on-click-modal="false"
            :close-on-press-escape="!copying"
            :show-close="!copying"
            append-to-body
        >
            <el-form ref="copyFormRef" :model="copyForm" :rules="copyRules" label-width="120px">
                <el-form-item :label="t('capacityInstanceManagement.copy.source')">
                    <el-input :model-value="copySourceLabel" disabled />
                </el-form-item>
                <el-form-item :label="t('capacityInstanceManagement.copy.newName')" prop="newInstanceName">
                    <el-input
                        v-model="copyForm.newInstanceName"
                        :placeholder="t('capacityInstanceManagement.placeholder.newName')"
                    />
                </el-form-item>
                <el-alert
                    class="copy-hint"
                    :title="t('capacityInstanceManagement.copy.generatedIdHint')"
                    type="info"
                    :closable="false"
                    show-icon
                />
            </el-form>
            <template #footer>
                <ActionButton variant="text" :disabled="copying" @click="copyDialogVisible = false" :icon="Close" :label="t('capacityInstance.buttons.cancel')" />
                <ActionButton variant="text" type="primary" :loading="copying" @click="handleCopy" :icon="CopyDocument" :label="t('capacityInstance.buttons.copy')" />
            </template>
        </el-dialog>

        <el-dialog
            v-model="importDialogVisible"
            :title="t('capacityProjects.archive.importTitle')"
            width="560px"
            :close-on-click-modal="false"
            :close-on-press-escape="!importing"
            :show-close="!importing"
            append-to-body
        >
            <el-form ref="importFormRef" :model="importForm" :rules="importRules" label-width="120px">
                <el-form-item :label="t('capacityProjects.archive.file')">
                    <div class="archive-file-picker">
                        <input ref="archiveFileInput" type="file" accept=".capacity" hidden :disabled="importing" @change="selectArchiveFile" />
                        <ActionButton variant="icon-text" :disabled="importing" :icon="Upload" :label="t('capacityProjects.archive.chooseFile')" @click="archiveFileInput?.click()" />
                        <span class="archive-file-name">{{ archiveFile?.name || t('capacityProjects.archive.noFile') }}</span>
                    </div>
                </el-form-item>
                <el-form-item :label="t('capacityProjects.archive.name')" prop="name">
                    <el-input v-model="importForm.name" :disabled="importing" maxlength="100" :placeholder="t('capacityProjects.archive.namePlaceholder')" />
                </el-form-item>
                <el-alert :title="t('capacityProjects.archive.importHint')" type="info" :closable="false" show-icon />
                <div v-if="importing" class="archive-progress" role="status" aria-live="polite">
                    <el-progress :percentage="importProgress" :indeterminate="importProgress === 100" />
                    <span>{{ t(importProgress === 100 ? 'capacityProjects.archive.restoring' : 'capacityProjects.archive.uploading') }}</span>
                </div>
                <el-alert v-if="importError" class="archive-error" :title="importError" type="error" :closable="false" show-icon />
            </el-form>
            <template #footer>
                <ActionButton variant="text" :disabled="importing" @click="importDialogVisible = false" :icon="Close" :label="t('capacityInstance.buttons.cancel')" />
                <ActionButton variant="text" type="primary" :disabled="!archiveFile" :loading="importing" @click="importProject" :icon="Upload" :label="t('capacityProjects.archive.import')" />
            </template>
        </el-dialog>
    </div>
</template>

<script setup lang="ts">
import ActionButton from '@/components/ui/ActionButton.vue'
import { Check, Close, CopyDocument, Delete, Download, Edit, Plus, Refresh, Search, Upload } from '@element-plus/icons-vue'
import { computed, reactive, ref, watch } from 'vue'
import PaneDivider from '@/components/ui/PaneDivider.vue'
import { useViewportSize } from '@/components/ui/useViewportSize'
import axios from '@/utils/axios'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useI18n } from 'vue-i18n'
import type { FormInstance, FormRules } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import { DEFAULT_PAGE_SIZES } from '@/types/pagination'
import type { CapacityInstance } from './capacityProjects'

const props = defineProps<{
    instances: CapacityInstance[]
    currentInstance: CapacityInstance | null
    loading: boolean
    unavailable: boolean
    beforeProjectUnavailable?: (id: string) => boolean | Promise<boolean>
}>()
const emit = defineEmits<{
    instancesChanged: [confirmedProjectId?: string]
    refresh: []
    load: [instance: CapacityInstance]
    unload: []
    deleted: [id: string]
}>()

const { t } = useI18n()
const authStore = useAuthStore()
authStore.hydrateFromStorage()

const saving = ref(false)
const copying = ref(false)
const deleting = ref(false)
const exporting = ref(false)
const importing = ref(false)
const busy = computed(() => saving.value || copying.value || deleting.value || exporting.value || importing.value)
const filter = ref('')
const selectedId = ref('')
const listWidth = ref(720)
const { width: viewportWidth } = useViewportSize()
const selectedProject = computed(() => props.instances.find(item => item.id === selectedId.value) || null)
const filteredInstances = computed(() => {
    const query = filter.value.trim().toLowerCase()
    return query ? props.instances.filter(item => [item.id, item.name, item.owner].some(value => (value || '').toLowerCase().includes(query))) : props.instances
})
const dialogVisible = ref(false)
const copyDialogVisible = ref(false)
const importDialogVisible = ref(false)
const archiveFileInput = ref<HTMLInputElement>()
const archiveFile = ref<File | null>(null)
const importFormRef = ref<FormInstance>()
const importForm = reactive({ name: '' })
const importProgress = ref(0)
const importError = ref('')
const dialogMode = ref<'create' | 'edit'>('create')
const formRef = ref<FormInstance>()
const copyFormRef = ref<FormInstance>()
const copySourceLabel = ref('')
const pageSizes = [...DEFAULT_PAGE_SIZES]
const pagination = reactive({
    pageNumber: 1,
    pageSize: 10,
})

const formData = reactive<CapacityInstance>({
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

const rules = reactive<FormRules>({
    name: [
        { required: true, message: t('capacityInstance.validation.nameRequired'), trigger: 'blur' },
        { min: 2, max: 100, message: t('capacityInstance.validation.nameLength'), trigger: 'blur' },
    ],
    owner: [{ required: true, whitespace: true, message: t('capacityInstanceManagement.validation.ownerRequired'), trigger: 'blur' }],
})

const copyRules = reactive<FormRules>({
    newInstanceName: [
        { required: true, message: t('capacityInstance.validation.nameRequired'), trigger: 'blur' },
        { min: 2, max: 100, message: t('capacityInstance.validation.nameLength'), trigger: 'blur' },
    ],
})

const importRules: FormRules = {
    name: [{ validator: (_rule, value: string, callback) => {
        const length = value.trim().length
        callback(length > 0 && (length < 2 || length > 100) ? new Error(t('capacityInstance.validation.nameLength')) : undefined)
    }, trigger: 'blur' }],
}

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

function selectRow(row: CapacityInstance) { selectedId.value = row.id }
function loadProject(row: CapacityInstance) {
    if (row.isActive !== 1 || busy.value || props.loading) return
    selectedId.value = row.id
    emit('load', row)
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

const openEdit = (row: CapacityInstance) => {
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

const openCopy = (row: CapacityInstance) => {
    copyForm.sourceInstanceID = row.id || ''
    copyForm.newInstanceName = t('capacityInstanceManagement.copy.defaultName', { name: row.name })
    copyForm.owner = row.owner || authStore.username.trim()
    copySourceLabel.value = `${row.name} (${row.id})`
    copyDialogVisible.value = true
    copyFormRef.value?.clearValidate()
}

const handleSubmit = async () => {
    if (!formRef.value || saving.value) return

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
    if (!copyFormRef.value || copying.value) return

    try {
        await copyFormRef.value.validate()
    } catch {
        return
    }

    copying.value = true
    try {
        const response = await axios.post<CapacityInstance>('/Capacity/CopyCapacityInstance', {
            sourceInstanceID: copyForm.sourceInstanceID,
            newInstanceName: copyForm.newInstanceName.trim(),
            owner: copyForm.owner || authStore.username.trim(),
        }, { timeout: 0 }) // Full copies can include large saved traction curves; await the transaction result.

        pagination.pageNumber = 1
        filter.value = ''
        selectedId.value = response.data.id
        ElMessage.success(t('capacityInstanceManagement.messages.copySuccess', { id: response.data?.id || '-' }))
        copyDialogVisible.value = false
        emit('instancesChanged')
    } catch (error: any) {
        console.error('Failed to copy capacity instance:', error)
        ElMessage.error(t('capacityInstanceManagement.messages.copyError'))
    } finally {
        copying.value = false
    }
}

const openImport = () => {
    if (busy.value || props.loading) return
    archiveFile.value = null
    if (archiveFileInput.value) archiveFileInput.value.value = ''
    importForm.name = ''
    importProgress.value = 0
    importError.value = ''
    importFormRef.value?.clearValidate()
    importDialogVisible.value = true
}

const selectArchiveFile = (event: Event) => {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0] || null
    archiveFile.value = file
    importError.value = ''
    if (file && (file.size === 0 || !file.name.toLowerCase().endsWith('.capacity'))) {
        archiveFile.value = null
        importError.value = t('capacityProjects.archive.invalidFile')
    } else if (file && file.size > 100 * 1024 * 1024) {
        archiveFile.value = null
        importError.value = t('capacityProjects.archive.fileTooLarge')
    }
    // Permit selecting the same file again after correcting or replacing it on disk.
    input.value = ''
}

const archiveErrorMessage = async (error: any, fallback: string) => {
    if (error.response?.status === 413) return t('capacityProjects.archive.fileTooLarge')
    let detail = error.response?.data
    if (detail instanceof Blob) detail = await detail.text()
    if (typeof detail === 'string') {
        try { detail = JSON.parse(detail) } catch { /* The API also returns plain-text validation errors. */ }
    }
    const reason = typeof detail === 'string' ? detail : detail?.message || detail?.detail
    return typeof reason === 'string' && reason.trim() ? `${t(fallback)}: ${reason}` : t(fallback)
}

const exportProject = async (project: CapacityInstance) => {
    if (busy.value || props.loading) return
    exporting.value = true
    try {
        const response = await axios.get<Blob>('/Capacity/ExportProject', {
            params: { instanceID: project.id }, responseType: 'blob', timeout: 0,
        })
        const url = URL.createObjectURL(response.data)
        const link = document.createElement('a')
        link.href = url
        const filename = project.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 80) || 'Capacity'
        link.download = `${filename}_${project.id}.capacity`
        document.body.append(link)
        try { link.click() } finally {
            link.remove()
            window.setTimeout(() => URL.revokeObjectURL(url), 30000)
        }
        ElMessage.success(t('capacityProjects.archive.exportSuccess'))
    } catch (error: any) {
        ElMessage.error(await archiveErrorMessage(error, 'capacityProjects.archive.exportError'))
    } finally {
        exporting.value = false
    }
}

const importProject = async () => {
    if (busy.value || !archiveFile.value || !importFormRef.value) return
    try { await importFormRef.value.validate() } catch { return }
    if (busy.value || !archiveFile.value) return
    importing.value = true
    importProgress.value = 0
    importError.value = ''
    try {
        const data = new FormData()
        data.append('file', archiveFile.value)
        if (importForm.name.trim()) data.append('name', importForm.name.trim())
        const response = await axios.post<CapacityInstance>('/Capacity/ImportProject', data, {
            headers: { 'Content-Type': 'multipart/form-data' }, timeout: 0,
            onUploadProgress: event => {
                if (event.total) importProgress.value = Math.min(100, Math.round(event.loaded / event.total * 100))
            },
        })
        filter.value = ''
        pagination.pageNumber = 1
        selectedId.value = response.data.id
        importDialogVisible.value = false
        archiveFile.value = null
        ElMessage.success(t('capacityProjects.archive.importSuccess', { id: response.data.id }))
        emit('instancesChanged')
    } catch (error: any) {
        importError.value = await archiveErrorMessage(error, 'capacityProjects.archive.importError')
    } finally {
        importing.value = false
    }
}

const createInstance = async () => {
    try {
        const response = await axios.post<CapacityInstance>('/Capacity/CreateInstance', {
            name: formData.name.trim(),
            owner: formData.owner || authStore.username.trim(),
            isActive: formData.isActive,
        })
        pagination.pageNumber = 1
        filter.value = ''
        selectedId.value = response.data.id
        ElMessage.success(t('capacityInstance.messages.createSuccess'))
        dialogVisible.value = false
        emit('instancesChanged')
    } catch (error: any) {
        console.error('Failed to create capacity instance:', error)
        ElMessage.error(t('capacityInstance.messages.createError'))
    }
}

const editInstance = async () => {
    try {
        const ownerChanges = !authStore.isAdmin && formData.owner?.trim().toLowerCase() !== authStore.username.trim().toLowerCase()
        const projectToRelease = props.currentInstance?.id === formData.id && (formData.isActive === 0 || ownerChanges)
            ? formData.id : undefined
        if (projectToRelease && props.beforeProjectUnavailable && !await props.beforeProjectUnavailable(projectToRelease)) return
        await axios.put('/Capacity/EditInstance', {
            id: formData.id,
            name: formData.name.trim(),
            owner: formData.owner?.trim(),
            isActive: formData.isActive,
        })
        ElMessage.success(t('capacityInstance.messages.editSuccess'))
        dialogVisible.value = false
        emit('instancesChanged', projectToRelease)
    } catch (error: any) {
        console.error('Failed to edit capacity instance:', error)
        const reason = error.response?.data
        ElMessage.error(t(reason === 'Owner does not exist.'
            ? 'capacityInstanceManagement.validation.ownerNotFound'
            : reason === 'Owner is required.' ? 'capacityInstanceManagement.validation.ownerRequired'
                : 'capacityInstance.messages.editError'))
    }
}

const confirmDelete = (row: CapacityInstance) => {
    ElMessageBox.confirm(
        t('capacityInstance.messages.deleteConfirm', { name: row.name }),
        t('capacityInstance.dialogs.deleteTitle'),
        {
            confirmButtonText: t('capacityInstance.buttons.confirm'),
            cancelButtonText: t('capacityInstance.buttons.cancel'),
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
    if (busy.value) return
    deleting.value = true
    try {
        if (props.beforeProjectUnavailable && !await props.beforeProjectUnavailable(id)) return
        await axios.delete('/Capacity/DeleteInstance', { params: { id }, timeout: 0 })
        ElMessage.success(t('capacityInstance.messages.deleteSuccess'))
        emit('deleted', id)
        emit('instancesChanged')
    } catch (error: any) {
        console.error('Failed to delete capacity instance:', error)
        ElMessage.error(t('capacityInstance.messages.deleteError'))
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
.capacity-instance-manager { display:flex; flex-direction:column; gap:14px; width:100%; height:100%; min-height:0; overflow:hidden; }
.current-project-banner { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:12px 16px; background:var(--el-color-primary-light-9); border:1px solid var(--el-color-primary-light-8); border-radius:8px; }
.current-project-copy { display:flex; align-items:baseline; flex-wrap:wrap; gap:8px 12px; min-width:0; overflow-wrap:anywhere; }
.current-project-copy > span { font-size:12px; color:var(--el-text-color-secondary); }
.current-project-copy strong { color:var(--el-text-color-primary); }
.project-page { display:flex; flex:1; min-width:0; min-height:0; overflow:hidden; }
.project-list { display:flex; flex:0 0 min(var(--project-list-width), calc(100% - 320px)); flex-direction:column; gap:12px; min-width:380px; min-height:0; padding:4px 8px 4px 0; }
.panel-header { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; }
.panel-header h3 { margin:0; font-size:14px; }
.header-actions { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.project-table { flex:1; min-height:180px; }
.table-footer { overflow-x:auto; padding:2px 0; }
.project-detail { flex:1; display:flex; flex-direction:column; gap:16px; min-width:300px; padding:4px 0 4px 12px; overflow:auto; }
.project-detail :deep(.el-descriptions__content) { overflow-wrap:anywhere; }
.copy-hint { margin-top:8px; }
.archive-hint { margin:0; color:var(--el-text-color-secondary); font-size:12px; line-height:1.6; }
.archive-file-picker { display:flex; align-items:center; flex-wrap:wrap; gap:8px; min-width:0; }
.archive-file-name { overflow-wrap:anywhere; line-height:1.5; }
.archive-progress, .archive-error { margin-top:16px; }
.archive-progress > span { color:var(--el-text-color-secondary); font-size:12px; }
.owner-hint { color:var(--el-text-color-secondary); font-size:12px; line-height:1.5; margin-top:4px; }
@media (max-width:900px) {
    .capacity-instance-manager { overflow:auto; }
    .project-page { flex:none; flex-direction:column; overflow:visible; gap:20px; }
    .project-list { flex:none; width:100%; height:440px; min-width:0; padding:4px 0; }
    .project-divider { display:none; }
    .project-detail { flex:none; min-width:0; padding:4px 0; overflow:visible; }
}
</style>
