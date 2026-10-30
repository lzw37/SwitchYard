export interface PlanNavigationScope {
    instanceId: string
    stationSchemeId: string
    operationPlanId: string
}

export interface PlanNavigationRequest extends PlanNavigationScope {
    requestId: number
}

export function normalizePlanNavigation(scope: PlanNavigationScope, selectedInstanceId: string): PlanNavigationScope | null {
    const instanceId = scope.instanceId?.trim()
    const stationSchemeId = scope.stationSchemeId?.trim()
    const operationPlanId = scope.operationPlanId?.trim()
    if (!instanceId || instanceId !== selectedInstanceId || !stationSchemeId || !operationPlanId) return null
    return { instanceId, stationSchemeId, operationPlanId }
}
