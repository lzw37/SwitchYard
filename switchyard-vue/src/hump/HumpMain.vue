<template>
    <section class="hump-main">
        <div ref="tabsHostRef" class="hump-tabs-wrapper">
            <div class="hump-main-toolbar">
                <WorkspaceBrand name="Switchyard.Hump" class="workspace-brand" />
                <div ref="tabSlotRef" class="tab-nav-slot">
                    <div v-show="!tabsInDropdown" class="main-tab-nav" role="tablist">
                        <button v-for="tab in mainTabs" :key="tab.name" type="button" class="main-tab-button"
                            :class="{ 'is-active': !showInstanceManager && activeTab === tab.name }" role="tab"
                            :disabled="!hasSelectedInstance"
                            :aria-selected="!showInstanceManager && activeTab === tab.name" @click="openWorkspaceTab(tab.name)">
                            {{ tab.label }}
                        </button>
                    </div>
                    <div v-show="tabsInDropdown" class="tab-dropdown-control">
                        <el-select v-model="activeTab" class="tab-select" :placeholder="activeTabLabel" :disabled="!hasSelectedInstance" @change="openWorkspaceTab">
                            <el-option v-for="tab in mainTabs" :key="tab.name" :label="tab.label" :value="tab.name" />
                        </el-select>
                    </div>
                </div>
                <div class="right-controls">
                    <button class="instance-switch" :class="{ 'is-active': showInstanceManager }" type="button" :title="currentInstance ? `${currentInstance.name} · ${currentInstance.id}` : t('humpMain.buttons.instanceManager')"
                        :aria-label="t('humpMain.buttons.instanceManager')" :aria-pressed="showInstanceManager" @click="openInstanceManager">
                        <el-icon><FolderOpened /></el-icon>
                        <span class="instance-copy"><span class="instance-label">{{ t('humpMain.instances.current') }}</span><strong>{{ currentInstance?.name || t('humpMain.placeholders.selectInstance') }}</strong></span>
                        <el-icon><ArrowRight /></el-icon>
                    </button>
                    <button class="language-switch" type="button" :aria-label="t(currentLocale === 'zh' ? 'common.language.en' : 'common.language.zh')"
                        :title="t(currentLocale === 'zh' ? 'common.language.en' : 'common.language.zh')" @click="switchLanguage(currentLocale === 'zh' ? 'en' : 'zh')">
                        <span class="language-code">{{ currentLocale === 'zh' ? 'EN' : '中' }}</span>
                    </button>
                    <el-dropdown class="user-dropdown" @command="handleUserMenuCommand">
                        <button class="user-menu-trigger" type="button" :aria-label="`${userDisplayName} · ${userDisplayRole}`" :title="`${userDisplayName} · ${userDisplayRole}`">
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
                                <el-dropdown-item v-if="authStore.isAdmin" command="humpInstanceManagement">
                                    {{ t('humpMain.menu.instanceManagement') }}
                                </el-dropdown-item>
                                <el-dropdown-item>
                                    <a class="tutorial-link" href="https://www.bilibili.com/video/BV1gMRmBRER9" target="_blank" rel="noopener noreferrer">{{ t('humpMain.tutorial') }}</a>
                                </el-dropdown-item>
                                <el-dropdown-item divided command="logout">
                                    {{ t('common.userMenu.logout') }}
                                </el-dropdown-item>
                            </el-dropdown-menu>
                        </template>
                    </el-dropdown>
                </div>
            </div>
            <div ref="tabMeasureRef" class="tab-measure" aria-hidden="true">
                <span v-for="tab in mainTabs" :key="tab.name" class="tab-measure-item">{{ tab.label }}</span>
            </div>
            <section v-show="showInstanceManager" class="instance-manager-page" :aria-label="t('humpMain.dialogs.instanceManagerTitle')">
                <div class="instance-manager-heading">
                    <h2>{{ t('humpMain.dialogs.instanceManagerTitle') }}</h2>
                    <el-button :disabled="!hasSelectedInstance" @click="closeInstanceManager">{{ t('humpMain.instances.back') }}</el-button>
                </div>
                <HumpInstanceManager :instances="lines" :current-instance="currentInstance" :parent-loading="loadingInstances" :unavailable="!!unavailableInstance" :before-project-unavailable="beforeProjectUnavailable"
                    @refresh="loadInstances" @load="loadInstance" @unload="unloadInstance" @instances-changed="handleInstancesChanged" @deleted="handleInstanceDeleted" />
            </section>
            <el-tabs v-show="!showInstanceManager" v-model="activeTab" class="hump-main-tabs">
                <el-tab-pane :label="getTabLabel('plan')" name="plan" lazy>
                    <HumpLayout v-if="hasSelectedInstance" :selectedInstanceId="selectedLine"
                        :activation-key="tabActivationKeys.plan" />
                    <el-empty v-else :description="t('humpMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="getTabLabel('vehicle')" name="vehicle" lazy>
                    <template v-if="hasSelectedInstance">
                        <el-card class="param-card" shadow="hover">
                            <h3>{{ t('humpMain.headings.wagonParams') }}</h3>
                            <Wagon :selectedInstanceId="selectedLine" />
                        </el-card>
                        <el-card class="param-card" shadow="hover">
                            <h3>{{ t('humpMain.headings.calcCondition') }}</h3>
                            <HumpCalculationCondition :selectedInstanceId="selectedLine"
                                :activation-key="tabActivationKeys.vehicle" />
                        </el-card>
                    </template>
                    <el-empty v-else :description="t('humpMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="getTabLabel('profile')" name="profile" lazy>
                    <HumpSlopeDesigner v-if="hasSelectedInstance" :selectedInstanceId="selectedLine"
                        :activation-key="tabActivationKeys.profile" />
                    <el-empty v-else :description="t('humpMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="getTabLabel('release')" name="release" lazy>
                    <HumpHeadwayCheck v-if="hasSelectedInstance" :selectedInstanceId="selectedLine"
                        :activation-key="tabActivationKeys.release" />
                    <el-empty v-else :description="t('humpMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="getTabLabel('simulation')" name="simulation" lazy>
                    <HumpSim v-if="hasSelectedInstance" :selectedInstanceId="selectedLine"
                        :activation-key="tabActivationKeys.simulation" />
                    <el-empty v-else :description="t('humpMain.placeholders.selectInstance')" />
                </el-tab-pane>
                <el-tab-pane :label="getTabLabel('simulation3d')" name="simulation3d" lazy>
                    <HumpSim3D v-if="activeTab === 'simulation3d' && hasSelectedInstance" :selectedInstanceId="selectedLine" />
                    <el-empty v-else-if="activeTab === 'simulation3d'" :description="t('humpMain.placeholders.selectInstance')" />
                </el-tab-pane>
            </el-tabs>
        </div>
    </section>
</template>

<script lang="ts" setup>
import { ref, onMounted, computed, defineAsyncComponent, nextTick, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import axios from '@/utils/axios'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import { ArrowDown, ArrowRight, FolderOpened, User } from '@element-plus/icons-vue'
import WorkspaceBrand from '@/components/ui/WorkspaceBrand.vue'
import HumpLayout from './HumpLayout.vue';
import HumpSlopeDesigner from './HumpSlopeDesigner.vue';
import Wagon from './Wagon.vue';
import HumpCalculationCondition from './HumpCalculationCondition.vue';
import HumpHeadwayCheck from './HumpHeadwayCheck.vue';
import HumpSim from './HumpSim.vue';
import HumpInstanceManager from './HumpInstanceManager.vue';

const HumpSim3D = defineAsyncComponent(() => import('./HumpSim3D.vue'))

const router = useRouter()
const { t, locale } = useI18n()
const authStore = useAuthStore()

authStore.hydrateFromStorage()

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

type RefreshableTabName = 'plan' | 'vehicle' | 'profile' | 'release' | 'simulation'

const activeTab = ref('plan')
const selectedLine = ref<string | null>(null)
const lines = ref<HumpInstance[]>([])
const unavailableInstance = ref<HumpInstance | null>(null)
const currentInstance = computed(() => lines.value.find(item => item.id === selectedLine.value) || unavailableInstance.value)
watch(selectedLine, () => { unavailableInstance.value = null }, { flush: 'sync' })
const showInstanceManager = ref(false)
const loadingInstances = ref(false)
const tabsHostRef = ref<HTMLElement | null>(null)
const tabSlotRef = ref<HTMLElement | null>(null)
const tabMeasureRef = ref<HTMLElement | null>(null)
const tabsInDropdown = ref(false)
const tabActivationKeys = ref<Record<RefreshableTabName, number>>({
    plan: 0,
    vehicle: 0,
    profile: 0,
    release: 0,
    simulation: 0,
})
const activeLines = computed(() => lines.value.filter((item) => Number(item.isActive) === 1))
const hasSelectedInstance = computed(() => Boolean(selectedLine.value))
const instanceStorageKey = `hump:current-instance:${authStore.username.trim().toLowerCase()}`
let restoreStoredInstance = true
watch(selectedLine, id => {
    try {
        if (id) localStorage.setItem(instanceStorageKey, id)
        else localStorage.removeItem(instanceStorageKey)
    } catch { /* Instance selection also works when browser storage is unavailable. */ }
}, { flush: 'sync' })

function loadInstance(id: string) {
    if (loadingInstances.value || !activeLines.value.some(item => item.id === id)) return
    const refreshCurrentPlan = selectedLine.value === id && activeTab.value === 'plan'
    restoreStoredInstance = false
    selectedLine.value = id
    activeTab.value = 'plan'
    if (refreshCurrentPlan) bumpTabActivationKey('plan')
    showInstanceManager.value = false
}
function unloadInstance() {
    restoreStoredInstance = false
    selectedLine.value = null
    activeTab.value = 'plan'
    showInstanceManager.value = true
}
function openInstanceManager() {
    showInstanceManager.value = true
    void loadInstances()
}
function closeInstanceManager() {
    if (hasSelectedInstance.value) showInstanceManager.value = false
}
function openWorkspaceTab(name: string) {
    if (!hasSelectedInstance.value) return
    activeTab.value = name
    showInstanceManager.value = false
}
async function beforeProjectUnavailable(id: string) {
    if (selectedLine.value !== id) return true
    try {
        await ElMessageBox.confirm(t('projectAccess.leaveConfirm'), t('projectAccess.leaveTitle'), {
            type: 'warning', confirmButtonText: t('common.confirm'), cancelButtonText: t('common.cancel'),
        })
        return selectedLine.value === id
    } catch { return false }
}
function handleInstancesChanged(confirmedProjectId?: string, updatedProject?: HumpInstance) {
    if (updatedProject) lines.value = updatedProject.canManage === false
        ? lines.value.filter(project => project.id !== updatedProject.id)
        : lines.value.map(project => project.id === updatedProject.id ? updatedProject : project)
    if (updatedProject?.canManage === false && updatedProject.id === confirmedProjectId && selectedLine.value === confirmedProjectId) unloadInstance()
    void loadInstances({ preserveSelection: false })
}
function handleInstanceDeleted(id: string) { if (selectedLine.value === id) unloadInstance() }
const mainTabs = computed(() => [
    { name: 'plan', label: t('humpMain.tabs.plan') },
    { name: 'vehicle', label: t('humpMain.tabs.vehicle') },
    { name: 'profile', label: t('humpMain.tabs.profile') },
    { name: 'release', label: t('humpMain.tabs.release') },
    { name: 'simulation', label: t('humpMain.tabs.simulation') },
    { name: 'simulation3d', label: t('humpMain.tabs.simulation3d') },
])
const activeTabLabel = computed(() => getTabLabel(activeTab.value))
const userDisplayName = computed(() => authStore.displayName?.trim() || authStore.username.trim() || t('common.userMenu.guest'))
const userDisplayRole = computed(() => {
    const role = authStore.role.trim()
    if (!role) return t('createUser.roles.user')

    const normalizedRole = role.toLowerCase()
    if (normalizedRole === 'admin') return t('createUser.roles.admin')
    if (normalizedRole === 'user') return t('createUser.roles.user')

    return role
})

// Current language
const currentLocale = computed(() => locale.value)

const getTabLabel = (tabName: string) => {
    return mainTabs.value.find((tab) => tab.name === tabName)?.label || tabName
}

const bumpTabActivationKey = (tabName: RefreshableTabName) => {
    tabActivationKeys.value[tabName] += 1
}

const updateTabDisplayMode = () => {
    nextTick(() => {
        const hostWidth = Math.floor(tabSlotRef.value?.clientWidth || tabsHostRef.value?.clientWidth || 0)
        const measureItems = Array.from(tabMeasureRef.value?.children || []) as HTMLElement[]

        if (hostWidth <= 0 || measureItems.length === 0) {
            tabsInDropdown.value = false
            return
        }

        const availableWidth = Math.max(0, hostWidth - 8)
        let visibleCount = 0
        let usedWidth = 0

        for (const item of measureItems) {
            const itemWidth = Math.ceil(item.getBoundingClientRect().width)
            if (usedWidth + itemWidth > availableWidth) break
            usedWidth += itemWidth
            visibleCount += 1
        }

        tabsInDropdown.value = visibleCount < 2
    })
}

// Switch language
function switchLanguage(lang: string) {
    locale.value = lang
    localStorage.setItem('locale', lang)
}

const handleUserMenuCommand = (command: string) => {
    if (command === 'userinfo') {
        router.push('/userinfo')
        return
    }

    if (command === 'usermanagement') {
        router.push('/usermanagement')
        return
    }

    if (command === 'humpInstanceManagement') {
        router.push('/hump/instancemanagement')
        return
    }

    if (command === 'logout') {
        unloadInstance()
        authStore.clearAuth()
        ElMessage.success(t('common.userMenu.loggedOut'))
        router.replace('/login')
    }
}

// Load instance list
let instanceLoadVersion = 0
const loadInstances = async (options?: { preserveSelection?: boolean }) => {
    const version = ++instanceLoadVersion
    loadingInstances.value = true
    try {
        const response = await axios.get<HumpInstance[]>('/Hump/GetInstances')
        if (version !== instanceLoadVersion) return
        const previousSelection = currentInstance.value
        lines.value = (response.data || []).map((item) => ({
            ...item,
            isActive: Number(item.isActive ?? 1),
        }))

        if (restoreStoredInstance) {
            restoreStoredInstance = false
            let storedId: string | null = null
            try { storedId = localStorage.getItem(instanceStorageKey) } catch { /* Storage is optional. */ }
            selectedLine.value = activeLines.value.find(item => item.id === storedId)?.id || null
            if (!selectedLine.value) {
                try { localStorage.removeItem(instanceStorageKey) } catch { /* Storage is optional. */ }
            }
        }
        if (selectedLine.value && !activeLines.value.some(item => item.id === selectedLine.value)) {
            // Refreshing metadata must not discard unfinished work in a retained tab.
            if (options?.preserveSelection !== false) unavailableInstance.value = previousSelection
            else unloadInstance()
        } else unavailableInstance.value = null
    } catch (error: any) {
        if (version !== instanceLoadVersion) return
        console.error('Failed to load instances:', error)
        if (error?.response?.status !== 401) {
            ElMessage.error(t('humpMain.messages.loadInstancesError'))
        }
    } finally {
        if (version === instanceLoadVersion) loadingInstances.value = false
    }
}

async function initializeInstances() {
    await loadInstances()
    if (!selectedLine.value) showInstanceManager.value = true
}

// Load instances when component is mounted
let tabsResizeObserver: ResizeObserver | null = null

onMounted(() => {
    void initializeInstances()
    updateTabDisplayMode()

    nextTick(() => {
        if (typeof ResizeObserver !== 'undefined' && tabsHostRef.value) {
            tabsResizeObserver = new ResizeObserver(() => updateTabDisplayMode())
            tabsResizeObserver.observe(tabsHostRef.value)
            if (tabSlotRef.value) tabsResizeObserver.observe(tabSlotRef.value)
            if (tabMeasureRef.value) tabsResizeObserver.observe(tabMeasureRef.value)
        } else {
            window.addEventListener('resize', updateTabDisplayMode)
        }
    })
})

onBeforeUnmount(() => {
    instanceLoadVersion++
    if (tabsResizeObserver) {
        tabsResizeObserver.disconnect()
        tabsResizeObserver = null
    }
    window.removeEventListener('resize', updateTabDisplayMode)
})

watch(currentLocale, () => {
    updateTabDisplayMode()
})

watch(activeTab, (newTab, oldTab) => {
    void loadInstances()
    if (!newTab || newTab === oldTab || newTab === 'simulation3d') return
    bumpTabActivationKey(newTab as RefreshableTabName)
})
</script>

<style scoped lang="css">
.hump-main {
    --hump-toolbar-height: 40px;
    --hump-page-padding: 12px;
    --hump-simulation-height: calc(100dvh - var(--hump-toolbar-height) - var(--hump-page-padding) - var(--hump-page-padding) - 10px);
    width: 100%;
    min-height: 100dvh;
    padding: var(--hump-page-padding) 16px;
    background-color: white;
    box-sizing: border-box;
    overflow-x: hidden;
    overflow-y: auto;
}

.tutorial-link, .tutorial-link:hover { color:inherit; background:transparent; padding:0; text-decoration:none; }

.hump-tabs-wrapper {
    position: relative;
    width: 100%;
    min-width: 0;
    max-width: 100%;
}

.hump-main-toolbar {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px 16px;
    width: 100%;
    margin-bottom: 10px;
}

.workspace-brand { --workspace-brand-color:#1f3a68; grid-column:1; grid-row:1; justify-content:center; width:clamp(200px,calc(18vw - 20px),236px); padding-inline:18px; }

.tab-nav-slot {
    grid-column: 2;
    grid-row: 1;
    display: flex;
    align-self: stretch;
    align-items: flex-end;
    min-width: 0;
    overflow: hidden;
    box-shadow: inset 0 -2px 0 var(--el-border-color-light, #e4e7ed);
}

.main-tab-nav {
    display: flex;
    align-items: flex-end;
    min-width: 0;
    max-width: 100%;
    height: 40px;
    overflow-x: auto;
    overflow-y: hidden;
    white-space: nowrap;
    scrollbar-width: thin;
}

.main-tab-button {
    flex: 0 0 auto;
    height: 40px;
    padding: 0 20px;
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: #303133;
    font: inherit;
    font-size: 14px;
    font-weight: 500;
    line-height: 40px;
    white-space: nowrap;
    cursor: pointer;
}

.main-tab-button:hover {
    color: #409eff;
}

.main-tab-button.is-active {
    color: #409eff;
    border-bottom-color: #409eff;
}

.tab-dropdown-control {
    display: flex;
    justify-content: center;
    align-items: center;
    width: 100%;
    min-width: 0;
}

.tab-select {
    width: min(320px, 100%);
}

.tab-measure {
    position: absolute;
    left: 0;
    top: 0;
    height: 0;
    overflow: hidden;
    visibility: hidden;
    white-space: nowrap;
    pointer-events: none;
}

.tab-measure-item {
    display: inline-flex;
    align-items: center;
    height: 40px;
    padding: 0 20px;
    box-sizing: border-box;
    color: #303133;
    font-size: 14px;
    font-weight: 500;
}

.main-tab-button:disabled { cursor:default; opacity:.55; }
.right-controls { display:flex; align-items:center; justify-content:flex-end; gap:8px; min-width:0; grid-column:3; grid-row:1; }
.instance-switch { display:flex; align-items:center; gap:8px; width:clamp(112px,12vw,170px); min-width:0; height:40px; padding:4px 10px; border:1px solid #dcdfe6; border-radius:6px; background:#fff; color:#409eff; font-family:inherit; cursor:pointer; text-align:left; }
.instance-switch:hover, .instance-switch.is-active { border-color:#c6e2ff; background:#ecf5ff; }
.instance-switch > .el-icon { flex-shrink:0; }
.instance-copy { display:flex; flex:1; flex-direction:column; gap:2px; min-width:0; }
.instance-label { color:#909399; font-size:10px; }
.instance-copy strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; }
.language-switch { display:inline-flex; align-items:center; justify-content:center; flex:0 0 44px; width:44px; height:40px; padding:0; border:1px solid #dcdfe6; border-radius:6px; color:#409eff; background:#fff; font-family:inherit; cursor:pointer; }
.language-switch:hover { border-color:#c6e2ff; background:#ecf5ff; }
.language-code { font-size:12px; font-weight:600; }
.user-dropdown { display:inline-flex; min-width:0; }
.user-menu-trigger { display:inline-flex; align-items:center; gap:8px; min-width:110px; max-width:230px; height:40px; padding:4px 8px; border-radius:6px; border:1px solid #c9d8ea; background:linear-gradient(180deg,#f9fbff 0%,#eef4fb 100%); color:#1f3a68; font-family:inherit; text-align:left; cursor:pointer; transition:all .2s ease; }
.user-menu-trigger:hover { border-color:#8eb0d8; background:linear-gradient(180deg,#ffffff 0%,#e8f1fb 100%); }
.user-avatar { display:inline-flex; align-items:center; justify-content:center; flex:0 0 28px; width:28px; height:28px; border-radius:50%; color:#24528a; background:#f0f6ff; }
.user-menu-copy { display:flex; flex:1; flex-direction:column; gap:2px; min-width:0; }
.user-menu-name, .user-menu-role { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.user-menu-name { font-size:12px; font-weight:600; line-height:15px; }
.user-menu-role { color:#24528a; font-size:10px; line-height:12px; }
.user-menu-arrow { flex-shrink:0; color:#24528a; font-size:11px; }
.instance-switch:focus-visible, .language-switch:focus-visible, .user-menu-trigger:focus-visible { outline:2px solid #409eff; outline-offset:2px; }

.hump-main-tabs {
    margin: 0 auto;
    min-width: 0;
    max-width: 100%;
}
.instance-manager-page { display:flex; flex-direction:column; gap:16px; height:var(--hump-simulation-height); min-height:0; }
.instance-manager-heading { display:flex; flex:0 0 auto; align-items:center; justify-content:space-between; gap:12px; }
.instance-manager-heading h2 { margin:0; color:#303133; font-size:16px; font-weight:600; }

.hump-main-tabs> :deep(.el-tabs__header) {
    display: none;
}

.hump-main-tabs> :deep(.el-tabs__header .el-tabs__nav-wrap) {
    min-width: 0;
}

.hump-main-tabs> :deep(.el-tabs__content) {
    min-width: 0;
}

.hump-main-tabs :deep(#pane-simulation3d) {
    height: var(--hump-simulation-height);
    max-height: var(--hump-simulation-height);
    min-height: 0;
    overflow: hidden;
}

el-card {
    padding: 18px;
}

.plan-top {
    display: flex;
    justify-content: flex-start;
    gap: 12px;
    margin-bottom: 12px;
}

.plan-graphic {
    margin-bottom: 14px;
}

.graphic-placeholder {
    height: 300px;
    border: 2px dashed #d6e5ef;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #5d6d7a;
    background: linear-gradient(180deg, #ffffff 0%, #fbfdff 100%);
}

.plan-subtabs {
    margin-top: 12px;
}

.param-card {
    margin-bottom: 24px;
    max-width: 100%;
    overflow-x: auto;
}

@media (max-width:1100px) {
    .hump-main { --hump-toolbar-height:90px; }
    .hump-main-toolbar { grid-template-columns:minmax(0,1fr) auto; grid-template-rows:40px 40px; }
    .workspace-brand { width:auto; }
    .right-controls { grid-column:2; }
    .tab-nav-slot { grid-column:1 / -1; grid-row:2; }
}
@media (max-width:768px) {
    .hump-main { --hump-page-padding:8px; padding:var(--hump-page-padding) 8px; }
    .hump-main-toolbar { column-gap:8px; }
    .main-tab-button, .tab-measure-item { padding:0 14px; }
}
@media (max-width:600px) {
    .hump-main { --hump-toolbar-height:136px; }
    .hump-main-toolbar { grid-template-columns:minmax(0,1fr); grid-template-rows:36px 40px 40px; }
    .right-controls { grid-column:1; grid-row:2; }
    .tab-nav-slot { grid-column:1; grid-row:3; }
    .tab-select { width:100%; }
}
</style>
