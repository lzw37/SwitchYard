import { parseStationPlanDraftTime } from './components/stationPlanCreation.ts'
import { stationPlanTimeLabel } from './components/stationPlanView.ts'

export interface AnalysisWindow {
    startSeconds: number
    endSeconds: number
    stepMinutes: number
}
export interface AnalysisBin { startSeconds: number; endSeconds: number }
export interface AnalysisTemplate { templateId: string | null; name: string; planTrainCount: number; count: number; untimedCount: number; counts: number[] }
export interface AnalysisRoute { id: string; name: string; count: number }
export interface AnalysisResource { id: string; name: string; busySeconds: number; utilizationPercent: number }
export interface AnalysisCell extends AnalysisResource { binPercentages: number[] }
export interface AnalysisSummary {
    planTrainCount: number
    trainCount: number
    untimedTrainCount: number
    trainsPerHour: number
    movementCount: number
    routeUseCount: number
    usedRouteCount: number
    meanCellUtilizationPercent: number | null
    peakCellUtilizationPercent: number | null
    meanSwitchUtilizationPercent: number | null
    peakSwitchUtilizationPercent: number | null
    busiestCellId: string | null
    busiestCellName: string | null
}
export interface AnalysisPlan {
    stationSchemeId: string
    stationSchemeName: string
    operationPlanId: string
    operationPlanName: string
}
export interface AnalysisComparison extends AnalysisPlan { summary: AnalysisSummary }
export interface AnalysisReport extends AnalysisComparison, AnalysisWindow {
    bins: AnalysisBin[]
    templates: AnalysisTemplate[]
    routes: AnalysisRoute[]
    cells: AnalysisCell[]
    switches: AnalysisResource[]
}

export function analysisTime(seconds: number): string {
    return stationPlanTimeLabel(seconds / 60)
}

export function analysisWindow(start: string, end: string, stepMinutes: number | undefined): AnalysisWindow | null {
    const from = parseStationPlanDraftTime(start)
    const to = parseStationPlanDraftTime(end)
    if (from === null || to === null || !stepMinutes || !Number.isInteger(stepMinutes) || stepMinutes < 1 || stepMinutes > 1440) return null
    const startSeconds = Math.round(from * 60), endSeconds = Math.round(to * 60)
    const span = endSeconds - startSeconds
    if (startSeconds < -2147483648 || endSeconds > 2147483647 ||
        Math.abs(from * 60 - startSeconds) > 0.000001 || Math.abs(to * 60 - endSeconds) > 0.000001 ||
        span <= 0 || span > 7 * 86400 || Math.ceil(span / (stepMinutes * 60)) > 2016) return null
    return { startSeconds, endSeconds, stepMinutes }
}
