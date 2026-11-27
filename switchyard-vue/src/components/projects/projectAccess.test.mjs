import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse, compileScript } from '@vue/compiler-sfc'
import { renderToString } from '@vue/server-renderer'
import ts from 'typescript'
import * as vue from 'vue'
import { ElDescriptions, ElDescriptionsItem, ElTag, ElInput, ElIcon } from 'element-plus'
import * as access from './projectAccess.ts'

const flush = () => new Promise(setImmediate)
const target = (id = 'A', canManage = true) => ({ id, owner: 'Owner', ownerDisplayName: '显示名称', canManage, canDelete: canManage })
function editorComponent(inline = false) {
    const { descriptor } = parse(readFileSync(new URL('./ProjectAccessEditor.vue', import.meta.url), 'utf8'))
    const script = compileScript(descriptor, { id: 'project-access-test', inlineTemplate: inline })
    const exports = {}
    runInNewContext(ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
        exports, require(name) {
            if (name === 'vue') return inline ? vue : { ...vue, useId: () => 'access-test', onBeforeUnmount() {} }
            if (name === 'vue-i18n') return { useI18n: () => ({ t: key => key }) }
            if (name === './projectAccess') return access
            if (name.endsWith('ActionButton.vue')) return { default: { props: ['label'], setup: props => () => vue.h('button', props.label) } }
            if (name === '@element-plus/icons-vue') return {}
            throw new Error(`Unexpected import ${name}`)
        },
    })
    return exports.default
}
function fixture(t, api = {}, options = {}) {
    const scope = vue.effectScope(), events = []
    const props = vue.reactive({ project: target(), disabled: false, api: { members: async () => [], ...api }, ...options })
    const state = scope.run(() => editorComponent().setup(props, { expose() {}, emit(...args) {
        events.push(args)
        if (args[0] === 'ownerChanged' && options.applyOwner) props.project = args[1].project
    } }))
    t.after(() => scope.stop())
    return { state, props, events }
}

test('real Element Plus descriptions renders owner tags and shared controls instead of filtering the editor out', async () => {
    let reads = 0
    const app = vue.createSSRApp(editorComponent(true), { project: target(), api: { members: async () => { reads++; return [] } } })
    for (const component of [ElDescriptions, ElDescriptionsItem, ElTag, ElInput, ElIcon]) app.component(component.name, component)
    const html = await renderToString(app)
    assert.match(html, /显示名称（Owner）/)
    assert.match(html, /projectAccess\.owner/)
    assert.match(html, /projectAccess\.members/)
    assert.match(html, /projectAccess\.change/)
    assert.match(html, /projectAccess\.add/)
    assert.equal(reads, 1)
})

test('access fallbacks and labels preserve exact account identity and explicit server capabilities', () => {
    assert.equal(access.userLabel('same', 'same'), 'same（same）')
    assert.equal(access.userLabel('constructor', null), 'constructor')
    assert.equal(access.accessTarget({ id: 'A', owner: 'Owner' }, { username: 'owner' }).canManage, false)
    assert.equal(access.accessTarget({ id: 'A', owner: 'owner', canManage: false, canDelete: false }, { username: 'owner', isAdmin: true }).canDelete, false)
})

test('Hump and Sketch adapters use exact usernames, dedicated owner routes and inline error handling', async () => {
    for (const module of ['Hump', 'SketchLayout']) {
        const calls = []
        const data = { id: 'A', owner: 'alice', ownerName: 'alice', ownerDisplayName: 'Alice', canManage: false, canDelete: false }
        const client = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, async (...args) => {
            calls.push({ method, args })
            return { data: method === 'put' ? data : [{ username: 'Alice', displayName: 'Alice' }, { username: 'alice', displayName: null }] }
        }]))
        const api = access.createProjectAccessApi(client, module)
        await api.members('A')
        await api.add('A', 'alice')
        await api.remove('A', 'Alice')
        const result = await api.owner('A', 'alice')
        assert.equal(result.project.owner, 'alice')
        assert.equal(result.project.canManage, false)
        assert.equal(result.data, data)
        assert.equal(calls[1].args[1].username, 'alice')
        assert.equal(calls[2].args[1].params.username, 'Alice')
        assert.equal(calls[3].args[1].username, 'alice')
        assert.deepEqual(Object.keys(calls[3].args[1]).sort(), module === 'Hump' ? ['instanceID', 'username'] : ['username'])
        for (const call of calls) assert.equal(call.args.at(-1).skipErrorMessage, true)
        assert.equal(calls[3].args[0], module === 'Hump' ? '/Hump/SetProjectOwner' : '/SketchLayout/schemes/A/owner')
    }
})

test('inputs expand and focus, IME never submits, cancellation and same-scope refresh preserve intended state', async t => {
    const f = fixture(t, { add: () => assert.fail('IME must not submit') })
    await flush()
    let focused = 0
    f.state.memberRef.value = { focus() { focused++ } }
    await f.state.openInput('member')
    assert.equal(focused, 1)
    f.state.memberInput.value = 'Alice'
    f.props.project = { ...target(), ownerDisplayName: 'Refreshed name' }
    await flush()
    assert.equal(f.state.memberVisible.value, true)
    assert.equal(f.state.memberInput.value, 'Alice')
    for (const event of [{ isComposing: true }, { keyCode: 229 }]) f.state.handleKeydown({ key: 'Enter', ...event }, 'member')
    f.state.memberComposing.value = true
    f.state.handleKeydown({ key: 'Enter' }, 'member')
    f.state.memberComposing.value = false
    let stopped = false
    f.state.handleKeydown({ key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true } }, 'member')
    assert.equal(stopped, true)
    assert.equal(f.state.memberVisible.value, false)
    assert.equal(f.state.memberInput.value, '')
})

test('members appear only after save, keep case-distinct usernames, and reject overlapping writes', async t => {
    let finish, writes = 0
    const f = fixture(t, {
        members: async () => [{ username: 'Alice' }],
        add: async (id, username) => { writes++; assert.equal(id, 'A'); assert.equal(username, 'alice'); return new Promise(resolve => { finish = resolve }) },
        remove: () => assert.fail('parallel remove must be blocked'),
    })
    await flush()
    await f.state.openInput('member')
    f.state.memberInput.value = '  alice  '
    const adding = f.state.addMember()
    await f.state.addMember()
    await f.state.removeMember('Alice')
    assert.equal(writes, 1)
    assert.deepEqual(f.state.members.value.map(member => member.username), ['Alice'])
    finish([{ username: 'Alice' }, { username: 'alice', displayName: 'Same label' }])
    await adding
    assert.deepEqual(f.state.members.value.map(member => member.username), ['Alice', 'alice'])
    assert.equal(f.state.memberVisible.value, false)
})

test('unknown usernames and failed removal remain inline without losing saved tags or input', async t => {
    const f = fixture(t, {
        members: async () => [{ username: 'Existing' }],
        add: async () => { throw { response: { status: 404, data: { code: 'user_not_found' } } } },
        remove: async () => { throw { response: { data: 'Offline' } } },
    })
    await flush()
    await f.state.openInput('member')
    f.state.memberInput.value = 'missing'
    await f.state.addMember()
    assert.equal(f.state.memberError.value, 'projectAccess.userNotFound')
    assert.equal(f.state.memberInput.value, 'missing')
    assert.equal(f.state.memberVisible.value, true)
    await f.state.removeMember('Existing')
    assert.match(f.state.memberError.value, /Offline/)
    assert.equal(f.state.members.value[0].username, 'Existing')
    f.props.project = target('A', false)
    await flush()
    await f.state.openInput('member')
    assert.equal(f.state.memberVisible.value, false)
    f.props.api.add = () => assert.fail('shared users cannot manage access')
    await f.state.addMember()
})

test('old reads and writes cannot replace a different scope, and a revisited scope reloads after its pending write', async t => {
    let finish, saved = [{ username: 'Before' }], reads = 0
    const f = fixture(t, {
        members: async id => { reads++; return id === 'A' ? saved : [{ username: 'BUser' }] },
        add: () => new Promise(resolve => { finish = resolve }),
    })
    await flush()
    await f.state.openInput('member')
    f.state.memberInput.value = 'NewA'
    const adding = f.state.addMember()
    f.props.project = target('B')
    await flush()
    assert.equal(f.state.members.value[0].username, 'BUser')
    f.props.project = target('A')
    await flush()
    f.state.memberInput.value = 'NewDraft'
    saved = [{ username: 'Before' }, { username: 'NewA' }]
    finish(saved)
    await adding
    assert.equal(reads, 4)
    assert.equal(f.state.members.value[1].username, 'NewA')
    assert.equal(f.state.memberInput.value, 'NewDraft')
})

test('owner confirmation rechecks selected scope and privileges before committing', async t => {
    for (const changed of [target('B'), target('A', false)]) {
        let confirm
        const f = fixture(t, { owner: () => assert.fail('stale confirmation cannot transfer ownership') }, { beforeOwnerChange: () => new Promise(resolve => { confirm = resolve }) })
        await flush()
        await f.state.openInput('owner')
        f.state.ownerInput.value = 'NewOwner'
        const saving = f.state.saveOwner()
        f.props.project = changed
        confirm(true)
        await saving
        assert.equal(f.state.pending.value, '')
        assert.equal(f.events.some(event => event[0] === 'ownerChanged'), false)
    }
})

test('owner loss applies returned metadata immediately and never reads members of the inaccessible project again', async t => {
    let reads = 0
    const result = { project: { ...target('A', false), owner: 'new-owner' }, data: { id: 'A', owner: 'new-owner' } }
    const f = fixture(t, { members: async () => { reads++; return [{ username: 'Existing' }] }, owner: async () => result }, { applyOwner: true })
    await flush()
    await f.state.openInput('owner')
    f.state.ownerInput.value = 'new-owner'
    await f.state.saveOwner()
    await flush()
    assert.equal(reads, 1)
    assert.equal(f.props.project.canManage, false)
    assert.equal(f.state.members.value.length, 0)
    assert.equal(f.state.ownerVisible.value, false)
})
