/** Apply a completed numeric edit without coercing blank/partial input to zero. */
export function commitNumber(value: unknown, apply: (value: number) => void): void {
    if (typeof value === 'number' && Number.isFinite(value)) apply(value)
}
