import type { StationLayoutDocument } from '@switchyard/station-layout'
import type { AnalysisResource } from './resultAnalysis'
import { parseLinkIds } from './trackOccupancy.ts'

export type ResourceKind = 'cells' | 'switches'
export interface MappedResource {
    id: string
    name: string
    linkIds: string[]
    mapped: boolean
    statistics?: AnalysisResource
}

export const spectrum = ['#408afa', '#22bfd0', '#68cd85', '#ffbf49', '#f25b4f']
export const noMeasurement = '#949ba8'
export interface UtilizationColorStop { position: number; percent: number }
export interface UtilizationColorScale { left: UtilizationColorStop; right: UtilizationColorStop }

export function spectrumColor(spectrumPercent: number): string {
    const position = Math.max(0, Math.min(100, spectrumPercent)) * (spectrum.length - 1) / 100
    const index = Math.min(spectrum.length - 2, Math.floor(position))
    const fraction = position - index
    const channels = [1, 3, 5].map(offset => {
        const from = parseInt(spectrum[index]!.slice(offset, offset + 2), 16)
        const to = parseInt(spectrum[index + 1]!.slice(offset, offset + 2), 16)
        return Math.round(from + (to - from) * fraction).toString(16).padStart(2, '0')
    })
    return '#' + channels.join('')
}

export function utilizationColor(percent?: number, scale?: UtilizationColorScale): string {
    if (percent === undefined || !Number.isFinite(percent)) return noMeasurement
    if (!scale) return spectrumColor(percent)
    const { left, right } = scale
    const span = right.percent - left.percent
    if (span === 0) return noMeasurement
    const fraction = Math.max(0, Math.min(1, (percent - left.percent) / span))
    return spectrumColor(left.position + fraction * (right.position - left.position))
}

// Keep resources whose diagram geometry or measurement is missing in the detail list.
export function mapResources(kind: ResourceKind, layout: StationLayoutDocument | null, statistics: AnalysisResource[]): MappedResource[] {
    const measured = new Map(statistics.map(row => [row.id, row]))
    const rows = new Map<string, MappedResource>()
    const trackIds = new Set(layout?.tracks?.map(track => String(track.id)))
    for (const item of layout?.[kind] ?? []) {
        const id = String(item.id ?? item.ID ?? '').trim()
        if (!id) continue
        const linkIds = kind === 'cells' ? parseLinkIds(String(item.linkIDList ?? item.LinkIDList ?? '')).filter(link => trackIds.has(link)) : []
        const stat = measured.get(id)
        rows.set(id, { id, name: stat?.name || String(item.name ?? item.Name ?? id), statistics: stat, linkIds,
            mapped: kind === 'switches' || linkIds.length > 0 })
    }
    for (const stat of statistics) {
        if (!rows.has(stat.id)) rows.set(stat.id, { id: stat.id, name: stat.name || stat.id, linkIds: [], mapped: false, statistics: stat })
    }
    return [...rows.values()].sort((a, b) =>
        (b.statistics?.utilizationPercent ?? -1) - (a.statistics?.utilizationPercent ?? -1) || a.id.localeCompare(b.id))
}
