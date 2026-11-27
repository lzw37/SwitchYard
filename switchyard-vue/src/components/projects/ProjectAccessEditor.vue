<template>
    <el-descriptions v-if="project" :column="1" border>
    <el-descriptions-item v-if="project" :label="t('projectAccess.owner')">
        <div class="access-tags">
            <el-tag size="small" :title="userLabel(project.owner, project.ownerDisplayName)">{{ userLabel(project.owner, project.ownerDisplayName) }}</el-tag>
            <ActionButton v-if="project.canManage && !ownerVisible" variant="icon-text" :disabled="blocked || membersLoading" :icon="Edit" :label="t('projectAccess.change')" @click="openInput('owner')" />
        </div>
        <div v-if="project.canManage && ownerVisible" class="access-input">
            <el-input ref="ownerRef" v-model="ownerInput" :disabled="blocked" :placeholder="t('projectAccess.ownerPlaceholder')" :aria-label="t('projectAccess.ownerPlaceholder')" :aria-invalid="!!ownerError" :aria-describedby="ownerError ? `${inputId}-owner-error` : undefined" @input="ownerError = ''" @keydown="handleKeydown($event, 'owner')" @compositionstart="ownerComposing = true" @compositionend="ownerComposing = false" />
            <ActionButton variant="icon-text" :disabled="blocked || !ownerInput.trim()" :loading="pending === 'owner'" :icon="Check" :label="t('common.confirm')" @click="saveOwner" />
            <ActionButton variant="icon-text" :disabled="blocked" :icon="Close" :label="t('common.cancel')" @click="cancelInput('owner')" />
        </div>
        <p v-if="ownerError" :id="`${inputId}-owner-error`" class="access-error" role="alert">{{ ownerError }}</p>
    </el-descriptions-item>
    <el-descriptions-item v-if="project" :label="t('projectAccess.members')">
        <div class="access-tags">
            <el-tag v-for="member in members" :key="member.username" size="small" :title="userLabel(member.username, member.displayName)" :closable="project.canManage && !blocked && !membersLoading" @close="removeMember(member.username)">{{ userLabel(member.username, member.displayName) }}</el-tag>
            <span v-if="membersLoading">{{ t('projectAccess.loading') }}</span>
            <span v-else-if="!members.length && !loadError" class="access-empty">{{ t('projectAccess.empty') }}</span>
            <ActionButton v-if="loadError" variant="icon-text" :disabled="blocked || membersLoading" :icon="Refresh" :label="t('projectAccess.refresh')" @click="loadMembers" />
        </div>
        <p v-if="loadError" class="access-error" role="alert">{{ loadError }}</p>
        <div v-if="project.canManage" class="access-input">
            <ActionButton v-if="!memberVisible" variant="icon-text" :disabled="blocked || membersLoading" :icon="Plus" :label="t('projectAccess.add')" @click="openInput('member')" />
            <template v-else>
                <el-input ref="memberRef" v-model="memberInput" :disabled="blocked || membersLoading" :placeholder="t('projectAccess.memberPlaceholder')" :aria-label="t('projectAccess.memberPlaceholder')" :aria-invalid="!!memberError" :aria-describedby="memberError ? `${inputId}-member-error` : undefined" @input="memberError = ''" @keydown="handleKeydown($event, 'member')" @compositionstart="memberComposing = true" @compositionend="memberComposing = false" />
                <ActionButton variant="icon-text" :disabled="blocked || membersLoading || !memberInput.trim()" :loading="pending === 'add'" :icon="Check" :label="t('common.confirm')" @click="addMember" />
                <ActionButton variant="icon-text" :disabled="blocked" :icon="Close" :label="t('common.cancel')" @click="cancelInput('member')" />
            </template>
        </div>
        <p v-if="memberError" :id="`${inputId}-member-error`" class="access-error" role="alert">{{ memberError }}</p>
    </el-descriptions-item>
    </el-descriptions>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { InputInstance } from 'element-plus'
import { Check, Close, Edit, Plus, Refresh } from '@element-plus/icons-vue'
import ActionButton from '@/components/ui/ActionButton.vue'
import { userLabel } from './projectAccess'
import type { ProjectAccessApi, ProjectAccessTarget, ProjectMember, ProjectOwnerUpdate } from './projectAccess'

const props = defineProps<{
    project: ProjectAccessTarget | null
    api: ProjectAccessApi
    disabled?: boolean
    beforeOwnerChange?: (id: string, username: string) => boolean | Promise<boolean>
}>()
const emit = defineEmits<{
    busy: [value: boolean]
    ownerChanged: [update: ProjectOwnerUpdate]
}>()
const { t } = useI18n()
const inputId = useId()
const members = ref<ProjectMember[]>([])
const membersLoading = ref(false)
const loadError = ref('')
const ownerInput = ref(''), memberInput = ref('')
const ownerVisible = ref(false), memberVisible = ref(false)
const ownerError = ref(''), memberError = ref('')
const ownerComposing = ref(false), memberComposing = ref(false)
const ownerRef = ref<InputInstance>(), memberRef = ref<InputInstance>()
const pending = ref<'' | 'owner' | 'add' | 'remove'>('')
const blocked = computed(() => !!props.disabled || !!pending.value)
let disposed = false, scope = 0, readVersion = 0, loadedFor = '', deferredRefresh = ''

watch(pending, value => emit('busy', !!value), { flush: 'sync' })
watch([() => props.project?.id, () => props.project?.owner, () => props.project?.canManage], () => {
    scope++
    resetInput('owner')
    resetInput('member')
}, { flush: 'sync' })
watch(() => props.project, (project, previous) => {
    if (project?.id === previous?.id && pending.value) { deferredRefresh = project?.id || ''; return }
    void loadMembers()
}, { immediate: true, flush: 'sync' })
onBeforeUnmount(() => { disposed = true; scope++; readVersion++; emit('busy', false) })

function resetInput(kind: 'owner' | 'member') {
    if (kind === 'owner') { ownerVisible.value = false; ownerInput.value = ''; ownerError.value = ''; ownerComposing.value = false }
    else { memberVisible.value = false; memberInput.value = ''; memberError.value = ''; memberComposing.value = false }
}
async function openInput(kind: 'owner' | 'member') {
    if (disposed || blocked.value || membersLoading.value || !props.project?.canManage) return
    const version = scope
    if (kind === 'owner') { ownerVisible.value = true; ownerError.value = '' }
    else { memberVisible.value = true; memberError.value = '' }
    await nextTick()
    if (disposed || scope !== version || !props.project?.canManage) return
    if (kind === 'owner' && ownerVisible.value) ownerRef.value?.focus()
    if (kind === 'member' && memberVisible.value) memberRef.value?.focus()
}
function cancelInput(kind: 'owner' | 'member') { if (!blocked.value) resetInput(kind) }
function handleKeydown(event: KeyboardEvent, kind: 'owner' | 'member') {
    if (event.isComposing || event.keyCode === 229 || (kind === 'owner' ? ownerComposing.value : memberComposing.value)) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelInput(kind) }
    if (event.key === 'Enter') { event.preventDefault(); void (kind === 'owner' ? saveOwner() : addMember()) }
}
function errorMessage(error: any, key: string) {
    const data = error?.response?.data
    if (data?.code === 'user_not_found') return t('projectAccess.userNotFound')
    if (data?.code === 'project_owner') return t('projectAccess.alreadyOwner')
    const reason = typeof data === 'string' ? data : data?.message
    return typeof reason === 'string' && reason.trim() ? `${t(key)}: ${reason}` : t(key)
}
async function loadMembers() {
    const id = props.project?.id || '', version = ++readVersion
    if (loadedFor !== id) { members.value = []; loadedFor = '' }
    loadError.value = ''
    membersLoading.value = !!id
    if (!id || disposed) return
    try {
        const data = await props.api.members(id)
        if (disposed || version !== readVersion || props.project?.id !== id) return
        members.value = data
        loadedFor = id
    } catch (error) {
        if (!disposed && version === readVersion && props.project?.id === id) loadError.value = errorMessage(error, 'projectAccess.loadError')
    } finally {
        if (version === readVersion) membersLoading.value = false
    }
}
async function saveOwner() { await mutate('owner', ownerInput.value.trim()) }
async function addMember() { await mutate('add', memberInput.value.trim()) }
async function removeMember(username: string) { await mutate('remove', username) }
async function mutate(action: 'owner' | 'add' | 'remove', username: string) {
    const project = props.project
    if (!username || disposed || blocked.value || membersLoading.value || !project?.canManage) return
    if (action === 'owner' && !ownerVisible.value || action === 'add' && !memberVisible.value) return
    const id = project.id, version = scope
    let accessLost = false
    pending.value = action
    if (action === 'owner') ownerError.value = ''
    else memberError.value = ''
    try {
        if (action === 'owner') {
            if (props.beforeOwnerChange && !await props.beforeOwnerChange(id, username)) return
            if (disposed || version !== scope || props.project?.id !== id || !props.project.canManage) return
            const update = await props.api.owner(id, username)
            accessLost = !update.project.canManage
            if (accessLost && props.project?.id === id) { readVersion++; membersLoading.value = false; members.value = []; loadedFor = ''; loadError.value = '' }
            if (version === scope && props.project?.id === id) resetInput('owner')
            if (!disposed) emit('ownerChanged', update)
        } else {
            const data = await (action === 'add' ? props.api.add(id, username) : props.api.remove(id, username))
            if (!disposed && version === scope && props.project?.id === id) {
                readVersion++
                membersLoading.value = false
                members.value = data
                loadedFor = id
                loadError.value = ''
                if (action === 'add') resetInput('member')
            }
        }
    } catch (error) {
        if (!disposed && version === scope && props.project?.id === id) {
            if (action === 'owner') ownerError.value = errorMessage(error, 'projectAccess.ownerError')
            else memberError.value = errorMessage(error, `projectAccess.${action}Error`)
        }
    } finally {
        pending.value = ''
        const refresh = deferredRefresh === props.project?.id || version !== scope && props.project?.id === id
        deferredRefresh = ''
        if (!disposed && refresh && !(accessLost && props.project?.id === id)) await loadMembers()
    }
}
</script>

<style scoped>
.access-tags { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.access-tags :deep(.el-tag) { max-width:100%; height:auto; min-height:20px; white-space:normal; }
.access-tags :deep(.el-tag__content) { min-width:0; overflow-wrap:anywhere; }
.access-tags :deep(.el-tag__close) { flex-shrink:0; }
.access-input { display:flex; align-items:center; gap:8px; margin-top:12px; }
.access-input :deep(.el-input) { flex:1; min-width:0; }
.access-error { color:var(--el-color-danger); font-size:12px; }
.access-empty { color:var(--el-text-color-secondary); font-size:12px; }
</style>
