using Microsoft.AspNetCore.Mvc;
using SwitchYard.Capacity;
using SwitchYard.Service.Services;
using System.Text.Json.Nodes;

namespace SwitchYard.Service.Controllers;

public partial class StationLayoutController
{
    [HttpPost(Name = "GetOperationPlanChartResources")]
    public IActionResult GetOperationPlanChartResources([FromBody] ChartResourcesRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.InstanceID) || string.IsNullOrWhiteSpace(request.StationSchemeID)
            || request.Pairs is null || request.Pairs.Count > 10000 || request.Pairs.Any(pair => pair is null || string.IsNullOrWhiteSpace(pair.RouteID)))
            return BadRequest("A station scope and at most 10000 route/type pairs are required.");
        var db = GetCapacityDbConnector();
        var auth = ValidateCapacityInstanceOwnershipOrFail(db, request.InstanceID);
        if (auth is not null) return auth;
        try
        {
            db.BeginTransaction();
            const string filter = "InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID";
            var cells = db.Query<StationCellRow>($"SELECT ID,Name,LinkIDList FROM cell WHERE {filter}", request) ?? [];
            var nodes = (db.Query<ChartNodeRow>($"SELECT ID,X,Y,ExtraProperties FROM node WHERE {filter}", request) ?? []).Select(row =>
            {
                var extra = string.IsNullOrWhiteSpace(row.ExtraProperties) ? null : JsonNode.Parse(row.ExtraProperties);
                return new { row.ID, row.X, row.Y, Name = (extra?["name"] ?? extra?["Name"] ?? extra?["description"] ?? extra?["Description"])?.GetValue<string>() ?? "" };
            }).ToList();
            var tracks = (db.Query<StationCapacityLayoutLinkRow>($"SELECT ID,Name,FromNodeID,ToNodeID,X1,Y1,X2,Y2 FROM link WHERE {filter}", request) ?? [])
                .Select(row => new { ID = row.Id, row.Name, FromNodeID = row.FromNodeId, ToNodeID = row.ToNodeId, row.X1, row.Y1, row.X2, row.Y2 }).ToList();
            var pairs = request.Pairs.DistinctBy(pair => (pair.RouteID, pair.TrainTypeID ?? "", pair.CalculationParameterSetID ?? "")).ToList();
            var routeIDs = pairs.Select(pair => pair.RouteID).Distinct(StringComparer.Ordinal).ToArray();
            var parameters = new { request.InstanceID, request.StationSchemeID, routeIDs };
            var routes = routeIDs.Length == 0 ? [] : db.Query<StationRouteRow>($"SELECT ID,CellList,InterruptCellList FROM stationroute WHERE {filter} AND ID IN @routeIDs", parameters) ?? [];
            var times = routeIDs.Length == 0 ? [] : db.Query<StationRouteTimeRow>($"SELECT CalculationParameterSetID,RouteID,TrainTypeID,CellID,StartOccupationShift,EndOccupationShift FROM stationroutetime WHERE {filter} AND RouteID IN @routeIDs", parameters) ?? [];
            var routesById = routes.ToDictionary(route => route.ID!, StringComparer.Ordinal);
            var parameterSets = new CalculationParameterSets(db, request.InstanceID, request.StationSchemeID);
            var timesByPair = times.ToLookup(row => (row.RouteID, row.TrainTypeID ?? "", row.CalculationParameterSetID ?? CalculationParameterSets.InitialDefaultID));
            var routeTimes = pairs.Select(pair =>
            {
                var route = routesById.GetValueOrDefault(pair.RouteID);
                var rows = timesByPair[(pair.RouteID, pair.TrainTypeID ?? "", parameterSets.Resolve(pair.CalculationParameterSetID))].ToList();
                return new { pair.RouteID, CalculationParameterSetID = pair.CalculationParameterSetID ?? "", TrainTypeID = pair.TrainTypeID ?? "", Rows = OrderStationRouteTimesByCellList(rows, route?.CellList, route?.InterruptCellList, rows.Count > 0) };
            }).ToList();
            return Ok(new { cells = cells.Select(row => new { row.ID, row.Name, row.LinkIDList }), nodes, tracks, routeTimes });
        }
        catch (Exception ex) { _logger.LogError(ex, "Failed to load chart resources."); return StatusCode(500, "Failed to load chart resources."); }
        finally { db.Rollback(); }
    }
    public sealed class ChartResourcesRequest
    {
        public string InstanceID { get; set; } = "";
        public string StationSchemeID { get; set; } = "";
        public List<ChartRoutePair> Pairs { get; set; } = [];
    }
    public sealed class ChartRoutePair { public string? CalculationParameterSetID { get; set; } public string RouteID { get; set; } = ""; public string? TrainTypeID { get; set; } }
    private sealed class ChartNodeRow
    {
        public string ID { get; set; } = "";
        public double? X { get; set; }
        public double? Y { get; set; }
        public string? ExtraProperties { get; set; }
    }
}
