using System;
using System.Linq;

namespace SwitchYard.Capacity
{
    public class StationRoute
    {
        public DirectiveGraphDirections Direction { get; set; }

        public StationNodeRow StartNode { get; set; } = null!;

        public StationNodeRow EndNode { get; set; } = null!;

        public List<StationLinkRow> Links { get; set; } = new();

        public List<StationNodeRow> Nodes { get; set; } = new();

        public StationRouteTypes Type {  get; set; }
    }

    public enum StationRouteTypes
    {
        None,
        Arrival,
        Departure,
        Shunting,
        Locomotive,
        Dwelling,
        Through,
    }

    public enum RouteEndTypes
    {
        None,
        StationGate,
        DepartureSignal,
        ShuntingSignal,
    }

    public class StationRouteEnd
    {
        public StationNodeRow BindingStationNode { get; set; }

        public RouteEndTypes Type { get; set; }

        public string? SegmentTag { get; set; }

        public string? SidingTag { get; set; }
    }

    public class StationRouteSearcher
    {
        private readonly Dictionary<string, StationNodeRow> _stationNodeByID;

        private readonly Dictionary<string, StationLinkRow> _stationLinkByID;

        private readonly IReadOnlyCollection<StationRouteEndRow>? _routeEnds;
        private readonly IReadOnlyCollection<StationSignalRow>? _signals;

        public List<DirectiveGraph> directiveGraphs { get; set; } = new();

        public StationRouteSearcher(List<StationNodeRow> stationNodes, List<StationLinkRow> stationLinks,
            IReadOnlyCollection<StationRouteEndRow>? routeEnds = null, IReadOnlyCollection<StationSignalRow>? signals = null)
        {
            ArgumentNullException.ThrowIfNull(stationNodes);
            ArgumentNullException.ThrowIfNull(stationLinks);

            _stationNodeByID = BuildStationNodeLookup(stationNodes);
            _stationLinkByID = BuildStationLinkLookup(stationLinks);
            _routeEnds = routeEnds;
            _signals = signals;

            var builder = new DirectiveGraphBuilder();
            directiveGraphs = builder.BuildDirectiveGraphs(stationNodes, stationLinks);
        }

        public List<StationRoute> Search(StationNodeRow startNode, StationNodeRow endNode)
            => Search(startNode, endNode, int.MaxValue);

        public List<StationRoute> Search(StationNodeRow startNode, StationNodeRow endNode, int maxResults)
        {
            ArgumentNullException.ThrowIfNull(startNode);
            ArgumentNullException.ThrowIfNull(endNode);

            if (!_stationNodeByID.ContainsKey(startNode.ID))
            {
                throw new ArgumentException($"Start node {startNode.ID} does not exist in the station network.", nameof(startNode));
            }

            if (!_stationNodeByID.ContainsKey(endNode.ID))
            {
                throw new ArgumentException($"End node {endNode.ID} does not exist in the station network.", nameof(endNode));
            }

            var routes = new List<StationRoute>();

            foreach (var directiveGraph in directiveGraphs) 
            {
                if (routes.Count >= maxResults) break;
                routes.AddRange(SearchDirectiveGraph(directiveGraph, startNode.ID, endNode.ID, maxResults - routes.Count));
            }

            return routes;
        }

        private static Dictionary<string, StationNodeRow> BuildStationNodeLookup(IEnumerable<StationNodeRow> stationNodes)
        {
            var nodeByID = new Dictionary<string, StationNodeRow>();

            foreach (var node in stationNodes)
            {
                if (!nodeByID.TryAdd(node.ID, node))
                {
                    throw new ArgumentException($"Duplicate StationNode ID {node.ID}.", nameof(stationNodes));
                }
            }

            return nodeByID;
        }

        private static Dictionary<string, StationLinkRow> BuildStationLinkLookup(IEnumerable<StationLinkRow> stationLinks)
        {
            var linkByID = new Dictionary<string, StationLinkRow>();

            foreach (var link in stationLinks)
            {
                if (!linkByID.TryAdd(link.ID, link))
                {
                    throw new ArgumentException($"Duplicate StationLink ID {link.ID}.", nameof(stationLinks));
                }
            }

            return linkByID;
        }

        private List<StationRoute> SearchDirectiveGraph(DirectiveGraph directiveGraph, string startNodeID, string endNodeID, int maxResults)
        {
            var routes = new List<StationRoute>();
            // A batch check can include disconnected endpoints. Skip branches that cannot
            // reach the destination instead of enumerating every path through those branches.
            var predecessors = directiveGraph.Links.ToLookup(link => link.ToNodeID, link => link.FromNodeID);
            var canReachEnd = new HashSet<string> { endNodeID };
            var pending = new Stack<string>();
            pending.Push(endNodeID);
            while (pending.TryPop(out var node))
            {
                foreach (var previous in predecessors[node])
                    if (canReachEnd.Add(previous)) pending.Push(previous);
            }
            if (!canReachEnd.Contains(startNodeID)) return routes;
            var outgoingLinksByNodeID = directiveGraph.Nodes.ToDictionary(node => node.ID, _ => new List<DirectiveGraphLink>());

            foreach (var link in directiveGraph.Links.OrderBy(link => link.ID))
            {
                if (!outgoingLinksByNodeID.TryGetValue(link.FromNodeID, out var outgoingLinks))
                {
                    throw new InvalidOperationException(
                        $"Directive graph {directiveGraph.Direction} contains link {link.ID} with missing from-node {link.FromNodeID}.");
                }

                outgoingLinks.Add(link);
            }

            var currentLinks = new List<DirectiveGraphLink>();
            var visitedNodeIDs = new HashSet<string> { startNodeID };

            void SearchFrom(string currentNodeID)
            {
                if (currentNodeID == endNodeID)
                {
                    routes.Add(BuildStationRoute(directiveGraph.Direction, startNodeID, endNodeID, currentLinks));
                    return;
                }

                if (!outgoingLinksByNodeID.TryGetValue(currentNodeID, out var outgoingLinks))
                {
                    return;
                }

                foreach (var link in outgoingLinks)
                {
                    if (!canReachEnd.Contains(link.ToNodeID) || !visitedNodeIDs.Add(link.ToNodeID))
                    {
                        continue;
                    }

                    currentLinks.Add(link);
                    SearchFrom(link.ToNodeID);
                    currentLinks.RemoveAt(currentLinks.Count - 1);
                    visitedNodeIDs.Remove(link.ToNodeID);
                    if (routes.Count >= maxResults) break;
                }
            }

            SearchFrom(startNodeID);
            return routes;
        }

        private StationRoute BuildStationRoute(
            DirectiveGraphDirections direction,
            string startNodeID,
            string endNodeID,
            IReadOnlyCollection<DirectiveGraphLink> directiveLinks)
        {
            var routeNodeIDs = new List<string> { startNodeID };
            var stationLinks = new List<StationLinkRow>();

            foreach (var directiveLink in directiveLinks)
            {
                if (!_stationLinkByID.TryGetValue(directiveLink.ID, out var stationLink))
                {
                    throw new InvalidOperationException($"Directive graph link {directiveLink.ID} cannot be mapped to a station link.");
                }

                stationLinks.Add(stationLink);
                routeNodeIDs.Add(directiveLink.ToNodeID);
            }

            var stationNodes = routeNodeIDs
                .Select(nodeID =>
                {
                    if (!_stationNodeByID.TryGetValue(nodeID, out var stationNode))
                    {
                        throw new InvalidOperationException($"Directive graph node {nodeID} cannot be mapped to a station node.");
                    }

                    return stationNode;
                })
                .ToList();

            return new StationRoute
            {
                Direction = direction,
                StartNode = _stationNodeByID[startNodeID],
                EndNode = _stationNodeByID[endNodeID],
                Links = stationLinks,
                Nodes = stationNodes,
                Type = _routeEnds is null && _signals is null ? StationRouteTypes.None
                    : StationRouteTypeRules.Infer(startNodeID, endNodeID, _routeEnds ?? [], _signals ?? [])
            };
        }
    }
}
