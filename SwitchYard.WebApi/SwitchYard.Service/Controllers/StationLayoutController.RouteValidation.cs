using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using SwitchYard.Capacity;
using SwitchYard.Service.StationLayout;

namespace SwitchYard.Service.Controllers;

public partial class StationLayoutController
{
    public sealed record RouteValidationRequest(string InstanceID, string StationSchemeID, string? ConfirmationToken);
    private sealed record RouteDifference(string Field, List<string> Actual, List<string> Expected);
    private sealed record RouteIssue(string Id, string? Description, string? Start, string? End,
        string? Blocker, List<RouteDifference> Differences);

    [HttpPost(Name = "ValidateStationRoutes")]
    public IActionResult ValidateStationRoutes([FromBody] RouteValidationRequest request)
    {
        var instanceID = request.InstanceID?.Trim();
        var stationSchemeID = request.StationSchemeID?.Trim();
        if (string.IsNullOrEmpty(instanceID) || string.IsNullOrEmpty(stationSchemeID))
            return BadRequest("InstanceID and StationSchemeID are required.");

        try
        {
            var db = GetCapacityDbConnector();
            var denied = ValidateCapacityInstanceOwnershipOrFail(db, instanceID);
            if (denied != null) return denied;
            if (!StationSchemeIDExists(db, instanceID, stationSchemeID)) return NotFound("Station scheme not found.");

            var scope = new { InstanceID = instanceID, StationSchemeID = stationSchemeID };
            var confirming = request.ConfirmationToken != null;

            db.BeginTransaction();
            try
            {
                if (confirming) LegacyStationLayoutRepository.EnsureRevisionRowLocked(db, instanceID, stationSchemeID);
                var routes = ReadValidationRows<StationRouteRow>(db, "stationroute", scope, forUpdate: confirming);
                var validator = LoadRouteValidator(db, scope);
                var issues = new List<RouteIssue>();
                var repairs = new List<(StationRouteRow Route, StationRouteSearchResult Expected)>();
                foreach (var route in routes)
                {
                    var issue = validator.Inspect(route, out var expected);
                    if (issue == null) continue;
                    issues.Add(issue);
                    if (expected != null) repairs.Add((route, expected));
                }

                var token = ConfirmationHash(new { scope, issues });
                var changed = confirming && request.ConfirmationToken != token;
                var corrected = 0;
                if (confirming && !changed)
                {
                    foreach (var (route, expected) in repairs)
                    {
                        ApplyRouteComposition(route, expected);
                        var count = db.ExecuteNonQuery($@"UPDATE {QuoteIdentifier("stationroute")}
                            SET NodeList=@NodeList, LinkList=@LinkList, SwitchList=@SwitchList,
                                CellList=@CellList, SignalList=@SignalList
                            WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID AND ID=@ID", route);
                        if (count != 1) throw new InvalidOperationException("Station route changed during correction.");
                        corrected++;
                    }
                    issues.RemoveAll(issue => issue.Blocker == null);
                    db.Commit();
                }
                return Ok(new { routes, issues, corrected, changed, confirmationToken = issues.Any(i => i.Blocker == null) ? token : null });
            }
            finally { db.Rollback(); }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to validate station routes for {InstanceID}/{StationSchemeID}.", instanceID, stationSchemeID);
            return StatusCode(500, "Failed to validate station routes.");
        }
    }

    private static string ConfirmationHash<T>(T value) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value)));

    private static List<T> ReadValidationRows<T>(DBConnector db, string table, object scope, bool forUpdate = false) =>
        db.Query<T>($"SELECT * FROM {QuoteIdentifier(table)} WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID ORDER BY ID" +
            (forUpdate && DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? " FOR UPDATE" : ""), scope) ?? [];

    private static RouteValidator LoadRouteValidator(DBConnector db, object scope) => new(
        ReadValidationRows<StationNodeRow>(db, "node", scope), ReadValidationRows<StationLinkRow>(db, "link", scope),
        new RouteEquipmentIndex(ReadValidationRows<StationSwitchRow>(db, "switch", scope),
            ReadValidationRows<StationSignalRow>(db, "signal", scope), ReadValidationRows<StationCellRow>(db, "cell", scope)));

    private static void ApplyRouteComposition(StationRouteRow route, StationRouteSearchResult expected)
    {
        route.NodeList = SerializeStationRouteIdList(expected.NodeIds);
        route.LinkList = SerializeStationRouteIdList(expected.LinkIds);
        route.SwitchList = SerializeStationRouteIdList(expected.SwitchIds);
        route.CellList = SerializeStationRouteIdList(expected.CellIds);
        route.SignalList = SerializeStationRouteIdList(expected.SignalIds);
    }

    private IActionResult? ValidateRouteDraftForSave(DBConnector db, StationRouteRow draft, StationRouteRow? existing,
        string? correctionToken, bool create)
    {
        var allowUnnamed = IsDwellingRouteType(existing?.Type) &&
            ParseStationRouteIdList(existing?.LinkList).SequenceEqual(ParseStationRouteIdList(draft.LinkList));
        var issue = LoadRouteValidator(db, draft).Inspect(draft, out var expected, allowUnnamed);
        string? token = null;
        if (issue != null && expected != null)
        {
            // Including existing IDs for a new route prevents a retried confirmation inserting it twice.
            var existingIDs = create ? db.Query<string>($@"SELECT ID FROM {QuoteIdentifier("stationroute")}
                WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID
                  AND StartNodeID=@StartNodeID AND EndNodeID=@EndNodeID ORDER BY ID", draft) : null;
            token = ConfirmationHash(new { draft, existing, existingIDs, issue });
            ApplyRouteComposition(draft, expected);
        }
        if (expected != null)
        {
            // Check the proposed composition before offering a correction that could not be saved.
            string? blocker = null;
            if (ValidateStationDwellingRoute(db, draft) != null) blocker = "dwellingTrack";
            else if (ValidateStationThroughRoute(db, draft) != null) blocker = "throughEndpoints";
            if (blocker != null)
            {
                issue = new(draft.ID ?? "", draft.Description, draft.StartNodeID, draft.EndNodeID, blocker, issue?.Differences ?? []);
                token = null;
            }
        }
        if (issue == null || (token != null && token == correctionToken)) return null;
        return UnprocessableEntity(new { issue, confirmationToken = token, changed = correctionToken != null });
    }

    // Generation, rematching and validation use the same traversal order. A circuit spanning
    // several links belongs at its first encounter; IDs break ties at the same node or link.
    private sealed class RouteEquipmentIndex(List<StationSwitchRow> switches, List<StationSignalRow> signals, List<StationCellRow> cells)
    {
        private readonly ILookup<string?, StationSwitchRow> switchesByNode = switches
            .OrderBy(item => item.ID, StringComparer.Ordinal).ToLookup(item => item.BindingNodeID?.Trim());
        private readonly ILookup<string?, StationSignalRow> signalsByNode = signals
            .OrderBy(item => item.ID, StringComparer.Ordinal).ToLookup(item => item.BindingNodeID?.Trim());
        private readonly ILookup<string, StationCellRow> cellsByLink = cells.OrderBy(cell => cell.ID, StringComparer.Ordinal)
            .SelectMany(cell => ParseStationRouteIdList(cell.LinkIDList).Select(link => (link, cell)))
            .ToLookup(pair => pair.link, pair => pair.cell);

        public StationRouteSearchResult Match(List<string> nodes, List<string> links)
        {
            var routeSwitches = nodes.SelectMany(id => switchesByNode[id]).ToList();
            var routeSignals = nodes.SelectMany(id => signalsByNode[id]).ToList();
            var routeCells = links.SelectMany(id => cellsByLink[id]).DistinctBy(cell => cell.ID).ToList();
            return new()
            {
                NodeIds = nodes, LinkIds = links, Switches = routeSwitches, Signals = routeSignals, Cells = routeCells,
                SwitchIds = NormalizeStationRouteIdList(routeSwitches.Select(s => s.ID ?? "")),
                SignalIds = NormalizeStationRouteIdList(routeSignals.Select(s => s.ID ?? "")),
                CellIds = NormalizeStationRouteIdList(routeCells.Select(c => c.ID ?? "")),
            };
        }
    }

    private sealed class RouteValidator(List<StationNodeRow> nodes, List<StationLinkRow> links, RouteEquipmentIndex equipment)
    {
        private readonly Dictionary<string, StationNodeRow> nodesByID = nodes.ToDictionary(n => n.ID);
        private readonly Dictionary<string, StationLinkRow> linksByID = links.ToDictionary(l => l.ID);
        private readonly ILookup<(string, string), StationLinkRow> linksByPair = links.ToLookup(l => Pair(l.FromNodeID, l.ToNodeID));
        private readonly Lazy<StationRouteSearcher> searcher = new(() => new(nodes, links));
        private readonly Dictionary<(string, string), List<StationRoute>> alternatives = new();

        private static (string, string) Pair(string a, string b) => string.CompareOrdinal(a, b) <= 0 ? (a, b) : (b, a);

        public RouteIssue? Inspect(StationRouteRow route, out StationRouteSearchResult? expected, bool allowUnnamedDwellingTrack = true)
        {
            var result = Resolve(route, allowUnnamedDwellingTrack);
            expected = result.Expected;
            List<RouteDifference> differences = [];
            if (expected != null)
            {
                Compare("nodeList", route.NodeList, expected.NodeIds);
                Compare("linkList", route.LinkList, expected.LinkIds);
                Compare("switchList", route.SwitchList, expected.SwitchIds);
                Compare("cellList", route.CellList, expected.CellIds);
                Compare("signalList", route.SignalList, expected.SignalIds);
                if (differences.Count == 0) return null;
            }
            return new(route.ID ?? "", route.Description, route.StartNodeID, route.EndNodeID, result.Blocker, differences);

            void Compare(string field, string? stored, List<string> wanted)
            {
                var actual = ParseStationRouteIdList(stored);
                if (!actual.SequenceEqual(wanted)) differences.Add(new(field, actual, wanted));
            }
        }

        private (StationRouteSearchResult? Expected, string? Blocker) Resolve(StationRouteRow route, bool allowUnnamedDwellingTrack)
        {
            var start = route.StartNodeID?.Trim() ?? "";
            var end = route.EndNodeID?.Trim() ?? "";
            if (!nodesByID.ContainsKey(start) || !nodesByID.ContainsKey(end)) return (null, "missingEndpoint");
            if (start == end) return (null, "sameEndpoint");

            var savedLinks = ParseStationRouteIdList(route.LinkList);
            var dwelling = IsDwellingRouteType(route.Type);
            var path = TraceLinks(start, savedLinks);
            if (path != null && path[^1] == end && (!dwelling || savedLinks.Count == 1 &&
                (allowUnnamedDwellingTrack || !string.IsNullOrWhiteSpace(linksByID[savedLinks[0]].Name))))
                return (equipment.Match(path, savedLinks), null);

            if (dwelling)
            {
                var tracks = linksByPair[Pair(start, end)].Where(link => !string.IsNullOrWhiteSpace(link.Name)).Take(2).ToList();
                return tracks.Count == 1 ? (equipment.Match([start, end], [tracks[0].ID]), null)
                    : (null, tracks.Count == 0 ? "noPath" : "ambiguous");
            }

            // The node sequence can disambiguate a branch after a Link ID changes.
            var savedNodes = ParseStationRouteIdList(route.NodeList);
            if (savedNodes.Count >= 2 && savedNodes[0] == start && savedNodes[^1] == end &&
                savedNodes.All(nodesByID.ContainsKey) && savedNodes.Distinct().Count() == savedNodes.Count)
            {
                var rebuilt = new List<string>();
                bool ambiguous = false;
                for (var i = 1; i < savedNodes.Count; i++)
                {
                    var choices = linksByPair[Pair(savedNodes[i - 1], savedNodes[i])].ToList();
                    if (choices.Count == 0) break;
                    var retained = choices.FirstOrDefault(link => i <= savedLinks.Count && link.ID == savedLinks[i - 1]);
                    if (choices.Count > 1 && retained == null) ambiguous = true;
                    rebuilt.Add((retained ?? choices[0]).ID);
                }
                if (rebuilt.Count == savedNodes.Count - 1)
                    return ambiguous ? (null, "ambiguous") : (equipment.Match(savedNodes, rebuilt), null);
            }

            try
            {
                if (!alternatives.TryGetValue((start, end), out var candidates))
                    alternatives[(start, end)] = candidates = searcher.Value.Search(nodesByID[start], nodesByID[end], maxResults: 2);
                if (candidates.Count != 1) return (null, candidates.Count == 0 ? "noPath" : "ambiguous");
                var candidate = candidates[0];
                return (equipment.Match(candidate.Nodes.Select(n => n.ID).ToList(), candidate.Links.Select(l => l.ID).ToList()), null);
            }
            catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
            {
                // A damaged layout can still validate other routes whose saved links are intact.
                return (null, "invalidLayout");
            }
        }

        private List<string>? TraceLinks(string start, List<string> links)
        {
            List<string> path = [start];
            HashSet<string> seen = [start];
            foreach (var id in links)
            {
                if (!linksByID.TryGetValue(id, out var link)) return null;
                var current = path[^1];
                var next = link.FromNodeID == current ? link.ToNodeID : link.ToNodeID == current ? link.FromNodeID : null;
                if (next == null || !nodesByID.ContainsKey(next) || !seen.Add(next)) return null;
                path.Add(next);
            }
            return path;
        }
    }
}
