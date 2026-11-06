namespace SwitchYard.Service.Services;

internal sealed partial class CapacityCopyIdentityMap
{
    private bool planOnly;

    /// <summary>Copies plan-owned identities while retaining references to the shared station and process library.</summary>
    public void MapPlan(string scheme, string sourcePlan, string targetPlan)
    {
        planOnly = true;
        mappings[("plan", scheme, sourcePlan)] = targetPlan;
    }
}
