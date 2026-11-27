using SwitchYard.Capacity;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

internal static class OperationProcessFeasibilityParameters
{
    // Templates have no train type. Use the selected parameter set's generic train-type rows,
    // exactly as the editor's route-duration import does; never borrow another parameter set.
    public static Dictionary<string, ProcessRouteTiming> Load(DBConnector db, ProcessScope scope, string parameterSetID)
    {
        var parameters = new { scope.InstanceID, scope.StationSchemeID, CalculationParameterSetID = parameterSetID };
        const string filter = "WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID";
        var routes = db.Query<StationRouteRow>($"SELECT ID, `Type`, CellList FROM stationroute {filter}", parameters) ?? new();
        var cells = (db.Query<StationCapacityLayoutCellRow>($"SELECT ID, Name FROM cell {filter}", parameters) ?? new())
            .Where(cell => cell.Id is not null).ToDictionary(cell => cell.Id!, cell => cell.Name ?? cell.Id!);
        var times = db.Query<StationCapacityLayoutRouteOperationTimeRow>(
            $"SELECT RouteID, OperationTimeS FROM stationrouteoperationtime {filter} AND CalculationParameterSetID=@CalculationParameterSetID AND COALESCE(TrainTypeID, '')=''", parameters) ?? new();
        var occupations = db.Query<StationRouteTimeRow>(
            $"SELECT RouteID, CellID, StartOccupationShift, EndOccupationShift FROM stationroutetime {filter} AND CalculationParameterSetID=@CalculationParameterSetID AND COALESCE(TrainTypeID, '')=''", parameters) ?? new();
        var timesByRoute = times.ToLookup(time => time.RouteId, StringComparer.Ordinal);
        var occupationsByRouteAndCell = occupations.ToLookup(row => (row.RouteID, row.CellID));
        var result = new Dictionary<string, ProcessRouteTiming>(StringComparer.Ordinal);
        foreach (var route in routes.Where(route => route.ID is not null))
        {
            var timing = new ProcessRouteTiming { OperationTimeSeconds = timesByRoute[route.ID].FirstOrDefault()?.OperationTimeS };
            // A dwelling's duration is specified by the activity; it has no required traversal time.
            if (timing.OperationTimeSeconds is null && StationRouteTypeRules.Normalize(route.Type) == "Dwelling") timing.OperationTimeSeconds = 0;
            if (timing.OperationTimeSeconds is not double duration || !double.IsFinite(duration) || duration < 0)
                timing.MissingParameters.Add("未配置有效的通用车种进路作业时间");
            if (route.CellList is null) timing.MissingParameters.Add("未配置进路占用资源列表");
            foreach (var id in StationCapacityInputBuilder.ParseList(route.CellList))
            {
                var row = occupationsByRouteAndCell[(route.ID, id)].FirstOrDefault();
                if (!cells.TryGetValue(id, out var name)) { timing.MissingParameters.Add($"资源 {id} 不存在"); continue; }
                if (row?.StartOccupationShift is not int start || row.EndOccupationShift is not int end)
                { timing.MissingParameters.Add($"资源“{name}”（{id}）缺少占用起止偏移"); continue; }
                timing.Occupations.Add(new(id, name, start, end));
            }
            result[route.ID!] = timing;
        }
        return result;
    }
}
