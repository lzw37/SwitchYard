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
                    <el-table-column prop="owner" :label="t('capacityInstance.columns.owner')" min-width="140" show-overflow-tooltip>
                        <template #default="{ row }">{{ projectOwnerLabel(row) }}</template>
                    </el-table-column>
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
                        <ActionButton v-if="canDeleteProject(selectedProject)" variant="icon-text" :disabled="busy || loading" type="danger" @click="confirmDelete(selectedProject)" :icon="Delete" :label="t('capacityInstance.buttons.delete')" />
                    </div>
                </div>
                <el-descriptions v-if="selectedProject" :column="1" border>
                    <el-descriptions-item label="ID">{{ selectedProject.id }}</el-descriptions-item>
                    <el-descriptions-item :label="t('capacityInstance.columns.name')">{{ selectedProject.name }}</el-descriptions-item>
                    <el-descriptions-item :label="t('capacityInstance.columns.owner')">
                        <div class="project-members">
                            <el-tag size="small" :title="projectOwnerLabel(selectedProject)">{{ projectOwnerLabel(selectedProject) }}</el-tag>
                            <ActionButton v-if="canManageProject(selectedProject) && !ownerInputVisible" variant="icon-text" :disabled="busy || loading" @click="openOwnerInput" :icon="Edit" :label="t('capacityProjects.ownership.change')" />
                        </div>
                        <div v-if="canManageProject(selectedProject) && ownerInputVisible" class="add-project-member">
                            <el-input ref="ownerInputRef" v-model="ownerInput" :disabled="busy || loading" :placeholder="t('capacityProjects.ownership.placeholder')" :aria-label="t('capacityProjects.ownership.username')" :aria-invalid="!!ownerError" :aria-describedby="ownerError ? 'capacity-project-owner-error' : undefined" @input="ownerError = ''" @keydown="handleOwnerKeydown" @compositionstart="ownerInputComposing = true" @compositionend="ownerInputComposing = false" />
                            <ActionButton variant="icon-text" :disabled="busy || loading || !ownerInput.trim()" :loading="ownerSaving" @click="saveProjectOwner" :icon="Check" :label="t('common.confirm')" />
                            <ActionButton variant="icon-text" :disabled="busy" @click="cancelOwnerInput" :icon="Close" :label="t('common.cancel')" />
                        </div>
                        <p v-if="ownerError" id="capacity-project-owner-error" class="members-error" role="alert">{{ ownerError }}</p>
                    </el-descriptions-item>
                    <el-descriptions-item :label="t('capacityInstance.columns.createdDate')">{{ formatDate(selectedProject.createdDate) }}</el-descriptions-item>
                    <el-descriptions-item :label="t('capacityInstance.columns.isActive')"><el-tag :type="selectedProject.isActive === 1 ? 'success' : 'info'">{{ t(selectedProject.isActive === 1 ? 'capacityInstance.status.active' : 'capacityInstance.status.inactive') }}</el-tag></el-descriptions-item>
                    <el-descriptions-item :label="t('capacityProjects.sharing.users')">
                        <div class="project-members">
                            <el-tag v-for="username in projectMembers" :key="username" :title="projectMemberLabel(username)" size="small" :closable="canManageProject(selectedProject) && !busy && !loading && !membersLoading" @close="removeProjectMember(username)">{{ projectMemberLabel(username) }}</el-tag>
                            <span v-if="membersLoading">{{ t('capacityProjects.sharing.loading') }}</span>
                            <span v-else-if="!projectMembers.length && !membersError" class="owner-hint">{{ t('capacityProjects.sharing.empty') }}</span>
                            <ActionButton v-if="membersError" variant="icon-text" :disabled="membersLoading || busy" @click="loadProjectMembers(selectedProject.id)" :icon="Refresh" :label="t('capacityInstance.buttons.refresh')" />
                        </div>
                        <p v-if="membersError" class="members-error" role="alert">{{ membersError }}</p>
                        <div v-if="canManageProject(selectedProject)" class="add-project-member">
                            <ActionButton v-if="!memberInputVisible" variant="icon-text" :disabled="busy || loading || membersLoading" @click="openMemberInput" :icon="Plus" :label="t('capacityProjects.sharing.add')" />
                            <template v-else>
                                <el-input ref="memberInputRef" v-model="memberInput" :disabled="busy || loading || membersLoading" :placeholder="t('capacityProjects.sharing.placeholder')" :aria-label="t('capacityProjects.sharing.addUsers')" :aria-invalid="!!sharingError" :aria-describedby="sharingError ? 'capacity-project-member-error' : undefined" @input="sharingError = ''" @keydown="handleMemberKeydown" @compositionstart="memberInputComposing = true" @compositionend="memberInputComposing = false" />
                                <ActionButton variant="icon-text" :disabled="busy || loading || membersLoading || !memberInput.trim()" :loading="membersSaving" @click="addProjectMember" :icon="Check" :label="t('common.confirm')" />
                                <ActionButton variant="icon-text" :disabled="busy" @click="cancelMemberInput" :icon="Close" :label="t('common.cancel')" />
                            </template>
                        </div>
                        <p v-if="sharingError" id="capacity-project-member-error" class="members-error" role="alert">{{ sharingError }}</p>
                    </el-descriptions-item>
                </el-descriptions>
                <el-empty v-else :description="t('capacityProjects.selectDetails')" />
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
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import PaneDivider from '@/components/ui/PaneDivider.vue'
import { useViewportSize } from '@/components/ui/useViewportSize'
import axios from '@/utils/axios'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useI18n } from 'vue-i18n'
import type { FormInstance, FormRules, InputInstance } from 'element-plus'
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
    instancesChanged: [confirmedProjectId?: string, updatedProject?: CapacityInstance]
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
const membersSaving = ref(false)
const ownerSaving = ref(false)
const busy = computed(() => saving.value || copying.value || deleting.value || exporting.value || importing.value || membersSaving.value || ownerSaving.value)
const filter = ref('')
const selectedId = ref('')
const listWidth = ref(720)
const { width: viewportWidth } = useViewportSize()
const selectedProject = computed(() => props.instances.find(item => item.id === selectedId.value) || null)
const filteredInstances = computed(() => {
    const query = filter.value.trim().toLowerCase()
    return query ? props.instances.filter(item => [item.id, item.name, item.owner, item.ownerDisplayName].some(value => (value || '').toLowerCase().includes(query))) : props.instances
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
const projectMembers = ref<string[]>([])
const memberDisplayNames = ref<Record<string, string>>({})
const membersLoading = ref(false)
const membersError = ref('')
const membersLoadedFor = ref('')
let membersRequest = 0
let disposed = false
let membersRefreshAfterWrite = ''
const memberInput = ref('')
const memberInputVisible = ref(false)
const memberInputRef = ref<InputInstance>()
const memberInputComposing = ref(false)
const sharingError = ref('')
const ownerInput = ref('')
const ownerInputVisible = ref(false)
const ownerInputRef = ref<InputInstance>()
const ownerInputComposing = ref(false)
const ownerError = ref('')
let ownerRequest = 0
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
const editedProject = computed(() => props.instances.find(project => project.id === formData.id))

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
watch(selectedProject, (project, previous) => {
    const id = project?.id || ''
    if (id !== previous?.id || !canManageProject(project)) {
        memberInputVisible.value = false
        memberInput.value = ''
        memberInputComposing.value = false
        sharingError.value = ''
    }
    if (id === previous?.id && (membersSaving.value || ownerSaving.value)) {
        membersRefreshAfterWrite = id
        return
    }
    void loadProjectMembers(id)
}, { immediate: true, flush: 'sync' })
watch([() => selectedProject.value?.id, () => selectedProject.value?.owner, () => canManageProject(selectedProject.value)], () => {
    ownerRequest++
    resetOwnerInput()
}, { flush: 'sync' })
onBeforeUnmount(() => { disposed = true; membersRequest++; ownerRequest++ })

function ownsProject(project?: CapacityInstance | null) {
    return !!project && (authStore.isAdmin || !!authStore.username.trim() && project.owner?.trim() === authStore.username.trim())
}
function projectOwnerLabel(project: CapacityInstance) {
    const displayName = project.ownerDisplayName?.trim()
    return displayName ? `${displayName}（${project.owner}）` : project.owner
}
function projectMemberLabel(username: string) {
    const value = memberDisplayNames.value[username]
    const displayName = typeof value === 'string' ? value.trim() : ''
    return displayName ? `${displayName}（${username}）` : username
}
function canManageProject(project?: CapacityInstance | null) {
    return !!project && (typeof project.canManage === 'boolean' ? project.canManage : ownsProject(project))
}
function canDeleteProject(project?: CapacityInstance | null) {
    return !!project && (typeof project.canDelete === 'boolean' ? project.canDelete : typeof project.canManage === 'boolean' ? project.canManage : ownsProject(project))
}
function resetOwnerInput() {
    ownerInputVisible.value = false
    ownerInput.value = ''
    ownerInputComposing.value = false
    ownerError.value = ''
}
async function openOwnerInput() {
    if (disposed || busy.value || props.loading || !canManageProject(selectedProject.value)) return
    const id = selectedId.value
    ownerError.value = ''
    ownerInputVisible.value = true
    await nextTick()
    if (!disposed && ownerInputVisible.value && selectedId.value === id && canManageProject(selectedProject.value)) ownerInputRef.value?.focus()
}
function cancelOwnerInput() {
    if (!busy.value) resetOwnerInput()
}
function handleOwnerKeydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || ownerInputComposing.value) return
    if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancelOwnerInput()
        return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()
    void saveProjectOwner()
}
async function saveProjectOwner() {
    const project = selectedProject.value
    const username = ownerInput.value.trim()
    if (!username || !ownerInputVisible.value || disposed || busy.value || props.loading || !canManageProject(project)) return
    const id = project!.id
    const request = ++ownerRequest
    const projectToRelease = props.currentInstance?.id === id && !authStore.isAdmin && username !== project!.owner ? id : undefined
    let accessLost = false
    ownerSaving.value = true
    ownerError.value = ''
    try {
        if (projectToRelease && props.beforeProjectUnavailable && !await props.beforeProjectUnavailable(projectToRelease)) return
        if (disposed || request !== ownerRequest || selectedId.value !== id || !canManageProject(selectedProject.value)) return
        const response = await axios.put<CapacityInstance>('/Capacity/SetProjectOwner', { instanceID: id, username }, { skipErrorMessage: true })
        if (!response.data || response.data.id !== id || typeof response.data.owner !== 'string' || typeof response.data.canManage !== 'boolean' || typeof response.data.canDelete !== 'boolean') throw new Error('Invalid project owner response')
        accessLost = !response.data.canManage
        if (accessLost && selectedId.value === id) {
            membersRequest++
            membersLoading.value = false
            membersLoadedFor.value = ''
            projectMembers.value = []
            memberDisplayNames.value = {}
            membersError.value = ''
        }
        if (request === ownerRequest && selectedId.value === id) resetOwnerInput()
        if (!disposed) emit('instancesChanged', projectToRelease, response.data)
    } catch (error: any) {
        if (request === ownerRequest && selectedId.value === id) ownerError.value = memberErrorMessage(error, 'capacityProjects.ownership.saveError')
    } finally {
        ownerSaving.value = false
        const refreshId = membersRefreshAfterWrite
        membersRefreshAfterWrite = ''
        if (!disposed && refreshId && selectedId.value === refreshId && !(accessLost && refreshId === id)) await loadProjectMembers(refreshId)
    }
}
function memberErrorMessage(error: any, key: string) {
    const detail = error?.response?.data
    if (detail?.code === 'user_not_found') return t('capacityProjects.sharing.userNotFound')
    if (detail?.code === 'project_owner') return t('capacityProjects.sharing.projectOwner')
    const reason = typeof detail === 'string' ? detail : detail?.message
    return typeof reason === 'string' && reason.trim() ? `${t(key)}: ${reason}` : t(key)
}
function applyProjectMembers(data: unknown, id: string) {
    if (!Array.isArray(data) || !data.every(member => typeof member === 'string' || member && typeof member.username === 'string' && (member.displayName == null || typeof member.displayName === 'string'))) throw new Error('Invalid project members response')
    projectMembers.value = data.map(member => typeof member === 'string' ? member : member.username)
    memberDisplayNames.value = Object.fromEntries(data.filter(member => typeof member !== 'string').map(member => [member.username, member.displayName?.trim() || '']))
    membersLoadedFor.value = id
}
async function loadProjectMembers(id: string) {
    const request = ++membersRequest
    if (membersLoadedFor.value !== id) {
        membersLoadedFor.value = ''
        projectMembers.value = []
        memberDisplayNames.value = {}
    }
    membersError.value = ''
    membersLoading.value = !!id
    if (!id) return false
    try {
        const response = await axios.get('/Capacity/GetProjectMemberDetails', { params: { instanceID: id }, skipErrorMessage: true })
        if (request !== membersRequest || selectedId.value !== id) return false
        applyProjectMembers(response.data, id)
        return true
    } catch (error: any) {
        if (request === membersRequest && selectedId.value === id) membersError.value = memberErrorMessage(error, 'capacityProjects.sharing.loadError')
        return false
    } finally {
        if (request === membersRequest) membersLoading.value = false
    }
}
async function openMemberInput() {
    if (disposed || busy.value || props.loading || membersLoading.value || !canManageProject(selectedProject.value)) return
    const id = selectedId.value
    sharingError.value = ''
    memberInputVisible.value = true
    await nextTick()
    if (!disposed && memberInputVisible.value && selectedId.value === id && canManageProject(selectedProject.value)) memberInputRef.value?.focus()
}
function cancelMemberInput() {
    if (busy.value) return
    memberInputVisible.value = false
    memberInput.value = ''
    memberInputComposing.value = false
    sharingError.value = ''
}
function handleMemberKeydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || memberInputComposing.value) return
    if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancelMemberInput()
        return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()
    void addProjectMember()
}
async function addProjectMember() {
    await updateProjectMember('add', memberInput.value.trim())
}
async function removeProjectMember(username: string) {
    await updateProjectMember('remove', username)
}
async function updateProjectMember(action: 'add' | 'remove', username: string) {
    const project = selectedProject.value
    if (!username || disposed || busy.value || props.loading || membersLoading.value || !canManageProject(project)) return
    const id = project!.id
    const request = ++membersRequest
    membersSaving.value = true
    sharingError.value = ''
    try {
        const response = action === 'add'
            ? await axios.post('/Capacity/AddProjectMember', { instanceID: id, username }, { skipErrorMessage: true })
            : await axios.delete('/Capacity/RemoveProjectMember', { params: { instanceID: id, username }, skipErrorMessage: true })
        if (request === membersRequest && selectedId.value === id) {
            applyProjectMembers(response.data, id)
            membersError.value = ''
            if (action === 'add') {
                memberInput.value = ''
                memberInputVisible.value = false
            }
        }
        if (!disposed) emit('instancesChanged')
    } catch (error: any) {
        if (request === membersRequest && selectedId.value === id) sharingError.value = memberErrorMessage(error, `capacityProjects.sharing.${action}Error`)
    } finally {
        membersSaving.value = false
        // A project may have been revisited while its earlier write was pending.
        // Read once more after that write completes, rather than trusting an earlier read.
        const needsRefresh = membersRefreshAfterWrite === selectedId.value || request !== membersRequest && selectedId.value === id
        membersRefreshAfterWrite = ''
        if (!disposed && selectedId.value && needsRefresh) await loadProjectMembers(selectedId.value)
    }
}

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
    const originalProject = editedProject.value
    if (!originalProject) return
    try {
        const projectToRelease = props.currentInstance?.id === formData.id && formData.isActive === 0
            ? formData.id : undefined
        if (projectToRelease && props.beforeProjectUnavailable && !await props.beforeProjectUnavailable(projectToRelease)) return
        await axios.put('/Capacity/EditInstance', {
            id: formData.id,
            name: formData.name.trim(),
            isActive: formData.isActive,
        })
        ElMessage.success(t('capacityInstance.messages.editSuccess'))
        dialogVisible.value = false
        emit('instancesChanged', projectToRelease)
    } catch (error: any) {
        console.error('Failed to edit capacity instance:', error)
        ElMessage.error(t('capacityInstance.messages.editError'))
    }
}

const confirmDelete = (row: CapacityInstance) => {
    if (busy.value || props.loading || !canDeleteProject(props.instances.find(project => project.id === row.id))) return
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
    if (busy.value || props.loading || !canDeleteProject(props.instances.find(project => project.id === id))) return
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
.archive-file-picker { display:flex; align-items:center; flex-wrap:wrap; gap:8px; min-width:0; }
.archive-file-name { overflow-wrap:anywhere; line-height:1.5; }
.archive-progress, .archive-error { margin-top:16px; }
.archive-progress > span { color:var(--el-text-color-secondary); font-size:12px; }
.project-members { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.project-members :deep(.el-tag) { max-width:100%; height:auto; min-height:20px; white-space:normal; }
.project-members :deep(.el-tag__content) { min-width:0; overflow-wrap:anywhere; }
.project-members :deep(.el-tag__close) { flex-shrink:0; }
.members-error { color:var(--el-color-danger); font-size:12px; }
.add-project-member { display:flex; align-items:center; gap:8px; margin-top:12px; }
.add-project-member :deep(.el-input) { flex:1; min-width:0; }
.owner-hint { color:var(--el-text-color-secondary); font-size:12px; line-height:1.5; margin-top:4px; }
@media (max-width:900px) {
    .capacity-instance-manager { overflow:auto; }
    .project-page { flex:none; flex-direction:column; overflow:visible; gap:20px; }
    .project-list { flex:none; width:100%; height:440px; min-width:0; padding:4px 0; }
    .project-divider { display:none; }
    .project-detail { flex:none; min-width:0; padding:4px 0; overflow:visible; }
}
</style>
