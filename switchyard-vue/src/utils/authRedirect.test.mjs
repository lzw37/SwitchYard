import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from '@vue/compiler-sfc'
import axios from 'axios'
import ts from 'typescript'
import { computed, reactive, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { getLoginUrl, sanitizeRedirect } from './authRedirect.ts'

// Run the production guards, interceptors and form handlers with isolated I/O.
function load(file, bindings, exports = []) {
    let source = readFileSync(new URL(file, import.meta.url), 'utf8')
    if (file.endsWith('.vue')) source = parse(source).descriptor.scriptSetup.content
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    source = ast.statements.filter(node => !ts.isImportDeclaration(node) && !ts.isExportAssignment(node))
        .map(node => node.getFullText(ast)).join('\n').replaceAll('import.meta.env.BASE_URL', "'/'")
    const code = ts.transpile(source, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext })
    return new Function(...Object.keys(bindings), `${code}\nreturn { ${exports.join(', ')} }`)(...Object.values(bindings))
}

const destination = '/capacity?instance=42&name=%E7%AB%99%E5%9C%BA&next=a%26b#route-3'
const messages = { success() {}, warning() {}, error() {} }
const i18n = { global: { t: key => key, locale: { value: 'zh' } } }

test('return URL preserves the full route, query encoding and anchor across deployments', () => {
    for (const base of ['/', '/switchyard/', '/switchyard']) {
        const prefix = base.replace(/\/$/, '')
        const location = new URL(`https://example.test${prefix}${destination}`)
        const login = new URL(getLoginUrl(location, base), location)
        assert.equal(login.pathname, `${prefix}/login`)
        assert.equal(login.searchParams.get('redirect'), destination)
        assert.equal(sanitizeRedirect(login.searchParams.get('redirect')), destination)
    }
    assert.equal(getLoginUrl(new URL('https://example.test/switchyard'), '/switchyard/'), '/switchyard/login?redirect=%2F')
})

test('unsafe, missing and authentication destinations fall back to home', () => {
    for (const value of [undefined, null, [], ['/capacity'], '', 'capacity', 'https://other.test',
        '//other.test', '/\\other.test', '/capacity\\x', '/\n/other.test', 'javascript:alert(1)',
        '/login?redirect=/capacity', '/LOGIN/#x', '/createuser']) {
        assert.equal(sanitizeRedirect(value), '/', String(value))
    }
    assert.equal(sanitizeRedirect('/hump?name=abc#simulation'), '/hump?name=abc#simulation')
})

function interceptorFixture({ path = destination, refreshExpired = true, refreshFails = false, refreshPayload = {} } = {}) {
    const redirects = [], errors = []
    const location = new URL(path, 'https://example.test')
    location.replace = value => redirects.push(value)
    const store = {
        token: 'expired-token', tokenType: 'Bearer', refreshToken: 'refresh-token',
        username: 'original-account', displayName: 'Original Display', role: 'User', mustChangePassword: false,
        hydrateFromStorage() {},
        setAuth(payload) { Object.assign(this, payload) },
        clearAuth() { this.token = '' },
        isTokenExpired: () => true,
        isRefreshTokenExpired: () => refreshExpired,
    }
    const client = axios.create()
    const refreshClient = axios.create()
    let refreshes = 0
    refreshClient.post = async () => {
        refreshes++
        if (refreshFails) throw new Error('Refresh failed')
        return { data: { token: 'refreshed', ...refreshPayload } }
    }
    client.create = () => refreshClient
    client.isCancel = axios.isCancel
    load('./axios.ts', {
        axios: client, ElMessage: { ...messages, error: message => errors.push(message) }, i18n, config: { serverurl: '/' }, pinia: {},
        useAuthStore: () => store, getLoginUrl, window: { location },
    })
    return { client, store, redirects, errors, refreshes: () => refreshes }
}

test('inline request errors suppress global messages without suppressing authentication handling', async () => {
    for (const status of [400, 403, 404, 500, null]) {
        const { client, errors, redirects } = interceptorFixture()
        const adapter = config => Promise.reject(new axios.AxiosError('Failed', 'ERR_BAD_REQUEST', config, {}, status ? {
            status, data: { code: 'user_not_found', message: 'No such user' }, headers: {}, config,
        } : undefined))
        await assert.rejects(client.post('/Capacity/AddProjectMember', {}, { skipErrorMessage: true, adapter }))
        assert.deepEqual(errors, [])
        assert.deepEqual(redirects, [])
        await assert.rejects(client.get('/other', { adapter }))
        assert.equal(errors.length, 1, 'requests without inline handling still show the standard error message')
    }
    const { client, store, redirects } = interceptorFixture()
    await assert.rejects(client.post('/Capacity/AddProjectMember', {}, {
        skipErrorMessage: true,
        adapter: config => Promise.reject(new axios.AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, {}, {
            status: 401, data: {}, headers: {}, config,
        })),
    }))
    assert.equal(store.token, '')
    assert.equal(redirects.length, 1)
})

test('an API 401 clears the session and carries the current page to login', async () => {
    const { client, store, redirects } = interceptorFixture()
    await assert.rejects(client.get('/Capacity/GetInstances', {
        adapter: config => Promise.reject(new axios.AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, {}, {
            status: 401, data: {}, headers: {}, config,
        })),
    }))
    assert.equal(store.token, '')
    assert.equal(redirects.length, 1)
    assert.equal(new URL(redirects[0], 'https://example.test').searchParams.get('redirect'), destination)
})

test('failed token refresh preserves the destination without sending the protected request', async () => {
    const { client, redirects, refreshes } = interceptorFixture({ refreshExpired: false, refreshFails: true })
    await assert.rejects(client.get('/Capacity/GetInstances', {
        adapter: () => assert.fail('The request must stop when refresh fails'),
    }), /Refresh failed/)
    assert.equal(refreshes(), 1)
    assert.equal(new URL(redirects[0], 'https://example.test').searchParams.get('redirect'), destination)
})

test('token refresh synchronizes display metadata while preserving the canonical login identity', async () => {
    for (const [payload, expected] of [[{ name: 'canonical-account', displayName: 'Updated Display' }, 'Updated Display'], [{ displayName: null }, null], [{}, 'Original Display']]) {
        const { client, store } = interceptorFixture({ refreshExpired: false, refreshPayload: payload })
        await client.get('/Capacity/GetInstances', { adapter: async config => {
            assert.equal(config.headers.Authorization, 'Bearer refreshed')
            return { status: 200, data: [], headers: {}, config }
        } })
        assert.equal(store.displayName, expected)
        assert.equal(store.username, payload.name || 'original-account')
        assert.notEqual(store.username, 'Updated Display')
    }
})

test('failed login and repeated 401s do not replace an existing login return address', async () => {
    for (const path of ['/login', '/login/', '/LOGIN']) {
        const { client, redirects } = interceptorFixture({ path: `${path}?redirect=${encodeURIComponent(destination)}` })
        await assert.rejects(client.post('/api/Auth/login', {}, {
            adapter: config => Promise.reject(new axios.AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, {}, {
                status: 401, data: {}, headers: {}, config,
            })),
        }))
        assert.deepEqual(redirects, [])
    }
    assert.equal(getLoginUrl(new URL('https://example.test/switchyard/login/?redirect=%2Fhump'), '/switchyard/'), null)
})

function routerFixture(store) {
    return load('../router/index.ts', {
        createRouter: options => createRouter({ ...options, routes: options.routes.map(route => ({ ...route, component: {} })) }),
        createWebHistory: createMemoryHistory, pinia: {}, useAuthStore: () => store, sanitizeRedirect,
    }, ['router']).router
}

test('protected route guard returns to the requested page after authentication', async () => {
    const store = { hydrateFromStorage() {}, isAuthenticated: false }
    const router = routerFixture(store)
    const target = '/sketchlayout?instance=42#layout'
    await router.push(target)
    assert.equal(router.currentRoute.value.path, '/login')
    assert.equal(router.currentRoute.value.query.redirect, target)
    store.isAuthenticated = true
    await router.replace(sanitizeRedirect(router.currentRoute.value.query.redirect))
    assert.equal(router.currentRoute.value.fullPath, target)
})

test('password-change guard keeps the original destination from the login query', async () => {
    const router = routerFixture({ hydrateFromStorage() {}, isAuthenticated: true, needsPasswordChange: true })
    await router.push({ path: '/login', query: { redirect: destination } })
    assert.equal(router.currentRoute.value.path, '/userinfo')
    assert.deepEqual(router.currentRoute.value.query, { forcePasswordChange: '1', redirect: destination })
})

test('successful login restores the destination and replaces the login history entry', async () => {
    for (const [redirect, expected] of [[destination, destination], [undefined, '/'], ['//other.test', '/']]) {
        const navigations = []
        let authenticated = false
        const { handleLogin, loginFormRef, loading } = load('../views/Login.vue', {
            reactive, ref, sanitizeRedirect, useRoute: () => ({ query: { redirect } }),
            useRouter: () => ({ replace: value => { assert.equal(authenticated, true); navigations.push(value) } }),
            useI18n: () => ({ t: key => key }), useAuthStore: () => ({ setAuth: () => { authenticated = true } }),
            ElMessage: messages, CryptoJS: { SHA256: () => 'hashed' },
            axios: { post: async () => ({ data: { token: 'token', name: 'user' } }) },
        }, ['handleLogin', 'loginFormRef', 'loading'])
        loginFormRef.value = { validate: callback => callback(true) }
        await handleLogin()
        assert.deepEqual(navigations, [expected])
        assert.equal(loading.value, false)
    }
})

test('login stores display name separately and still sends the login username', async () => {
    let request, session
    const state = load('../views/Login.vue', {
        reactive, ref, sanitizeRedirect, useRoute: () => ({ query: {} }), useRouter: () => ({ replace() {} }),
        useI18n: () => ({ t: key => key }), useAuthStore: () => ({ setAuth: payload => { session = payload } }),
        ElMessage: messages, CryptoJS: { SHA256: () => 'hashed' },
        axios: { post: async (_url, body) => { request = body; return { data: { token: 'token', name: 'canonical-account', displayName: '页面名称', role: 'User' } } } },
    }, ['handleLogin', 'loginFormRef', 'loginForm'])
    state.loginFormRef.value = { validate: callback => callback(true) }
    state.loginForm.username = 'login-account'
    await state.handleLogin()
    assert.equal(request.username, 'login-account')
    assert.equal(session.username, 'canonical-account')
    assert.equal(session.displayName, '页面名称')
})

test('registration sends an optional trimmed display name without replacing the login username', async () => {
    let request
    const state = load('../views/CreateUser.vue', {
        reactive, ref, sanitizeRedirect, useRoute: () => ({ query: {} }), useRouter: () => ({ replace() {} }),
        useI18n: () => ({ t: key => key }), ElMessage: messages, CryptoJS: { SHA256: () => 'hashed' }, setTimeout() {},
        axios: { post: async (_url, body) => { request = body; return { data: { name: body.username, displayName: body.displayName, role: 'User' } } } },
    }, ['handleCreateUser', 'createUserFormRef', 'createUserForm'])
    state.createUserFormRef.value = { validate: callback => callback(true) }
    Object.assign(state.createUserForm, { username: 'account', displayName: '  展示名称  ', password: 'password' })
    await state.handleCreateUser()
    assert.equal(request.username, 'account')
    assert.equal(request.displayName, '展示名称')
})

test('profile save synchronizes and clears the display name without changing login credentials', async () => {
    const updates = []
    const store = { needsPasswordChange: false, setMustChangePassword() {}, updateProfile: value => updates.push(value) }
    let displayName = 'Existing', request
    const state = load('../views/UserInfo.vue', {
        computed, reactive, ref, onMounted() {}, sanitizeRedirect, useRoute: () => ({ query: {} }), useRouter: () => ({}),
        useI18n: () => ({ t: key => key }), useAuthStore: () => store, ElMessage: messages, CryptoJS: { SHA256: () => 'hashed' },
        axios: {
            get: async () => ({ data: { id: 'id', username: 'canonical-account', displayName, role: 'User' } }),
            put: async (_url, body) => { request = body; displayName = body.displayName || null; return { data: { displayName } } },
        },
    }, ['loadUserInfo', 'saveProfile', 'profileForm', 'profileFormRef'])
    await state.loadUserInfo()
    assert.equal(state.profileForm.displayName, 'Existing')
    state.profileFormRef.value = { validate: async () => true }
    state.profileForm.displayName = '  Updated  '
    await state.saveProfile()
    assert.deepEqual(request, { email: null, displayName: 'Updated' })
    assert.equal(updates.at(-1).username, 'canonical-account')
    assert.equal(updates.at(-1).displayName, 'Updated')
    state.profileForm.displayName = '  '
    await state.saveProfile()
    assert.equal(request.displayName, '', 'empty string explicitly clears the optional server value')
    assert.equal(updates.at(-1).displayName, '')
    assert.equal(state.profileForm.username, 'canonical-account')
})

test('administrator forms keep display names separate from self-protection, search and login names', async () => {
    const updates = [], requests = []
    const store = { username: 'self-account', displayName: 'Shared Name', hydrateFromStorage() {}, updateProfile: value => updates.push(value) }
    const state = load('../views/UserManagement.vue', {
        computed, reactive, ref, watch() {}, onMounted() {}, onBeforeUnmount() {}, DEFAULT_PAGE_SIZES: [10, 20],
        useI18n: () => ({ t: key => key }), useAuthStore: () => store, ElMessage: messages, ElMessageBox: {}, CryptoJS: { SHA256: () => 'hashed' },
        axios: {
            get: async (url, config) => { requests.push({ method: 'get', url, config }); return { data: { items: [], pageNumber: 1, pageSize: 10, totalCount: 0 } } },
            post: async (url, body) => { requests.push({ method: 'post', url, body }); return { data: { name: body.username, displayName: body.displayName } } },
            put: async (url, body) => { requests.push({ method: 'put', url, body }); return { data: { name: body.name, displayName: body.displayName || null } } },
        },
    }, ['isCurrentUser', 'userDisplayLabel', 'openCreate', 'createUser', 'createForm', 'openEdit', 'saveUser', 'editForm', 'keyword', 'loadUsers'])
    const self = { id: 'self-id', name: 'self-account', displayName: 'Shared Name', role: 'User', createAt: '', isActive: 1 }
    const other = { ...self, id: 'other-id', name: 'other-account' }
    assert.equal(state.isCurrentUser(self), true)
    assert.equal(state.isCurrentUser(other), false, 'identical display names never identify the same account')
    assert.equal(state.userDisplayLabel(other, true), 'Shared Name (other-account)')
    assert.equal(state.userDisplayLabel({ ...other, displayName: null }), 'other-account')
    state.openCreate()
    Object.assign(state.createForm, { username: 'new-account', displayName: '  New Display  ', password: 'password', confirmPassword: 'password' })
    await state.createUser()
    const created = requests.find(request => request.method === 'post').body
    assert.equal(created.username, 'new-account')
    assert.equal(created.displayName, 'New Display')
    state.openEdit(self)
    state.editForm.displayName = '  '
    await state.saveUser()
    const saved = requests.find(request => request.method === 'put').body
    assert.equal(saved.name, 'self-account')
    assert.equal(saved.displayName, '')
    assert.deepEqual(updates, [{ displayName: null }])
    state.openEdit({ ...self, id: 'case-variant-id', name: 'SELF-ACCOUNT' })
    state.editForm.displayName = 'Another account display'
    await state.saveUser()
    assert.equal(requests.filter(request => request.method === 'put').at(-1).body.name, 'SELF-ACCOUNT')
    assert.deepEqual(updates, [{ displayName: null }], 'editing a distinct case-sensitive username must not update the current session display name')
    state.keyword.value = 'Shared Name'
    await state.loadUsers()
    assert.equal(requests.at(-1).config.params.keyword, 'Shared Name')
})

test('mandatory password change retains the destination through reauthentication', async () => {
    const navigations = []
    const router = { replace: value => navigations.push(value) }
    const store = { needsPasswordChange: true, setAuth() {}, clearAuth() {} }
    const bindings = {
        computed, reactive, ref, sanitizeRedirect, useRouter: () => router,
        useI18n: () => ({ t: key => key }), useAuthStore: () => store,
        ElMessage: messages, CryptoJS: { SHA256: () => 'hashed' },
        axios: { post: async () => ({ data: { token: 'token', name: 'user', mustChangePassword: true } }) },
    }
    const login = load('../views/Login.vue', { ...bindings, useRoute: () => ({ query: { redirect: destination } }) }, ['handleLogin', 'loginFormRef'])
    login.loginFormRef.value = { validate: callback => callback(true) }
    await login.handleLogin()
    assert.deepEqual(navigations[0], { path: '/userinfo', query: { forcePasswordChange: '1', redirect: destination } })
    const userInfo = load('../views/UserInfo.vue', {
        ...bindings, onMounted() {}, useRoute: () => ({ query: navigations[0].query }),
    }, ['clearAuthAndRedirectToLogin'])
    store.needsPasswordChange = false
    userInfo.clearAuthAndRedirectToLogin()
    assert.deepEqual(navigations[1], { path: '/login', query: { redirect: destination } })
})
