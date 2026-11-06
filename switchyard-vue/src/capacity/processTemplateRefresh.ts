/** Update saved templates while retaining every local draft, including new or remotely deleted ones. */
export function mergeProcessTemplateRefresh<T extends { id: string }>(loaded: T[], local: T[], saved: Map<string, string>) {
    const drafts = local.filter(item => saved.get(item.id) !== JSON.stringify(item))
    const draftIDs = new Set(drafts.map(item => item.id))
    return {
        templates: [...loaded.filter(item => !draftIDs.has(item.id)), ...drafts],
        saved: new Map(loaded.map(item => [item.id, JSON.stringify(item)])),
    }
}
