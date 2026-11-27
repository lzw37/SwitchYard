using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Resolves a dwelling route to the physical track between its two endpoints.</summary>
internal sealed class DwellingTrackMatcher(ProcessAgentLayout layout)
{
    private readonly Dictionary<string, ProcessAgentRoutePath> paths = layout.RoutePaths.ToDictionary(p => p.RouteID);
    private readonly Dictionary<string, ProcessAgentLink> links = layout.Links.ToDictionary(l => l.Id);
    private readonly ILookup<string, ProcessAgentRouteEnd> ends = layout.RouteEnds
        .Where(e => e.BindingNodeID != null).ToLookup(e => e.BindingNodeID!);

    public bool Matches(ProcessCatalogRoute route, Func<string, bool> acceptsName)
    {
        if (route.Type != "Dwelling" || route.StartNodeID == null || route.EndNodeID == null ||
            route.StartNodeID == route.EndNodeID || !paths.TryGetValue(route.Id, out var path) ||
            path.LinkIDs.Count != 1 || !links.TryGetValue(path.LinkIDs[0], out var link)) return false;
        if (!((link.FromNodeID == route.StartNodeID && link.ToNodeID == route.EndNodeID) ||
              (link.ToNodeID == route.StartNodeID && link.FromNodeID == route.EndNodeID))) return false;
        if (!string.IsNullOrWhiteSpace(link.Name)) return acceptsName(link.Name);

        // Older schemes can lack the link name. Conflicting siding tags cannot establish eligibility.
        var tags = ends[route.StartNodeID].Concat(ends[route.EndNodeID]).Select(e => e.SidingTag)
            .OfType<string>().Where(t => !string.IsNullOrWhiteSpace(t)).ToArray();
        return tags.Length > 0 && tags.All(acceptsName);
    }
}
