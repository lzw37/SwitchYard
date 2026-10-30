using Microsoft.AspNetCore.Mvc;
using SwitchYard.Capacity;

namespace SwitchYard.Service.Controllers;

public partial class StationLayoutController
{
    private IActionResult? ValidateStationThroughRoute(DBConnector db, StationRouteRow route)
    {
        if (StationRouteTypeRules.Normalize(route.Type) != "Through") return null;
        if (string.IsNullOrWhiteSpace(route.StartNodeID) || string.IsNullOrWhiteSpace(route.EndNodeID) ||
            route.StartNodeID == route.EndNodeID)
            return BadRequest("A through route must start and end at two distinct home signals.");

        var ends = LoadStationRouteEnds(db, route.InstanceID!, route.StationSchemeID!);
        var signals = db.Query<StationSignalRow>(
            $"SELECT Type, BindingNodeID FROM {QuoteIdentifier("signal")} WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID", route) ?? [];
        if (!StationRouteTypeRules.IsStationBoundary(StationRouteTypeRules.EndpointType(route.StartNodeID, ends, signals)) ||
            !StationRouteTypeRules.IsStationBoundary(StationRouteTypeRules.EndpointType(route.EndNodeID, ends, signals)))
            return BadRequest("A through route must start and end at home signals (station entrance/exit route endpoints).");

        var linkIDs = ParseStationRouteIdList(route.LinkList);
        if (linkIDs.Count == 0) return BadRequest("A through route must contain the complete path between its home signals.");
        var links = (db.Query<StationLinkRow>(
            $"SELECT ID, FromNodeID, ToNodeID FROM {QuoteIdentifier("link")} WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID", route) ?? [])
            .ToDictionary(link => link.ID, StringComparer.Ordinal);
        var current = route.StartNodeID;
        var path = new List<string> { current };
        var visited = new HashSet<string>(path, StringComparer.Ordinal);
        foreach (var linkID in linkIDs)
        {
            if (!links.TryGetValue(linkID, out var link)) return BadRequest("A through route references a missing Link.");
            var next = link.FromNodeID == current ? link.ToNodeID : link.ToNodeID == current ? link.FromNodeID : null;
            if (next is null || !visited.Add(next)) return BadRequest("A through route must contain a continuous, non-repeating ordered path.");
            path.Add(next);
            current = next;
        }
        if (current != route.EndNodeID) return BadRequest("A through route's Link list must reach its end home signal.");
        var requestedNodes = ParseStationRouteIdList(route.NodeList);
        if (requestedNodes.Count > 0 && !requestedNodes.SequenceEqual(path, StringComparer.Ordinal))
            return BadRequest("A through route's Node list must match its ordered Link path.");

        route.Type = StationRouteTypes.Through.ToString();
        route.NodeList = SerializeStationRouteIdList(path);
        route.LinkList = SerializeStationRouteIdList(linkIDs);
        return null;
    }
}
