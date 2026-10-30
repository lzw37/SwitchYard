import type { SignalParameters } from './tractionCalculation'

/** Commit completed edits only; an empty/partial input keeps the last valid time. */
export function commitSignalTime(signal: SignalParameters, field: keyof SignalParameters, value: unknown): void {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 86400) {
        signal[field] = value
    }
}
