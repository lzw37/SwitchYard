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

function interceptorFixture({ path = destination, refreshExpired = true, refreshFails = false } = {}) {
    const redirects = []
    const location = new URL(path, 'https://example.test')
    location.replace = value => redirects.push(value)
    const store = {
        token: 'expired-token', tokenType: 'Bearer', refreshToken: 'refresh-token',
        hydrateFromStorage() {},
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
        return { data: { token: 'refreshed' } }
    }
    client.create = () => refreshClient
    client.isCancel = axios.isCancel
    load('./axios.ts', {
        axios: client, ElMessage: messages, i18n, config: { serverurl: '/' }, pinia: {},
        useAuthStore: () => store, getLoginUrl, window: { location },
    })
    return { client, store, redirects, refreshes: () => refreshes }
}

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
