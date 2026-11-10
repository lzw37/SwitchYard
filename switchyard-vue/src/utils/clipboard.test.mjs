import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { copyText } from './clipboard.ts'

const source = JSON.stringify({ 说明: '车站容量请求\n保留换行和缩进', cells: Array.from({ length: 2000 }, (_, id) => ({ id })) }, null, 2)

function browser(t, { clipboard, result = true, error } = {}) {
    const state = { copied: undefined, selected: false, removed: false, restoredFocus: false }
    const range = { cloneRange() { return this } }
    let ranges = [range]
    const textarea = {
        style: {},
        focus() { state.focused = true },
        select() { state.selected = true },
        remove() { state.removed = true },
    }
    const document = {
        activeElement: { focus() { state.restoredFocus = true } },
        getSelection: () => ({
            rangeCount: ranges.length,
            getRangeAt: index => ranges[index],
            removeAllRanges() { ranges = [] },
            addRange(range) { ranges.push(range) },
        }),
        createElement(tag) { assert.equal(tag, 'textarea'); return textarea },
        body: { appendChild(element) { assert.equal(element, textarea) } },
        execCommand(command) {
            assert.equal(command, 'copy')
            assert.equal(state.focused && state.selected, true)
            if (error) throw error
            if (result) state.copied = textarea.value
            return result
        },
    }
    for (const [name, value] of Object.entries({ navigator: { clipboard }, document })) {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
        Object.defineProperty(globalThis, name, { configurable: true, value })
        t.after(() => {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor)
            else delete globalThis[name]
        })
    }
    return {
        state,
        assertRestored() {
            assert.equal(state.removed, true)
            assert.equal(state.restoredFocus, true)
            assert.deepEqual(ranges, [range])
        },
    }
}

test('标准剪贴板接口可用时原样复制完整 JSON', async t => {
    const { state } = browser(t, {
        clipboard: { async writeText(text) { state.copied = text } },
    })
    await copyText(source)
    assert.equal(state.copied, source)
    assert.equal(state.selected, false)
})

test('普通 HTTP 环境缺少接口时，在点击调用内同步完成兼容复制并恢复页面', async t => {
    const fixture = browser(t)
    const pending = copyText(source)
    assert.equal(fixture.state.copied, source)
    await pending
    fixture.assertRestored()
})

test('标准接口拒绝写入时继续尝试兼容复制', async t => {
    const fixture = browser(t, {
        clipboard: { async writeText() { throw new Error('NotAllowedError') } },
    })
    await copyText(source)
    assert.equal(fixture.state.copied, source)
    fixture.assertRestored()
})

test('兼容复制返回失败或抛出异常时不报告成功，并清理临时元素与恢复页面', async t => {
    for (const options of [{ result: false }, { error: new Error('复制被拒绝') }]) {
        await t.test(JSON.stringify(options), async t => {
            const fixture = browser(t, options)
            await assert.rejects(copyText(source))
            assert.equal(fixture.state.copied, undefined)
            fixture.assertRestored()
        })
    }
})

test('JSON 查看器根据实际复制结果显示提示，并复制最新的原始文本', async t => {
    const fixture = browser(t)
    const script = parse(readFileSync(new URL('../components/ui/JsonViewer.vue', import.meta.url), 'utf8')).descriptor.scriptSetup.content
    const ast = ts.createSourceFile('JsonViewer.ts', script, ts.ScriptTarget.Latest, true)
    const handler = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === 'copy').getText(ast)
    const props = { source }
    const messages = []
    const copy = new Function('copyText', 'props', 'ElMessage', 't', ts.transpile(handler, { target: ts.ScriptTarget.ESNext }) + '; return copy')(
        copyText, props, { success: key => messages.push(key), error: key => messages.push(key) }, key => key,
    )
    await copy()
    assert.equal(fixture.state.copied, source)
    props.source = '{ "更新后的请求": true }'
    await copy()
    assert.equal(fixture.state.copied, props.source)
    document.execCommand = () => false
    await copy()
    assert.deepEqual(messages, ['modelSolving.viewer.copied', 'modelSolving.viewer.copied', 'modelSolving.viewer.copyFailed'])
})
