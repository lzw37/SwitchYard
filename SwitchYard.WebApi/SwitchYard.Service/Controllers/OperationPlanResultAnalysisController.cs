using Microsoft.AspNetCore.Mvc;
using SwitchYard.Capacity;
using SwitchYard.Service.Models;
using SwitchYard.Service.Services;

namespace SwitchYard.Service.Controllers;

public sealed class ResultAnalysisRequest
{
    public string InstanceId { get; set; } = "";
    public string StationSchemeId { get; set; } = "";
    public string OperationPlanId { get; set; } = "";
    public List<AnalysisPlanReference>? Plans { get; set; }
    public int StartSeconds { get; set; }
    public int EndSeconds { get; set; } = 86400;
    public int StepMinutes { get; set; } = 60;
}

public sealed record AnalysisPlanReference(string StationSchemeId, string OperationPlanId);

public partial class OperationPlanController
{
    [HttpPost]
    public IActionResult GetResultAnalysis([FromBody] ResultAnalysisRequest request) => AnalyzePlans(request, false);

    [HttpPost]
    public IActionResult CompareResultAnalysis([FromBody] ResultAnalysisRequest request) => AnalyzePlans(request, true);

    private IActionResult AnalyzePlans(ResultAnalysisRequest request, bool compare)
    {
        try
        {
            var instanceId = AnalysisId(request.InstanceId);
            var window = new AnalysisWindow(request.StartSeconds, request.EndSeconds, request.StepMinutes);
            window.Validate();
            var references = compare ? request.Plans ?? [] : [new AnalysisPlanReference(request.StationSchemeId, request.OperationPlanId)];
            if (compare && references.Count > 12) return BadRequest(new { message = "一次最多可比较 12 份作业计划。" });
            var plans = references.Select(p => new AnalysisPlanReference(AnalysisId(p?.StationSchemeId),
                AnalysisId(p?.OperationPlanId))).Distinct().ToArray();
            if (compare && plans.Length < 2) return BadRequest(new { message = "请选择至少两份不同的作业计划。" });

            var db = GetCapacityDbConnector();
            var auth = ValidateCapacityInstanceOwnershipOrFail(db, instanceId);
            if (auth != null) return auth;
            // Read all chosen scopes in one snapshot, including legacy occupation materialization.
            db.BeginTransaction();
            AnalysisPlanData[] data;
            try
            {
                data = plans.Select(plan => ReadAnalysisPlan(db, instanceId, plan)).ToArray();
                db.Commit();
            }
            catch { db.Rollback(); throw; }

            if (!compare) return Ok(ResultAnalysisCalculator.Calculate(data[0], window));
            var items = data.Select(plan =>
            {
                var result = ResultAnalysisCalculator.Calculate(plan, window, includeDetails: false);
                return new { result.StationSchemeId, result.StationSchemeName, result.OperationPlanId, result.OperationPlanName, result.Summary };
            }).ToArray();
            return Ok(new { items });
        }
        catch (ArgumentException ex) { return BadRequest(new { message = ex.Message }); }
        catch (KeyNotFoundException ex) { return NotFound(new { message = ex.Message }); }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to analyze operation plans.");
            return StatusCode(500, new { message = "读取作业计划分析数据失败。" });
        }
    }

    private static string AnalysisId(string? id)
    {
        id = id?.Trim();
        if (string.IsNullOrEmpty(id) || id.Length > 50) throw new ArgumentException("请选择有效的实例、站场方案和作业计划。");
        return id;
    }

    private static AnalysisPlanData ReadAnalysisPlan(DBConnector db, string instanceId, AnalysisPlanReference plan)
    {
        var scope = new ProcessScope { InstanceID = instanceId, StationSchemeID = plan.StationSchemeId, OperationPlanID = plan.OperationPlanId };
        const string station = "InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID";
        const string planFilter = station + " AND OperationPlanID=@OperationPlanID";
        var names = db.Query<PlanAnalysisNames>(@"SELECT s.Name AS StationSchemeName, p.Name AS OperationPlanName
            FROM operationplan p JOIN stationscheme s ON s.ID=p.StationSchemeID AND s.InstanceID=p.InstanceID
            WHERE p.InstanceID=@InstanceID AND p.StationSchemeID=@StationSchemeID AND p.OperationPlanID=@OperationPlanID", scope)?.SingleOrDefault()
            ?? throw new KeyNotFoundException($"站场方案 {scope.StationSchemeID} 下不存在作业计划 {scope.OperationPlanID}。");
        var movements = db.Query<MovementRow>($"SELECT * FROM movement WHERE {planFilter}", scope) ?? [];
        var legacyMovements = new List<MovementRow>();
        foreach (var movement in movements)
        {
            movement.CellOccupations = MovementCellOccupations.Read(movement.CellOccupationsJson);
            // Imported rows may have neither a chosen route nor a schedule. A candidate route
            // and a missing clock treated as midnight do not establish an actual occupation.
            if (movement.CellOccupations == null && !string.IsNullOrWhiteSpace(movement.Route) &&
                !string.IsNullOrWhiteSpace(movement.EarliestStartTime) && !string.IsNullOrWhiteSpace(movement.LatestEndTime))
                legacyMovements.Add(movement);
        }
        MovementCellOccupationStore.Materialize(db, scope.InstanceID, scope.StationSchemeID, scope.OperationPlanID, legacyMovements);
        return new AnalysisPlanData
        {
            StationSchemeId = scope.StationSchemeID, StationSchemeName = names.StationSchemeName ?? scope.StationSchemeID,
            OperationPlanId = scope.OperationPlanID, OperationPlanName = names.OperationPlanName ?? scope.OperationPlanID,
            Trains = db.Query<TrainRow>($"SELECT ID FROM train WHERE {planFilter} ORDER BY ID", scope) ?? [],
            Movements = movements, Snapshots = TrainProcessSnapshotStore.LoadAll(db, scope),
            Routes = db.Query<StationRouteRow>($"SELECT ID, Description, SwitchList FROM stationroute WHERE {station}", scope) ?? [],
            Cells = db.Query<AnalysisResource>($"SELECT ID AS Id, Name FROM cell WHERE {station}", scope) ?? [],
            Switches = db.Query<AnalysisResource>($"SELECT ID AS Id, Name FROM {QuoteIdentifier("switch")} WHERE {station}", scope) ?? []
        };
    }

    private sealed class PlanAnalysisNames
    {
        public string? StationSchemeName { get; set; }
        public string? OperationPlanName { get; set; }
    }
}
