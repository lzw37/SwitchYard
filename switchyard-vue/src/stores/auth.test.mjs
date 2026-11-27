import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from './auth.ts'

function fixture(t) {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const values = new Map()
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: key => values.delete(key),
    } })
    t.after(() => original ? Object.defineProperty(globalThis, 'localStorage', original) : delete globalThis.localStorage)
    setActivePinia(createPinia())
    return { store: useAuthStore(), values }
}

test('display names persist separately from login identity and never grant administrator privileges', t => {
    const { store, values } = fixture(t)
    store.setAuth({ token: 'token', username: 'login-account', displayName: '  Admin  ', role: 'User' })
    assert.equal(store.username, 'login-account')
    assert.equal(store.displayName, 'Admin')
    assert.equal(store.displayLabel, 'Admin')
    assert.equal(store.isAdmin, false)
    assert.equal(values.get('username'), 'login-account')
    assert.equal(values.get('displayName'), 'Admin')
    store.$reset()
    store.hydrateFromStorage()
    assert.equal(store.displayLabel, 'Admin')
    assert.equal(store.username, 'login-account')
})

test('profile updates preserve omitted display names and clear explicit empty or null display names', t => {
    const { store, values } = fixture(t)
    store.setAuth({ token: 'token', username: 'account', displayName: 'Name', role: 'User' })
    store.updateProfile({ role: 'Admin' })
    assert.equal(store.displayLabel, 'Name')
    store.updateProfile({ displayName: '   ' })
    assert.equal(store.displayLabel, 'account')
    assert.equal(values.get('displayName'), '')
    store.updateProfile({ displayName: '  New Name  ' })
    assert.equal(store.displayLabel, 'New Name')
    store.updateProfile({ displayName: null })
    assert.equal(store.displayLabel, 'account')
    assert.equal(store.username, 'account')
})

test('legacy sessions fall back to username and signing in as another account cannot inherit a display name', t => {
    const { store, values } = fixture(t)
    values.set('username', 'legacy-account')
    values.set('token', 'legacy-token')
    store.hydrateFromStorage()
    assert.equal(store.displayLabel, 'legacy-account')
    store.updateProfile({ displayName: 'Previous Person' })
    store.setAuth({ token: 'new-token', username: 'another-account', role: 'User' })
    assert.equal(store.displayLabel, 'another-account')
    store.clearAuth()
    assert.equal(store.displayLabel, '')
    assert.equal(values.has('displayName'), false)
    assert.equal(values.has('username'), false)
})
