import assert from 'node:assert/strict'
import test from 'node:test'
import axios from 'axios'
import { processAgentApi } from './processAgent.ts'

const scope = { instanceID: 'i', stationSchemeID: 's', description: '上行停站' }
const batch = { schemaVersion: '1', drafts: [], diagnostics: [] }
const encoder = new TextEncoder()
const ndjson = { 'Content-Type': 'application/x-ndjson; charset=utf-8' }
const frame = (type, payload) => JSON.stringify({ type, ...payload })

function useFetch(t, handler) {
    const original = axios.defaults.baseURL
    axios.defaults.baseURL = 'https://station.invalid/service'
    t.after(() => { axios.defaults.baseURL = original })
    t.mock.method(globalThis, 'fetch', handler)
}

test('the authenticated generation POST delivers progress before completion, across UTF-8 and frame boundaries', { timeout: 3000 }, async t => {
    let controller
    let calls = 0
    const requestInterceptor = axios.interceptors.request.use(config => {
        config.headers.set('Authorization', 'Bearer test-token')
        return config
    })
    t.after(() => axios.interceptors.request.eject(requestInterceptor))
    useFetch(t, async request => {
        calls++
        assert.equal(request.method, 'POST')
        assert.equal(request.url, 'https://station.invalid/service/OperationProcess/GenerateDraft')
        assert.equal(request.headers.get('Authorization'), 'Bearer test-token')
        assert.equal(request.headers.get('Accept'), 'application/x-ndjson; previews=1')
        assert.deepEqual(await request.json(), { ...scope, allowMultiple: true, schemaVersion: '1' })
        return new Response(new ReadableStream({ start(c) { controller = c } }), { headers: ndjson })
    })
    const first = Promise.withResolvers()
    const seen = []
    const progress = { stage: 'validation', processName: '保定停站', itemIndex: 1, itemCount: 2, outputPreview: '站' }
    const pending = processAgentApi.generate(scope, new AbortController().signal, entry => {
        seen.push(entry)
        first.resolve()
    })
    await new Promise(resolve => setImmediate(resolve))
    const bytes = encoder.encode(frame('progress', { progress }) + '\r\n')
    const cut = bytes.indexOf(encoder.encode('保')[0]) + 1
    controller.enqueue(bytes.slice(0, cut))
    controller.enqueue(bytes.slice(cut))
    await first.promise
    assert.deepEqual(seen, [progress])
    controller.enqueue(encoder.encode('\n' + frame('progress', { progress: { stage: 'validated', accepted: true } }) +
        '\n' + frame('result', { result: batch }))) // Last record does not need a trailing newline.
    controller.close()
    assert.deepEqual(await pending, batch)
    assert.equal(seen[1].stage, 'validated')
    assert.equal(calls, 1)
})

test('the same stream-enabled request accepts JSON from an older server', async t => {
    useFetch(t, async request => {
        assert.equal(request.headers.get('Accept'), 'application/x-ndjson; previews=1; reasoning=1')
        assert.deepEqual(await request.json(), { ...scope, agentID: 'deepseek', allowMultiple: true, schemaVersion: '1' })
        return Response.json(batch)
    })
    assert.deepEqual(await processAgentApi.generate({ ...scope, agentID: 'deepseek' }, undefined, () => assert.fail('unexpected progress')), batch)
})

test('plain HTTP and in-stream errors preserve the status and server diagnostic', async t => {
    let response = Response.json({ message: '站场已变化' }, { status: 409 })
    useFetch(t, () => response)
    const generate = () => processAgentApi.generate(scope, undefined, () => {})
    await assert.rejects(generate, err => err.response.status === 409 && err.response.data.message === '站场已变化')
    response = new Response(frame('error', { status: 502, message: '模型暂不可用' }), { headers: ndjson })
    await assert.rejects(generate, err => err.response.status === 502 && err.response.data.message === '模型暂不可用')
})

test('an incomplete or corrupt stream cannot produce a successful draft', async t => {
    let content = ''
    useFetch(t, () => new Response(content, { headers: ndjson }))
    for (const partial of ['', frame('progress', { progress: { stage: 'waiting' } }) + '\n', '{"type":"res', '{"type":"result"}']) {
        content = partial
        await assert.rejects(() => processAgentApi.generate(scope, undefined, () => {}), { code: 'ERR_PROCESS_STREAM' })
    }
})

test('cancelling while reading stops progress and closes the stream', { timeout: 3000 }, async t => {
    const cancellation = new AbortController()
    const received = Promise.withResolvers()
    let cancelled = false
    const stream = new ReadableStream({
        start(c) { c.enqueue(encoder.encode(frame('progress', { progress: { stage: 'request' } }) + '\n')) },
        cancel() { cancelled = true },
    })
    useFetch(t, () => new Response(stream, { headers: ndjson }))
    const result = processAgentApi.generate(scope, cancellation.signal, () => received.resolve())
    await received.promise
    cancellation.abort()
    await assert.rejects(result, { name: 'AbortError' })
    assert.equal(cancelled, true)
})
