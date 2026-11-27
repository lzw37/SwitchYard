<template>
    <section class="capacity-main">
        <div class="capacity-tabs-wrapper">
            <div class="workspace-topbar">
            <CapacityBrand class="workspace-brand" />
            <div class="right-controls">
                <button class="project-switch" type="button" :title="currentInstance ? `${currentInstance.name} · ${currentInstance.id}` : t('capacityProjects.selectOrCreate')"
                    :aria-label="t('capacityProjects.title')" @click="openProjectManager">
                    <el-icon><FolderOpened /></el-icon>
                    <span class="project-copy"><span class="project-label">{{ t('capacityProjects.current') }}</span><strong>{{ currentInstance?.name || t('capacityProjects.select') }}</strong></span>
                    <el-icon><ArrowRight /></el-icon>
                </button>
                <button class="language-switch" type="button"
                    :aria-label="t(currentLocale === 'zh' ? 'common.language.en' : 'common.language.zh')"
                    :title="t(currentLocale === 'zh' ? 'common.language.en' : 'common.language.zh')"
                    @click="switchLanguage(currentLocale === 'zh' ? 'en' : 'zh')">
                    <span class="language-code">{{ currentLocale === 'zh' ? 'EN' : '中' }}</span>
                </button>
                <el-dropdown class="user-dropdown" @command="handleUserMenuCommand">
                    <button class="user-menu-trigger" type="button" :aria-label="`${userDisplayName} · ${userDisplayRole}`"
                        :title="`${userDisplayName} · ${userDisplayRole}`">
                        <span class="user-avatar" aria-hidden="true"><el-icon><User /></el-icon></span>
                        <span class="user-menu-copy"><span class="user-menu-name">{{ userDisplayName }}</span><span class="user-menu-role">{{ userDisplayRole }}</span></span>
                        <el-icon class="user-menu-arrow" aria-hidden="true"><ArrowDown /></el-icon>
                    </button>
                    <template #dropdown>
                        <el-dropdown-menu>
                            <el-dropdown-item command="userinfo">
                                {{ t('userInfo.title') }}
                            </el-dropdown-item>
                            <el-dropdown-item v-if="authStore.isAdmin" command="usermanagement">
                                {{ t('common.userMenu.userManagement') }}
                            </el-dropdown-item>
                            <el-dropdown-item divided command="logout">
                                {{ t('common.userMenu.logout') }}
                            </el-dropdown-item>
                        </el-dropdown-menu>
                    </template>
                </el-dropdown>
            </div>
            </div>
            <el-tabs v-model="activeTab" class="capacity-tabs" :before-leave="beforeTabLeave">
                <el-tab-pane :label="t('capacityMain.tabs.stationLayout')" name="stationLayout" :disabled="!hasSelectedInstance">
                    <div v-if="hasSelectedInstance" class="station-layout-pane">
                        <StationLayout ref="stationLayout" :selected-instance-id="selectedInstance || ''" :active="activeTab === 'stationLayout'" />
                    </div>
                    <el-empty v-else :description="t('capacityMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="t('capacityMain.tabs.routeDesign')" name="routeDesign" :disabled="!hasSelectedInstance" lazy>
                    <div v-if="hasSelectedInstance" class="route-design-pane">
                        <RouteDesign :selected-instance-id="selectedInstance || ''" :active="activeTab === 'routeDesign'" />
                    </div>
                    <el-empty v-else :description="t('capacityMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="t('capacityMain.tabs.traction')" name="traction" :disabled="!hasSelectedInstance" lazy>
                    <div v-if="hasSelectedInstance" class="traction-pane">
                        <TractionMain :selected-instance-id="selectedInstance || ''" :active="activeTab === 'traction'" />
                    </div>
                    <el-empty v-else :description="t('capacityMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="t('capacityMain.tabs.calcParams')" name="calcParams" :disabled="!hasSelectedInstance" lazy>
                    <div v-if="hasSelectedInstance" class="calculation-parameters-pane">
                        <CalculationParameters :selected-instance-id="selectedInstance || ''" :active="activeTab === 'calcParams'" />
                    </div>
                    <el-empty v-else :description="t('capacityMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="t('capacityMain.tabs.operationPlan')" name="operationPlan" :disabled="!hasSelectedInstance">
                    <div v-if="hasSelectedInstance" class="operation-plan-pane">
                        <OperationPlan :selected-instance-id="selectedInstance || ''" :active="activeTab === 'operationPlan'" :view-plan-request="viewPlanRequest" :creating-solve-task="!!newSolveTaskRequest" @model-solve="openModelSolving" @view-plan-request-handled="finishViewPlanRequest" />
                    </div>
                    <el-empty v-else :description="t('capacityMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="t('capacityMain.tabs.modelSolving')" name="modelSolving" :disabled="!hasSelectedInstance" lazy>
                    <div class="model-solving-pane">
                        <ModelSolving v-if="hasSelectedInstance" :selected-instance-id="selectedInstance || ''" :active="activeTab === 'modelSolving'" :new-task-request="newSolveTaskRequest" @new-task-request-handled="finishNewTaskRequest" @view-plan="openResultPlan" />
                    </div>
                </el-tab-pane>
                <el-tab-pane :label="t('capacityMain.tabs.resultAnalysis')" name="resultAnalysis" :disabled="!hasSelectedInstance" lazy>
                    <div v-if="hasSelectedInstance" class="result-analysis-pane">
                        <el-config-provider size="small">
                            <ResultAnalysis :key="selectedInstance || ''" :selected-instance-id="selectedInstance || ''" :active="activeTab === 'resultAnalysis'" />
                        </el-config-provider>
                    </div>
                    <el-empty v-else :description="t('capacityMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="t('capacityMain.tabs.simulation')" name="simulation" :disabled="!hasSelectedInstance">
                    <div v-if="hasSelectedInstance" class="operation-simulation-pane">
                        <OperationSimulation :selected-instance-id="selectedInstance || ''" :active="activeTab === 'simulation'" />
                    </div>
                    <el-empty v-else :description="t('capacityMain.placeholders.selectInstance')" />
                </el-tab-pane>
            </el-tabs>
        </div>

        <el-dialog v-model="showInstanceManager" :title="t('capacityProjects.title')" width="96%" top="4vh"
            :close-on-click-modal="false" append-to-body>
            <div class="project-manager-pane">
                <CapacityInstanceManager :instances="instances" :current-instance="currentInstance" :loading="loadingInstances" :unavailable="!!unavailableInstance"
                    :before-project-unavailable="beforeProjectUnavailable"
                    @refresh="loadInstances" @load="loadProject" @unload="unloadProject" @instances-changed="handleInstancesChanged" @deleted="handleProjectDeleted" />
            </div>
        </el-dialog>
        <el-dialog
            v-model="showUserManagement"
            :title="t('common.userMenu.userManagement')"
            width="96%"
            :close-on-click-modal="false"
        >
            <UserManagement />
        </el-dialog>
    </section>
</template>

<script lang="ts" setup>
import { ref, onBeforeUnmount, onMounted, computed, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import axios from '@/utils/axios'
import { ElMessage } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import { ArrowDown, ArrowRight, FolderOpened, User } from '@element-plus/icons-vue'
import StationLayout from './StationLayout.vue'
import RouteDesign from './RouteDesign.vue'
import TractionMain from '@/traction/TractionMain.vue'
import CalculationParameters from './CalculationParameters.vue'
import OperationPlan from './OperationPlan.vue'
import OperationSimulation from './OperationSimulation.vue'
import ModelSolving from './ModelSolving.vue'
import ResultAnalysis from './ResultAnalysis.vue'
import { normalizePlanNavigation, type PlanNavigationScope, type PlanNavigationRequest } from './planNavigation'
import CapacityInstanceManager from './CapacityInstanceManager.vue'
import CapacityBrand from '@/components/ui/WorkspaceBrand.vue'
import UserManagement from '@/views/UserManagement.vue'
import type { CapacityInstance } from './capacityProjects'

const router = useRouter()
const { t, locale } = useI18n()
const authStore = useAuthStore()

authStore.hydrateFromStorage()

const activeTab = ref('stationLayout')
const selectedInstance = ref<string | null>(null)
const stationLayout = ref<InstanceType<typeof StationLayout> | null>(null)
let pendingLeave: Promise<boolean> | null = null
let lastLeaveRequest = 0
function confirmLayoutLeave(): boolean | Promise<boolean> {
    const instanceId = selectedInstance.value
    if (!instanceId || !stationLayout.value) return true
    // A second navigation (for example browser Back during a tab change)
    // shares the prompt, but only the latest destination may be entered.
    const request = ++lastLeaveRequest
    pendingLeave ??= stationLayout.value.confirmLeave().finally(() => { pendingLeave = null })
    return pendingLeave.then(allowed => allowed && request === lastLeaveRequest && selectedInstance.value === instanceId)
}
function beforeTabLeave(next: string | number, current: string | number) {
    // Element Plus also calls this hook when it observes a programmatic change
    // that has already been approved and committed to activeTab.
    return current === 'stationLayout' && next !== activeTab.value ? confirmLayoutLeave() : true
}
onBeforeRouteLeave(() => confirmLayoutLeave())
const newSolveTaskRequest = ref<PlanNavigationRequest | null>(null)
const viewPlanRequest = ref<PlanNavigationRequest | null>(null)
let planNavigationSequence = 0
async function openModelSolving(scope: PlanNavigationScope) {
    const target = normalizePlanNavigation(scope, selectedInstance.value || '')
    if (!target || newSolveTaskRequest.value) return
    if (activeTab.value === 'stationLayout' && !await confirmLayoutLeave()) return
    if (target.instanceId !== selectedInstance.value || newSolveTaskRequest.value) return
    viewPlanRequest.value = null
    newSolveTaskRequest.value = { ...target, requestId: ++planNavigationSequence }
    activeTab.value = 'modelSolving'
}
async function openResultPlan(scope: PlanNavigationScope) {
    const target = normalizePlanNavigation(scope, selectedInstance.value || '')
    if (!target) return
    if (activeTab.value === 'stationLayout' && !await confirmLayoutLeave()) return
    if (target.instanceId !== selectedInstance.value) return
    newSolveTaskRequest.value = null
    viewPlanRequest.value = { ...target, requestId: ++planNavigationSequence }
    activeTab.value = 'operationPlan'
}
function finishNewTaskRequest(requestId: number) {
    if (newSolveTaskRequest.value?.requestId === requestId) newSolveTaskRequest.value = null
}
function finishViewPlanRequest(requestId: number) {
    if (viewPlanRequest.value?.requestId === requestId) viewPlanRequest.value = null
}
watch(selectedInstance, () => { newSolveTaskRequest.value = null; viewPlanRequest.value = null }, { flush: 'sync' })

const instances = ref<CapacityInstance[]>([])
const unavailableInstance = ref<CapacityInstance | null>(null)
watch(selectedInstance, () => { unavailableInstance.value = null })
const showInstanceManager = ref(false)
const showUserManagement = ref(false)
const loadingInstances = ref(false)
const activeInstances = computed(() => instances.value.filter((item) => Number(item.isActive) === 1))
const currentInstance = computed(() => instances.value.find(item => item.id === selectedInstance.value) || unavailableInstance.value)
const hasSelectedInstance = computed(() => Boolean(selectedInstance.value))

// Keep the loaded project separate from the row being inspected in project management.
const projectStorageKey = `capacity:current-project:${authStore.username.trim().toLowerCase()}`
let restoreStoredProject = true
watch(selectedInstance, id => {
    try {
        if (id) localStorage.setItem(projectStorageKey, id)
        else localStorage.removeItem(projectStorageKey)
    } catch { /* Project selection also works when browser storage is unavailable. */ }
}, { flush: 'sync' })

async function loadProject(instance: CapacityInstance) {
    if (!activeInstances.value.some(item => item.id === instance.id)) return
    if (stationLayout.value && selectedInstance.value !== instance.id) {
        if (!await confirmLayoutLeave() || !activeInstances.value.some(item => item.id === instance.id)) return
    }
    restoreStoredProject = false
    selectedInstance.value = instance.id
    activeTab.value = 'stationLayout'
    showInstanceManager.value = false
}
function clearLoadedProject() {
    restoreStoredProject = false
    selectedInstance.value = null
    activeTab.value = 'stationLayout'
    showInstanceManager.value = true
}
async function unloadProject() {
    if (stationLayout.value && !await confirmLayoutLeave()) return false
    clearLoadedProject()
    return true
}
function beforeProjectUnavailable(id: string) {
    return selectedInstance.value === id ? confirmLayoutLeave() : true
}
function openProjectManager() {
    showInstanceManager.value = true
    void loadInstances({ preserveSelection: true })
}
function handleProjectDeleted(id: string) {
    if (selectedInstance.value === id) clearLoadedProject()
}
function handleInstancesChanged(confirmedProjectId?: string, updatedProject?: CapacityInstance) {
    if (updatedProject) instances.value = updatedProject.canManage === false
        ? instances.value.filter(project => project.id !== updatedProject.id)
        : instances.value.map(project => project.id === updatedProject.id ? updatedProject : project)
    if (updatedProject?.canManage === false && updatedProject.id === confirmedProjectId && selectedInstance.value === confirmedProjectId) clearLoadedProject()
    void loadInstances({ preserveSelection: false, confirmedProjectId })
}
const userDisplayName = computed(() => authStore.displayName?.trim() || authStore.username.trim() || t('common.userMenu.guest'))
const userDisplayRole = computed(() => {
    const role = authStore.role.trim()
    if (!role) return t('createUser.roles.user')

    const normalizedRole = role.toLowerCase()
    if (normalizedRole === 'admin') return t('createUser.roles.admin')
    if (normalizedRole === 'user') return t('createUser.roles.user')

    return role
})

// 当前语言
const currentLocale = computed(() => locale.value)

// 切换语言
function switchLanguage(lang: string) {
    locale.value = lang
    localStorage.setItem('locale', lang)
}

const handleUserMenuCommand = async (command: string) => {
    if (command === 'userinfo') {
        router.push('/userinfo')
        return
    }

    if (command === 'usermanagement') {
        showUserManagement.value = true
        return
    }

    if (command === 'logout') {
        if (!await unloadProject()) return
        authStore.clearAuth()
        ElMessage.success(t('common.userMenu.loggedOut'))
        router.replace('/login')
    }
}

// 加载实例列表
let instanceLoadVersion = 0
const loadInstances = async (options?: { preserveSelection?: boolean; confirmedProjectId?: string }) => {
    const version = ++instanceLoadVersion
    loadingInstances.value = true
    try {
        const response = await axios.get<CapacityInstance[]>('/Capacity/GetInstances')
        if (version !== instanceLoadVersion) return
        const previousSelection = instances.value.find(item => item.id === selectedInstance.value) || unavailableInstance.value
        instances.value = (response.data || []).map((item) => ({
            ...item,
            isActive: Number(item.isActive ?? 1),
        }))

        if (restoreStoredProject) {
            restoreStoredProject = false
            let storedId: string | null = null
            try { storedId = localStorage.getItem(projectStorageKey) } catch { /* Storage is optional. */ }
            selectedInstance.value = activeInstances.value.find(item => item.id === storedId)?.id || null
            if (!selectedInstance.value) {
                try { localStorage.removeItem(projectStorageKey) } catch { /* Storage is optional. */ }
            }
        }

        if (!activeInstances.value.some((item) => item.id === selectedInstance.value)) {
            // A background refresh must not unmount pages containing unsaved drafts.
            if (selectedInstance.value) {
                const unavailableId = selectedInstance.value
                unavailableInstance.value = previousSelection || { id: selectedInstance.value, name: selectedInstance.value, owner: '', createdDate: '', isActive: 0 }
                if (options?.preserveSelection === false
                    && (options.confirmedProjectId === unavailableId || await confirmLayoutLeave())
                    && version === instanceLoadVersion && selectedInstance.value === unavailableId) {
                    clearLoadedProject()
                }
            }
        } else unavailableInstance.value = null
    } catch (error: any) {
        if (version !== instanceLoadVersion) return
        console.error('Failed to load capacity instances:', error)
        ElMessage.error(t('capacityMain.messages.loadInstancesError'))
    } finally {
        if (version === instanceLoadVersion) loadingInstances.value = false
    }
}
watch(activeTab, () => { void loadInstances({ preserveSelection: true }) })
onBeforeUnmount(() => { instanceLoadVersion++; lastLeaveRequest++ })

async function initializeProjects() {
    await loadInstances()
    if (!selectedInstance.value) showInstanceManager.value = true
}
onMounted(() => { void initializeProjects() })

</script>

<style scoped>
.capacity-main { display:flex; flex-direction:column; width:100%; height:100dvh; padding:12px 16px; overflow:hidden; background:var(--sy-surface,#fff); }
.capacity-tabs-wrapper { display:grid; grid-template-columns:auto minmax(0,1fr) auto; grid-template-rows:40px minmax(0,1fr); gap:10px 16px; flex:1; min-height:0; min-width:0; }
.workspace-topbar { display:contents; }
.workspace-brand { grid-column:1; grid-row:1; align-self:center; justify-content:center; width:clamp(200px,calc(18vw - 20px),236px); padding-inline:18px; }
.right-controls { display:flex; align-items:center; align-self:center; gap:8px; min-width:0; grid-row:1; grid-column:3; }
.project-manager-pane { height:min(76dvh,900px); min-height:0; overflow:hidden; }
.project-switch { display:flex; align-items:center; gap:8px; width:clamp(112px,12vw,170px); min-width:0; height:40px; padding:4px 10px; border:1px solid var(--sy-border,#dfe4ea); border-radius:6px; background:var(--sy-surface-muted,#f6f8fa); color:var(--el-color-primary); cursor:pointer; text-align:left; }
.project-switch:hover { background:var(--el-color-primary-light-9); }
.project-switch:focus-visible { outline:2px solid var(--el-color-primary); outline-offset:2px; }
.project-switch > .el-icon { flex-shrink:0; }
.project-copy { display:flex; flex:1; flex-direction:column; gap:2px; min-width:0; }
.project-label { color:var(--el-text-color-secondary); font-size:10px; }
.project-copy strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; }
.language-switch { display:inline-flex; align-items:center; justify-content:center; flex:0 0 44px; width:44px; height:40px; padding:0; border:1px solid var(--sy-border,#dfe4ea); border-radius:6px; color:var(--el-color-primary); background:var(--sy-surface,#fff); font-family:inherit; cursor:pointer; }
.language-switch:hover { background:var(--el-color-primary-light-9); }
.language-code { font-size:12px; font-weight:600; }
.user-dropdown { min-width:0; }
.user-menu-trigger { display:inline-flex; align-items:center; gap:8px; min-width:110px; max-width:230px; height:40px; padding:4px 8px; border:1px solid var(--sy-border,#dfe4ea); border-radius:6px; color:var(--sy-text,#334155); background:var(--sy-surface,#fff); font-family:inherit; text-align:left; cursor:pointer; }
.user-menu-trigger:hover { background:var(--el-color-primary-light-9); }
.user-avatar { display:inline-flex; align-items:center; justify-content:center; flex:0 0 28px; width:28px; height:28px; border-radius:50%; color:var(--el-color-primary); background:var(--el-color-primary-light-9); }
.user-menu-copy { display:flex; flex:1; flex-direction:column; gap:2px; min-width:0; }
.user-menu-name, .user-menu-role { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.user-menu-name { font-size:12px; font-weight:600; line-height:15px; }
.user-menu-role { color:var(--el-text-color-secondary); font-size:10px; line-height:12px; }
.user-menu-arrow { flex-shrink:0; color:var(--el-text-color-secondary); font-size:11px; }
.capacity-tabs { display:contents; }
.capacity-tabs :deep(> .el-tabs__header) { grid-column:2; grid-row:1; min-width:0; margin:0; }
.capacity-tabs :deep(> .el-tabs__header > .el-tabs__nav-wrap) { min-width:0; }
.capacity-tabs :deep(> .el-tabs__content), .capacity-tabs :deep(> .el-tabs__content > .el-tab-pane) { width:100%; min-width:0; min-height:0; overflow:hidden; }
.capacity-tabs :deep(> .el-tabs__content) { grid-column:1 / -1; grid-row:2; }
.capacity-tabs :deep(> .el-tabs__content > .el-tab-pane) { height:100%; }
.station-layout-pane, .traction-pane, .route-design-pane, .calculation-parameters-pane, .operation-plan-pane, .operation-simulation-pane, .model-solving-pane, .result-analysis-pane { width:100%; height:100%; min-width:0; min-height:0; overflow:hidden; }
@media (max-width:1100px) {
    .capacity-tabs-wrapper { grid-template-columns:minmax(0,1fr) auto; grid-template-rows:40px 40px minmax(0,1fr); }
    .workspace-brand { width:auto; }
    .right-controls { grid-column:2; }
    .capacity-tabs :deep(> .el-tabs__header) { grid-column:1 / -1; grid-row:2; }
    .capacity-tabs :deep(> .el-tabs__content) { grid-row:3; }
}
@media (max-width:768px) { .capacity-main { padding:8px; } .capacity-tabs-wrapper { column-gap:8px; } }
@media (max-width:600px) {
    .capacity-tabs-wrapper { grid-template-columns:minmax(0,1fr); grid-template-rows:36px 40px 40px minmax(0,1fr); }
    .right-controls { grid-column:1; grid-row:2; justify-self:end; }
    .capacity-tabs :deep(> .el-tabs__header) { grid-row:3; }
    .capacity-tabs :deep(> .el-tabs__content) { grid-row:4; }
}
</style>
