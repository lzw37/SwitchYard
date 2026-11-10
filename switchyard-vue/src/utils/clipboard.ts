export async function copyText(text: string): Promise<void> {
    // 普通 HTTP 访问时可能没有剪贴板接口，优先使用接口并保留兼容方式。
    if (typeof navigator.clipboard?.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(text)
            return
        } catch {
            // 接口被浏览器拒绝时，继续尝试由用户点击触发的兼容复制。
        }
    }

    const activeElement = document.activeElement as HTMLElement | null
    const selection = document.getSelection()
    const ranges = selection
        ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
        : []
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.readOnly = true
    textarea.tabIndex = -1
    textarea.style.cssText = 'position: fixed; top: 0; left: 0; width: 1px; height: 1px; opacity: 0; font-size: 16px;'
    document.body.appendChild(textarea)

    try {
        textarea.focus({ preventScroll: true })
        textarea.select()
        if (!document.execCommand('copy')) {
            throw new Error('浏览器未允许复制到剪贴板。')
        }
    } finally {
        textarea.remove()
        activeElement?.focus?.({ preventScroll: true })
        if (selection) {
            selection.removeAllRanges()
            for (const range of ranges) selection.addRange(range)
        }
    }
}
