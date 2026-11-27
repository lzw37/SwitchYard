import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'
import * as projectAccess from '../components/projects/projectAccess.ts'

const flush = () => new Promise(setImmediate)
function fixture(t, file = './HumpMain.vue', options = {}) {
    const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
    const source = ts.transpileModule(compileScript(descriptor, { id: file }).content, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const exports = {}, cleanup = [], events = [], navigation = [], messages = []
    const storage = options.storage || new Map()
    const auth = vue.reactive({ username: 'test', role: 'Admin', get isAdmin() { return this.role === 'Admin' }, hydrateFromStorage() {}, clearAuth() { this.username = ''; this.role = '' } })
    const locale = vue.ref('zh')
    runInNewContext(source, { exports, console: { error() {} }, window: { removeEventListener() {} }, localStorage: {
        getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
    }, require(name) {
        if (name === 'vue') return { ...vue, onMounted() {}, onBeforeUnmount(fn) { cleanup.push(fn) } }
        if (name === 'vue-i18n') return { useI18n: () => ({ t: key => key, te: () => true, locale }) }
        if (name === 'vue-router') return { useRouter: () => ({ push: path => navigation.push(path), replace: path => navigation.push(path) }) }
        if (name === '@/stores/auth') return { useAuthStore: () => auth }
        if (name === '@/utils/axios') return { default: options.api || { get: async () => ({ data: options.rows || [] }) } }
        if (name === 'element-plus') return { ElMessage: Object.fromEntries(['error', 'success'].map(kind => [kind, message => messages.push({ kind, message })])), ElMessageBox: { confirm: options.confirm || (async () => {}) } }
        if (name === '@/types/pagination') return { DEFAULT_PAGE_SIZES: [10, 20, 50, 100] }
        if (name === '@/components/ui/useViewportSize') return { useViewportSize: () => ({ width: vue.ref(1280) }) }
        if (name === '@/utils/humpMissingReference') return { getHumpMissingReferenceMessage: (_error, key) => key }
        if (name === '@/components/projects/projectAccess') return projectAccess
        if (name === '@element-plus/icons-vue' || name.endsWith('.vue')) return {}
        throw new Error(`Unexpected import ${name}`)
    } })
    const scope = vue.effectScope()
    const props = vue.reactive(options.props || {})
    const state = scope.run(() => exports.default.setup(props, { expose() {}, emit: (...args) => events.push(args) }))
    t.after(() => { cleanup.forEach(fn => fn()); scope.stop() })
    return { state, props, auth, storage, events, navigation, messages, locale, descriptor }
}

function control(f, className) {
    const find = node => node.props?.some(prop => prop.name === 'class' && prop.value?.content.split(' ').includes(className))
        ? node : (node.children || []).map(find).find(Boolean)
    const node = find(f.descriptor.template.ast)
    assert.ok(node, `Missing ${className} control`)
    const result = compileTemplate({ source: node.loc.source, filename: 'HumpMain.vue', id: 'header-test' })
    assert.deepEqual(result.errors, [])
    const compiled = ts.transpileModule(result.code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const mod = { exports: {} }
    new Function('require', 'module', 'exports', compiled)(() => ({ ...vue, resolveComponent: name => ({ name }), withDirectives: vnode => vnode }), mod, mod.exports)
    return mod.exports.render(vue.proxyRefs({ ...f.props, ...f.state }), [])
}

const rows = [{ id: 'A', name: 'Alpha', isActive: 1 }, { id: 'B', name: 'Beta', isActive: 1 }, { id: 'disabled', name: 'Disabled', isActive: 0 }]

test('startup opens instance management, and only an explicit load activates a workspace', async t => {
    const f = fixture(t, undefined, { rows })
    await f.state.initializeInstances()
    assert.equal(f.state.selectedLine.value, null)
    assert.equal(f.state.showInstanceManager.value, true)
    assert.equal(f.state.activeTab.value, 'plan')
    f.state.loadInstance('disabled')
    assert.equal(f.state.selectedLine.value, null)
    f.state.loadInstance('B')
    assert.equal(f.state.selectedLine.value, 'B')
    assert.equal(f.state.showInstanceManager.value, false)
    assert.equal(f.storage.get('hump:current-instance:test'), 'B')
    f.state.unloadInstance()
    await flush()
    assert.equal(f.state.selectedLine.value, null)
    assert.equal(f.state.showInstanceManager.value, true)
    assert.equal(f.storage.has('hump:current-instance:test'), false)
    await f.state.loadInstances()
    assert.equal(f.state.selectedLine.value, null, 'refresh must not silently load the first instance')
})

test('instance restoration is scoped to the module and account and rejects disabled records', async t => {
    const storage = new Map([['hump:current-instance:test', 'B'], ['capacity:current-project:test', 'A'], ['hump:current-instance:other', 'A']])
    const f = fixture(t, undefined, { rows, storage })
    await f.state.initializeInstances()
    assert.equal(f.state.selectedLine.value, 'B')
    assert.equal(f.state.activeTab.value, 'plan')
    assert.equal(f.state.showInstanceManager.value, false)
    storage.set('hump:current-instance:test', 'disabled')
    const disabled = fixture(t, undefined, { rows, storage })
    await disabled.state.initializeInstances()
    assert.equal(disabled.state.selectedLine.value, null)
    assert.equal(disabled.state.showInstanceManager.value, true)
    assert.equal(storage.get('capacity:current-project:test'), 'A')
    assert.equal(storage.get('hump:current-instance:other'), 'A')
})

test('the header buttons open management and toggle language through the actual template bindings', async t => {
    const f = fixture(t, undefined, { rows })
    await f.state.initializeInstances()
    f.state.loadInstance('A')
    f.state.activeTab.value = 'profile'
    await flush()
    control(f, 'instance-switch').props.onClick()
    await flush()
    assert.equal(f.state.showInstanceManager.value, true)
    assert.equal(f.state.activeTab.value, 'profile', 'opening management keeps the active workspace')
    control(f, 'language-switch').props.onClick()
    assert.equal(f.locale.value, 'en')
    assert.equal(f.storage.get('locale'), 'en')
    control(f, 'language-switch').props.onClick()
    assert.equal(f.locale.value, 'zh')
    assert.equal(f.state.userDisplayName.value, 'test')
    f.auth.displayName = '  页面名称  '
    assert.equal(f.state.userDisplayName.value, '页面名称')
    assert.equal(f.storage.get('hump:current-instance:test'), 'A', 'display names do not change remembered-account keys')
    f.auth.displayName = ' '
    assert.equal(f.state.userDisplayName.value, 'test')
    assert.equal(f.state.userDisplayRole.value, 'createUser.roles.admin')
    f.auth.role = 'User'
    assert.equal(f.state.userDisplayRole.value, 'createUser.roles.user')
})

test('instance management occupies the workspace and returning preserves the selected tab', async t => {
    const f = fixture(t, undefined, { rows })
    await f.state.initializeInstances()
    f.state.closeInstanceManager()
    assert.equal(f.state.showInstanceManager.value, true, 'an empty workspace stays in management until an instance is loaded')
    f.state.loadInstance('A')
    f.state.openWorkspaceTab('profile')
    await flush()
    f.state.openInstanceManager()
    await flush()
    assert.equal(f.state.showInstanceManager.value, true)
    f.state.closeInstanceManager()
    assert.equal(f.state.showInstanceManager.value, false)
    assert.equal(f.state.activeTab.value, 'profile')
    f.state.openInstanceManager()
    await flush()
    f.state.openWorkspaceTab('vehicle')
    assert.equal(f.state.showInstanceManager.value, false)
    assert.equal(f.state.activeTab.value, 'vehicle')

    const walk = node => [node, ...(node.children || []).flatMap(walk)]
    const nodes = walk(f.descriptor.template.ast)
    assert.equal(nodes.some(node => node.tag === 'el-dialog'), false, 'the management page cannot be hosted in a modal')
    const management = control(f, 'instance-manager-page')
    assert.equal(management.type, 'section')
})

test('user menu keeps profile and administrator routes, and logout forgets the current instance', async t => {
    const f = fixture(t, undefined, { rows })
    await f.state.initializeInstances()
    f.state.loadInstance('A')
    const menu = control(f, 'user-dropdown')
    for (const command of ['userinfo', 'usermanagement', 'humpInstanceManagement']) menu.props.onCommand(command)
    assert.deepEqual(f.navigation, ['/userinfo', '/usermanagement', '/hump/instancemanagement'])
    menu.props.onCommand('logout')
    assert.equal(f.auth.username, '')
    assert.equal(f.storage.has('hump:current-instance:test'), false)
    assert.equal(f.navigation.at(-1), '/login')
})

test('metadata refresh preserves the loaded instance and drafts on deletion or network failure', async t => {
    let latest = rows, fail = false
    const f = fixture(t, undefined, { api: { get: async () => {
        if (fail) throw new Error('offline')
        return { data: latest }
    } } })
    await f.state.initializeInstances()
    f.state.loadInstance('A')
    latest = [rows[1]]
    await f.state.loadInstances()
    assert.equal(f.state.selectedLine.value, 'A')
    assert.equal(f.state.currentInstance.value.name, 'Alpha')
    fail = true
    await f.state.loadInstances()
    assert.equal(f.state.selectedLine.value, 'A')
    assert.equal(f.state.lines.value[0].id, 'B')
    fail = false
    await f.state.loadInstances({ preserveSelection: false })
    assert.equal(f.state.selectedLine.value, null, 'a confirmed local edit can unload an inaccessible instance')
    assert.equal(f.state.showInstanceManager.value, true)
})

test('late instance responses cannot replace a more recent refresh', async t => {
    const requests = []
    const f = fixture(t, undefined, { api: { get: () => new Promise(resolve => requests.push(resolve)) } })
    const first = f.state.loadInstances(), second = f.state.loadInstances()
    requests[1]({ data: [rows[1]] })
    await second
    f.state.loadInstance('B')
    requests[0]({ data: [rows[0]] })
    await first
    assert.equal(f.state.selectedLine.value, 'B')
    assert.equal(f.state.currentInstance.value.name, 'Beta')
})

test('instance management emits explicit loads and refuses inactive or refreshing choices', async t => {
    const f = fixture(t, './HumpInstanceManager.vue', { props: { instances: rows, currentInstance: rows[0], parentLoading: false } })
    f.state.loadInstance(rows[2])
    assert.equal(f.events.length, 0)
    f.props.parentLoading = true
    f.state.loadInstance(rows[1])
    assert.equal(f.events.length, 0)
    f.props.parentLoading = false
    f.state.loadInstance(rows[1])
    assert.deepEqual(f.events, [['load', 'B']])
})

test('instance edits and deletion notify the header so its current name and scope stay in sync', async t => {
    const calls = []
    const f = fixture(t, './HumpInstanceManager.vue', {
        api: {
            get: async () => ({ data: { items: rows, pageNumber: 1, pageSize: 10, totalCount: rows.length } }),
            put: async (url, payload) => { calls.push({ url, payload }); return { data: 'ok' } },
            delete: async (url, config) => { calls.push({ url, config }); return { data: 'ok' } },
        },
        props: { instances: rows, currentInstance: rows[0] },
    })
    f.state.formRef.value = { clearValidate() {}, validate: async () => true }
    f.state.openEdit(rows[0])
    f.state.formData.name = 'Renamed'
    await f.state.handleSubmit()
    assert.equal(calls[0].url, '/Hump/EditInstance')
    assert.equal(calls[0].payload.name, 'Renamed')
    assert.equal(f.events[0][0], 'instancesChanged')
    await f.state.deleteInstance('A')
    assert.equal(calls[1].url, '/Hump/DeleteInstance')
    assert.equal(calls[1].config.params.id, 'A')
    assert.deepEqual(f.events.slice(1), [['deleted', 'A'], ['instancesChanged']])
})

test('browsing and searching instance details across pages never loads a different instance', async t => {
    const records = Array.from({ length: 25 }, (_, i) => ({ id: `id-${i}`, name: `Instance ${i}`, owner: i === 24 ? 'Alice' : 'Bob', isActive: 1 }))
    const f = fixture(t, './HumpInstanceManager.vue', { props: { instances: records, currentInstance: records[0] } })
    f.state.selectRow(records[12])
    assert.equal(f.state.selectedInstance.value.id, 'id-12')
    assert.equal(f.props.currentInstance.id, 'id-0')
    assert.equal(f.events.length, 0)
    f.state.pagination.pageNumber = 2
    f.state.filter.value = '  ALICE  '
    await flush()
    assert.equal(f.state.pagination.pageNumber, 1)
    assert.equal(f.state.pagedInstances.value.length, 1)
    assert.equal(f.state.pagedInstances.value[0].id, 'id-24')
    for (const query of ['id-24', 'Instance 24']) {
        f.state.filter.value = query
        assert.equal(f.state.filteredInstances.value[0].id, 'id-24')
    }
    assert.equal(f.events.length, 0)
    f.state.loadInstance(records[24])
    assert.deepEqual(f.events, [['load', 'id-24']])
})

test('creation and copying select new details while retaining the loaded instance', async t => {
    const f = fixture(t, './HumpInstanceManager.vue', {
        props: { instances: rows, currentInstance: rows[0] },
        api: { post: async url => ({ data: { ...rows[0], id: url.includes('Copy') ? 'copy' : 'created' } }) },
    })
    f.state.formRef.value = { clearValidate() {}, validate: async () => true }
    f.state.openCreate()
    f.state.formData.name = 'Created'
    await f.state.handleSubmit()
    assert.equal(f.state.selectedId.value, 'created')
    f.props.instances = [{ ...rows[0], id: 'created' }, ...rows]
    await flush()
    assert.equal(f.state.selectedInstance.value.id, 'created')
    f.state.copyFormRef.value = { clearValidate() {}, validate: async () => true }
    f.state.openCopy(rows[0])
    await f.state.handleCopy()
    assert.equal(f.state.selectedId.value, 'copy')
    assert.equal(f.props.currentInstance.id, 'A')
    assert.equal(f.events.some(([name]) => name === 'load'), false)
})

test('shared Hump users can edit metadata without sending owner and cannot delete a complete project', async t => {
    const project = { id: 'A', name: 'Shared', owner: 'other', ownerDisplayName: 'Other User', isActive: 1, canManage: false, canDelete: false }
    const writes = []
    const f = fixture(t, './HumpInstanceManager.vue', {
        props: { instances: [project], currentInstance: project },
        api: { put: async (url, body) => { writes.push({ url, body }); return { data: 'ok' } }, delete: () => assert.fail('shared users must not delete the project') },
    })
    f.state.openEdit(project)
    f.state.formData.owner = 'forged-owner'
    await f.state.editInstance()
    assert.equal(writes.length, 1)
    assert.equal('owner' in writes[0].body, false)
    assert.equal(f.state.selectedAccess.value.canManage, false, 'server flags override even an admin account fixture')
    assert.equal(f.state.ownerLabel(project), 'Other User（other）')
    await f.state.deleteInstance('A')
    f.state.confirmDelete(project)
})

test('transferring a loaded Hump project requires confirmation and applies ownership loss even if refresh fails', async t => {
    const project = { id: 'A', name: 'Current', owner: 'test', isActive: 1, canManage: true, canDelete: true }
    let reject = false, prompts = 0, failRefresh = false
    const f = fixture(t, undefined, {
        api: { get: async () => { if (failRefresh) throw new Error('offline'); return { data: [project] } } },
        confirm: async () => { prompts++; if (reject) throw new Error('cancel') },
    })
    await f.state.initializeInstances()
    f.state.loadInstance('A')
    reject = true
    assert.equal(await f.state.beforeProjectUnavailable('A'), false)
    assert.equal(f.state.selectedLine.value, 'A')
    reject = false
    assert.equal(await f.state.beforeProjectUnavailable('A'), true)
    assert.equal(prompts, 2)
    const manager = fixture(t, './HumpInstanceManager.vue', { props: { instances: [project], currentInstance: project, beforeProjectUnavailable: f.state.beforeProjectUnavailable } })
    manager.auth.role = 'User'
    assert.equal(await manager.state.beforeOwnerChange('A', 'other'), true)
    failRefresh = true
    const changed = { ...project, owner: 'other', canManage: false, canDelete: false }
    manager.state.handleOwnerChanged({ project: { id: 'A', owner: 'other', canManage: false, canDelete: false }, data: changed })
    assert.equal(manager.events[0][1], 'A')
    f.state.handleInstancesChanged('A', changed)
    assert.equal(f.state.selectedLine.value, null)
    assert.equal(f.state.lines.value.length, 0)
    await flush()
    assert.equal(f.state.lines.value.length, 0)
    assert.equal(f.state.showInstanceManager.value, true)
    manager.props.beforeProjectUnavailable = undefined
    assert.equal(await manager.state.beforeOwnerChange('A', 'other'), false, 'missing guard cannot silently confirm losing the current workspace')
})

test('administrator Hump ownership updates preserve the current project and immediately update its owner label', async t => {
    const project = { id: 'A', name: 'Current', owner: 'test', isActive: 1, canManage: true, canDelete: true }
    let fail = false
    const f = fixture(t, undefined, { api: { get: async () => { if (fail) throw new Error('offline'); return { data: [project] } } } })
    await f.state.initializeInstances()
    f.state.loadInstance('A')
    fail = true
    f.state.handleInstancesChanged(undefined, { ...project, owner: 'other', ownerDisplayName: 'Other' })
    await flush()
    assert.equal(f.state.selectedLine.value, 'A')
    assert.equal(f.state.currentInstance.value.ownerDisplayName, 'Other')
})

test('admin Hump list ignores stale pagination responses after ownership changes and editing never resends owner', async t => {
    const project = { id: 'A', name: 'Old', owner: 'test', isActive: 1, canManage: true, canDelete: true }
    const pending = [], writes = []
    const f = fixture(t, '../views/HumpInstanceManagement.vue', {
        api: {
            get: () => new Promise(resolve => pending.push(resolve)),
            put: async (url, body) => { writes.push({ url, body }); return { data: 'ok' } },
        },
    })
    const first = f.state.loadInstances()
    const changed = { ...project, owner: 'Other', ownerDisplayName: 'New Owner' }
    f.state.instances.value = [project]
    f.state.handleOwnerChanged({ project: { id: 'A', owner: 'Other', canManage: true, canDelete: true }, data: changed })
    pending[0]({ data: { items: [project], totalCount: 1, pageNumber: 1, pageSize: 10 } })
    await first
    assert.equal(f.state.instances.value[0].owner, 'Other')
    assert.equal(f.state.loading.value, true)
    pending[1]({ data: { items: [changed], totalCount: 1, pageNumber: 1, pageSize: 10 } })
    await flush()
    f.state.openEdit(changed)
    f.state.formRef.value = { validate: async () => true }
    f.state.formData.owner = 'forged-id'
    const saving = f.state.handleSubmit()
    await flush()
    assert.equal('owner' in writes[0].body, false)
    pending[2]({ data: { items: [changed], totalCount: 1, pageNumber: 1, pageSize: 10 } })
    await saving
    assert.equal(f.state.loading.value, false)
})
