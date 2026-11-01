export interface PreviewWindowRect { left: number; top: number; width: number; height: number }
export interface PreviewWindowViewport { width: number; height: number }
export type PreviewWindowHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'
export const previewWindowHandles: PreviewWindowHandle[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))
function limits(viewport: PreviewWindowViewport) {
    const x = Math.min(8, viewport.width / 4), y = Math.min(8, viewport.height / 4)
    const right = viewport.width - x, bottom = viewport.height - y
    return { x, y, right, bottom, minWidth: Math.min(360, right - x), minHeight: Math.min(260, bottom - y) }
}

/** Keep the title bar, controls and resize edges reachable after a browser resize. */
export function constrainPreviewWindow(rect: PreviewWindowRect, viewport: PreviewWindowViewport): PreviewWindowRect {
    const { x, y, right, bottom, minWidth, minHeight } = limits(viewport)
    const width = clamp(rect.width, minWidth, right - x), height = clamp(rect.height, minHeight, bottom - y)
    return { left: clamp(rect.left, x, right - width), top: clamp(rect.top, y, bottom - height), width, height }
}

export function transformPreviewWindow(
    original: PreviewWindowRect, handle: PreviewWindowHandle | 'move', dx: number, dy: number, viewport: PreviewWindowViewport,
): PreviewWindowRect {
    const rect = constrainPreviewWindow(original, viewport)
    if (handle === 'move') return constrainPreviewWindow({ ...rect, left: rect.left + dx, top: rect.top + dy }, viewport)
    const bounds = limits(viewport)
    let left = rect.left, top = rect.top, right = rect.left + rect.width, bottom = rect.top + rect.height
    if (handle.includes('w')) left = clamp(left + dx, bounds.x, right - bounds.minWidth)
    if (handle.includes('e')) right = clamp(right + dx, left + bounds.minWidth, bounds.right)
    if (handle.includes('n')) top = clamp(top + dy, bounds.y, bottom - bounds.minHeight)
    if (handle.includes('s')) bottom = clamp(bottom + dy, top + bounds.minHeight, bounds.bottom)
    return { left, top, width: right - left, height: bottom - top }
}
