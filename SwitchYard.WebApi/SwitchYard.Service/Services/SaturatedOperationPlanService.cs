using System.Text.Json;
using SwitchYard.Capacity;
using SwitchYard.Service.Controllers;
using SwitchYard.Service.Models;
using SwitchYard.Service.Utils;

namespace SwitchYard.Service.Services;

public sealed class SaturatedPlanJobContext
{
    public string InstanceId { get; init; } = string.Empty;
    public string StationSchemeId { get; init; } = string.Empty;
    public string SourceOperationPlanId { get; init; } = string.Empty;
    public string PresetId { get; init; } = string.Empty;
    public string PresetName { get; init; } = string.Empty;
    public string RequestedBy { get; init; } = string.Empty;
    public bool RequestedByAdmin { get; init; }
    public SolveSourcePlanSnapshot? SourceSnapshot { get; init; }
}

public sealed class SolveSourcePlanSnapshot
{
    public OperationPlanRow Plan { get; set; } = new();
    public List<TrainRow> Trains { get; set; } = new();
    public List<MovementRow> Movements { get; set; } = new();
    public List<TrainProcessSnapshot> Processes { get; set; } = new();
}

public sealed partial class SaturatedOperationPlanService
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public OperationPlanRow Save(
        SaturatedPlanJobContext context,
        JsonElement resultElement,
        string jobId,
        string? taskName = null,
        JsonElement? inputElement = null,
        StoredCapacitySolveJob? previousRun = null,
        Action<DBConnector, OperationPlanRow>? onSaved = null,
        ICollection<string>? warnings = null)
    {
        warnings ??= new List<string>();
        AppendSolverWarnings(resultElement, warnings);
        var result = resultElement.Deserialize<StationCapacitySolveResult>(JsonOptions)
            ?? throw new InvalidOperationException("CapacityAgent 返回的求解结果为空。");
        if (!result.HasSolution ||
            !(string.Equals(result.Status, "optimal", StringComparison.OrdinalIgnoreCase) ||
              string.Equals(result.Status, "feasible", StringComparison.OrdinalIgnoreCase)))
        {
            warnings.Add($"求解未标记为可行解，已按返回数据保存，状态：{result.Status}。");
        }
        if (result.Trains.Count == 0 || result.Trains.All(train => train.Movements.Count == 0))
        {
            warnings.Add("求解结果中没有列车作业，已保存返回数据及空结果计划。");
        }

        var db = DBConnector.GetDBConnector(DBConnector.CapacityDatabaseSectionName);

        db.BeginTransaction();
        try
        {
            ValidateOwner(db, context);
            var targetPlan = WriteResultPlan(db, context, result, jobId, taskName, inputElement, previousRun, warnings);
            onSaved?.Invoke(db, targetPlan);
            db.Commit();
            return targetPlan;
        }
        catch
        {
            db.Rollback();
            throw;
        }
    }

    /// <summary>将代理结果提示带入任务提示；即使结果计划无法生成，也保留可识别的原始提示。</summary>
    internal static void AppendSolverWarnings(JsonElement resultElement, ICollection<string> warnings)
    {
        if (resultElement.ValueKind != JsonValueKind.Object) return;
        foreach (var property in resultElement.EnumerateObject())
        {
            if (!string.Equals(property.Name, "warnings", StringComparison.OrdinalIgnoreCase) ||
                property.Value.ValueKind != JsonValueKind.Array) continue;
            foreach (var item in property.Value.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.String) continue;
                var message = item.GetString()?.Trim();
                if (!string.IsNullOrEmpty(message) && !warnings.Contains(message)) warnings.Add(message);
            }
        }
    }

    private static OperationPlanRow WriteResultPlan(DBConnector db, SaturatedPlanJobContext context,
        StationCapacitySolveResult result, string jobId, string? taskName, JsonElement? inputElement, StoredCapacitySolveJob? previousRun,
        ICollection<string> warnings)
    {
        // A copied project remaps plan IDs. Prefer the last saved plan reference on the job.
        var generatedPlanId = $"sat-{jobId}"[..Math.Min(31, 4 + jobId.Length)];
        var targetPlanId = previousRun?.Job.ResultOperationPlanId;
        if (string.IsNullOrEmpty(targetPlanId))
        {
            var legacy = db.Query<OperationPlanRow>(@"SELECT * FROM operationplan
                WHERE InstanceID=@InstanceId AND StationSchemeID=@StationSchemeId AND OperationPlanID=@generatedPlanId",
                new { context.InstanceId, context.StationSchemeId, generatedPlanId })?.SingleOrDefault();
            targetPlanId = legacy is not null && HasLegacyJobMarker(legacy.Description, jobId, false)
                ? generatedPlanId : SnowflakeIdGenerator.Shared.NextIdString();
        }
        if (string.Equals(targetPlanId, context.SourceOperationPlanId, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("结果计划与源作业计划不能相同。");
        var lockSuffix = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? " FOR UPDATE" : "";
        var targetScope = new { context.InstanceId, context.StationSchemeId, targetPlanId };
        var existingPlan = (db.Query<OperationPlanRow>(@"SELECT * FROM operationplan
            WHERE InstanceID = @InstanceId AND StationSchemeID = @StationSchemeId AND OperationPlanID = @targetPlanId" + lockSuffix,
            targetScope) ?? new()).SingleOrDefault();
        if (existingPlan != null)
        {
            var matches = previousRun?.ResultPlanKey is { } key
                ? existingPlan.SolveResultKey == key
                : (existingPlan.SolveResultKey == null || previousRun == null) &&
                    HasLegacyJobMarker(existingPlan.Description, jobId, targetPlanId != generatedPlanId);
            if (!matches) throw new InvalidOperationException("求解结果计划 ID 已被其他计划占用。");
            if (existingPlan.SolveResultKey == null)
            {
                existingPlan.SolveResultKey = SnowflakeIdGenerator.Shared.NextIdString();
                if (db.ExecuteNonQuery(@"UPDATE operationplan SET SolveResultKey=@SolveResultKey
                    WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID AND OperationPlanID=@OperationPlanID", existingPlan) != 1)
                    throw new InvalidOperationException("保存结果计划标识失败。");
            }
            // Older Service versions committed the plan before saving the job's completion.
            if (previousRun?.Job.ResultOperationPlanId == null && (previousRun?.RunNumber ?? 1) == 1) return existingPlan;
        }

        var source = context.SourceSnapshot ?? ReadSourceSnapshot(db, context);
        var sourcePlan = source.Plan;
        var sourceTrains = source.Trains;
        var sourceMovements = source.Movements;
        try { ValidateResultIdentity(result, source, inputElement); }
        catch (InvalidOperationException exception) { warnings.Add(exception.Message); }

        var trainMap = sourceTrains
            .Where(train => !string.IsNullOrWhiteSpace(train.ID))
            .ToDictionary(train => train.ID!, StringComparer.OrdinalIgnoreCase);
        var movementMap = sourceMovements
            .Where(movement => !string.IsNullOrWhiteSpace(movement.TrainID) && !string.IsNullOrWhiteSpace(movement.MovementID))
            .ToDictionary(
                movement => MovementKey(movement.TrainID!, movement.MovementID!),
                StringComparer.OrdinalIgnoreCase);
        var sourceScope = new ProcessScope
        {
            InstanceID = context.InstanceId, StationSchemeID = context.StationSchemeId,
            OperationPlanID = context.SourceOperationPlanId
        };
        var processSnapshots = source.Processes;
        var solvedSnapshots = PrepareProcessSnapshots(db, sourceScope, result, processSnapshots, warnings);

        var now = DateTime.Now;
        var sourceName = string.IsNullOrWhiteSpace(sourcePlan.Name)
            ? sourcePlan.OperationPlanID ?? "作业计划"
            : sourcePlan.Name;
        var targetPlan = new OperationPlanRow
        {
            InstanceID = context.InstanceId,
            StationSchemeID = context.StationSchemeId,
            OperationPlanID = targetPlanId,
            SolveResultKey = existingPlan?.SolveResultKey ?? SnowflakeIdGenerator.Shared.NextIdString(),
            Name = Trim(string.IsNullOrWhiteSpace(taskName) ? $"{sourceName} - 饱和计划 {now:yyyyMMdd HHmm}" : taskName, 100),
            Description = Trim($"由作业计划“{sourceName}”的求解结果生成；任务 {jobId}。", 500),
            SortOrder = existingPlan == null ? GetNextSortOrder(db, context.InstanceId, context.StationSchemeId) : existingPlan.SortOrder,
            CreatedDate = existingPlan == null ? now : existingPlan.CreatedDate,
            UpdatedDate = now
        };

        if (existingPlan == null)
        {
            InsertOperationPlan(db, targetPlan);
        }
        else
        {
            CapacityDataLifecycle.DeleteSolveResultData(db, context.InstanceId, context.StationSchemeId, targetPlanId);
            if (db.ExecuteNonQuery(@"UPDATE operationplan SET Name=@Name, Description=@Description, UpdatedDate=@UpdatedDate
                WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID AND OperationPlanID=@OperationPlanID", targetPlan) != 1)
                throw new InvalidOperationException("更新结果作业计划失败。");
        }
        var resultTrainIDs = result.Trains.ToDictionary(train => train.Id, _ => SnowflakeIdGenerator.Shared.NextIdString(), StringComparer.OrdinalIgnoreCase);
        var resultMovementIDs = result.Trains.SelectMany(train => train.Movements.Select(movement => MovementKey(train.Id, movement.Id)))
            .ToDictionary(key => key, _ => SnowflakeIdGenerator.Shared.NextIdString(), StringComparer.OrdinalIgnoreCase);
        InsertSolvedPlan(db, context, targetPlanId, result, trainMap, movementMap, resultTrainIDs, resultMovementIDs, warnings);
        foreach (var snapshot in solvedSnapshots)
        {
            var sourceTrainID = snapshot.TrainID;
            snapshot.TrainID = resultTrainIDs[sourceTrainID];
            snapshot.ActivityMovementMap = snapshot.ActivityMovementMap.ToDictionary(pair => pair.Key,
                pair => resultMovementIDs[MovementKey(sourceTrainID, pair.Value)], StringComparer.Ordinal);
            snapshot.OperationPlanID = targetPlanId;
            snapshot.Process.OperationPlanID = targetPlanId;
            TrainProcessSnapshotStore.Insert(db, new ProcessScope
            {
                InstanceID = context.InstanceId, StationSchemeID = context.StationSchemeId,
                OperationPlanID = targetPlanId
            }, snapshot);
        }
        var savedMovements = db.Query<MovementRow>(@"SELECT * FROM movement
            WHERE InstanceID=@InstanceId AND StationSchemeID=@StationSchemeId AND OperationPlanID=@targetPlanId",
            new { context.InstanceId, context.StationSchemeId, targetPlanId }) ?? new();
        MovementCellOccupationStore.Materialize(db, context.InstanceId, context.StationSchemeId, targetPlanId, savedMovements);
        return targetPlan;
    }

    private static bool HasLegacyJobMarker(string? description, string jobId, bool copiedPlan)
    {
        if (description == null) return false;
        if (description.EndsWith($"任务 {jobId}。", StringComparison.Ordinal)) return true;
        // Historical project copies retained the original job ID in the generated description.
        const string marker = "生成；任务 ";
        var markerAt = description.LastIndexOf(marker, StringComparison.Ordinal);
        return copiedPlan && description.StartsWith("由作业计划“", StringComparison.Ordinal) &&
            markerAt >= 0 && description.EndsWith('。') && markerAt + marker.Length < description.Length - 1;
    }

    private static void ValidateOwner(DBConnector db, SaturatedPlanJobContext context)
    {
        var instance = (db.Query<CapacityInstance>(
            "SELECT ID, Name, Owner, CreatedDate, IsActive FROM capacityinstance WHERE ID = @id",
            new { id = context.InstanceId }) ?? new List<CapacityInstance>()).FirstOrDefault()
            ?? throw new InvalidOperationException("能力计算实例不存在。");
        if (!context.RequestedByAdmin &&
            !string.Equals(instance.Owner, context.RequestedBy, StringComparison.Ordinal))
        {
            throw new UnauthorizedAccessException("当前用户无权保存该实例的结果作业计划。");
        }

    }

    private static SolveSourcePlanSnapshot ReadSourceSnapshot(DBConnector db, SaturatedPlanJobContext context)
    {
        var sourcePlan = (db.Query<OperationPlanRow>(
            $@"SELECT InstanceID, StationSchemeID, OperationPlanID, Name, Description, SortOrder, CreatedDate, UpdatedDate
               FROM {Quote("operationplan")}
               WHERE InstanceID = @instanceId
                 AND StationSchemeID = @stationSchemeId
                 AND OperationPlanID = @sourceOperationPlanId
               LIMIT 1",
            new
            {
                instanceId = context.InstanceId,
                stationSchemeId = context.StationSchemeId,
                sourceOperationPlanId = context.SourceOperationPlanId
            }) ?? new List<OperationPlanRow>()).FirstOrDefault()
            ?? throw new InvalidOperationException("源作业计划不存在。");

        var sourceTrains = db.Query<TrainRow>(
            $@"SELECT InstanceID, StationSchemeID, OperationPlanID, {Quote("ID")},
                      TrainNumber, Name, TrainType, CalculationParameterSetID, IsFixedOperation
               FROM {Quote("train")}
               WHERE InstanceID = @instanceId
                 AND StationSchemeID = @stationSchemeId
                 AND OperationPlanID = @sourceOperationPlanId",
            new
            {
                instanceId = context.InstanceId,
                stationSchemeId = context.StationSchemeId,
                sourceOperationPlanId = context.SourceOperationPlanId
            }) ?? new List<TrainRow>();
        var sourceMovements = db.Query<MovementRow>(
            $@"SELECT InstanceID, StationSchemeID, OperationPlanID, TrainID,
                      MovementID, Name, RouteIDList, MinDuration, EarliestStartTime, LatestEndTime, StartNodeID, EndNodeID,
                      {Quote("Route")}, Tag, SortOrder, CellOccupationOverridesJson
               FROM {Quote("movement")}
               WHERE InstanceID = @instanceId
                 AND StationSchemeID = @stationSchemeId
                 AND OperationPlanID = @sourceOperationPlanId",
            new
            {
                instanceId = context.InstanceId,
                stationSchemeId = context.StationSchemeId,
                sourceOperationPlanId = context.SourceOperationPlanId
            }) ?? new List<MovementRow>();

        return new SolveSourcePlanSnapshot
        {
            Plan = sourcePlan, Trains = sourceTrains, Movements = sourceMovements,
            Processes = TrainProcessSnapshotStore.LoadAll(db, new ProcessScope
            {
                InstanceID = context.InstanceId, StationSchemeID = context.StationSchemeId, OperationPlanID = context.SourceOperationPlanId
            })
        };
    }

    private static List<TrainProcessSnapshot> PrepareProcessSnapshots(DBConnector db, ProcessScope scope,
        StationCapacitySolveResult result, IReadOnlyList<TrainProcessSnapshot> snapshots, ICollection<string> warnings)
    {
        if (snapshots.Count == 0) return new();
        var catalog = OperationProcessController.LoadCatalog(db, scope);
        var solvedTrains = result.Trains.ToDictionary(train => train.Id, StringComparer.Ordinal);
        var copies = new List<TrainProcessSnapshot>();
        foreach (var snapshot in snapshots)
        {
            if (!solvedTrains.TryGetValue(snapshot.TrainID, out var solved))
                continue;
            // 先保留实际返回的事件和选路结果，业务校验只产生提示，不阻断计划落库。
            var copy = JsonSerializer.Deserialize<TrainProcessSnapshot>(
                JsonSerializer.Serialize(snapshot, TrainProcessSnapshotStore.JsonOptions), TrainProcessSnapshotStore.JsonOptions)!;
            var movements = solved.Movements.ToDictionary(movement => movement.Id, StringComparer.Ordinal);
            copy.EventTimes = new Dictionary<string, double>(solved.EventTimes ?? new(), StringComparer.Ordinal);
            copy.ActivityMovementMap = snapshot.ActivityMovementMap.Where(pair => movements.ContainsKey(pair.Value))
                .ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.Ordinal);
            copy.SelectedRouteIDs = copy.ActivityMovementMap.ToDictionary(pair => pair.Key,
                pair => movements[pair.Value].RouteId, StringComparer.Ordinal);
            try { ValidateSolvedSnapshot(copy, solved, movements, catalog); }
            catch (Exception exception) when (exception is InvalidOperationException or ArgumentException or KeyNotFoundException)
            {
                warnings.Add($"列车 {snapshot.TrainID}：{exception.Message}");
            }
            copies.Add(copy);
        }
        return copies;
    }

    private static void ValidateSolvedSnapshot(TrainProcessSnapshot snapshot, StationCapacityTrainResult solved,
        IReadOnlyDictionary<string, StationCapacityMovementResult> movements, ProcessCatalog catalog)
    {
        var errors = OperationProcessValidator.Validate(snapshot.Process, catalog);
        if (errors.Count > 0) throw new InvalidOperationException("过程快照或当前站场资源无效：" + string.Join("；", errors));
        if (solved.EventTimes is null || solved.EventTimes.Count != snapshot.Process.Events.Count)
            throw new InvalidOperationException($"求解结果缺少列车 {snapshot.TrainID} 的完整事件时刻。");
        OperationProcessPlanScheduler.ValidateSchedule(snapshot.Process, solved.EventTimes, snapshot.OriginSeconds);
        var resources = OperationProcessPlanScheduler.ResolveResources(snapshot.Process, catalog);
        if (snapshot.ActivityMovementMap.Count != snapshot.Process.Activities.Count ||
            movements.Count != snapshot.Process.Activities.Count ||
            snapshot.ActivityMovementMap.Values.Distinct(StringComparer.Ordinal).Count() != snapshot.Process.Activities.Count)
            throw new InvalidOperationException($"列车 {snapshot.TrainID} 的过程活动映射不完整。");
        var locationsByEvent = OperationProcessResourceLocations.StandaloneEvents(snapshot.Process, catalog);
        var anchorDomains = snapshot.Process.Anchors.ToDictionary(a => a.Id, a => a.RouteIDs.ToHashSet(StringComparer.Ordinal), StringComparer.Ordinal);
        foreach (var activity in snapshot.Process.Activities)
        {
            if (!snapshot.ActivityMovementMap.TryGetValue(activity.Id, out var movementId) ||
                !movements.TryGetValue(movementId, out var movement))
                throw new InvalidOperationException($"求解结果缺少活动 {activity.Id} 对应的移动。");
            if (!double.IsFinite(movement.StartSeconds) || !double.IsFinite(movement.EndSeconds) ||
                Math.Abs(movement.StartSeconds - solved.EventTimes[activity.StartEvent]) > 0.0000001 ||
                Math.Abs(movement.EndSeconds - solved.EventTimes[activity.EndEvent]) > 0.0000001)
                throw new InvalidOperationException($"求解结果的活动 {activity.Id} 端点时刻与事件图不一致。");
            if (!resources[activity.Id].RouteIDs.Contains(movement.RouteId, StringComparer.Ordinal))
                throw new InvalidOperationException($"求解结果的活动 {activity.Id} 进路不符合原约束。");
            var resourceId = movement.RouteId;
            foreach (var anchor in snapshot.Process.Anchors.Where(a => a.DwellingActivityID == activity.Id))
                anchorDomains[anchor.Id].IntersectWith([resourceId]);
            Intersect(activity.StartEvent, OperationProcessResourceLocations.Get(snapshot.Process, catalog, activity, resourceId, true));
            Intersect(activity.EndEvent, OperationProcessResourceLocations.Get(snapshot.Process, catalog, activity, resourceId, false));
        }
        if (!OperationProcessResourceLocations.Compatible(locationsByEvent, anchorDomains))
            throw new InvalidOperationException($"求解结果中同一锚没有一致的地点（停留进路）。");

        void Intersect(string eventId, List<string> locations)
        {
            if (snapshot.Process.Activities.Sum(a => (a.StartEvent == eventId ? 1 : 0) + (a.EndEvent == eventId ? 1 : 0)) > 1)
                locations = locations.Where(OperationProcessResourceLocations.HasNode).ToList();
            if (locationsByEvent.TryGetValue(eventId, out var known)) known.IntersectWith(locations);
            else locationsByEvent[eventId] = known = locations.ToHashSet(StringComparer.Ordinal);
            if (known.Count == 0) throw new InvalidOperationException($"求解结果在共享事件 {eventId} 处没有一致的地点或锚。");
        }
    }

    private static void InsertSolvedPlan(
        DBConnector db,
        SaturatedPlanJobContext context,
        string targetPlanId,
        StationCapacitySolveResult result,
        IReadOnlyDictionary<string, TrainRow> trainMap,
        IReadOnlyDictionary<string, MovementRow> movementMap,
        IReadOnlyDictionary<string, string> resultTrainIDs,
        IReadOnlyDictionary<string, string> resultMovementIDs,
        ICollection<string> warnings)
    {
        var occupations = new MovementCellOccupationStore(db, context.InstanceId, context.StationSchemeId, context.SourceOperationPlanId);
        foreach (var solvedTrain in result.Trains)
        {
            if (!trainMap.TryGetValue(solvedTrain.Id, out var sourceTrain))
            {
                throw new InvalidOperationException($"求解结果中的列车 {solvedTrain.Id} 无法在源作业计划中找到。");
            }

            var insertedTrain = db.ExecuteNonQuery(
                $@"INSERT INTO {Quote("train")} (
                       InstanceID, StationSchemeID, OperationPlanID, {Quote("ID")},
                       TrainNumber, Name, TrainType, CalculationParameterSetID, IsFixedOperation)
                   VALUES (
                       @InstanceID, @StationSchemeID, @OperationPlanID, @ID,
                       @TrainNumber, @Name, @TrainType, @CalculationParameterSetID, @IsFixedOperation)",
                new TrainRow
                {
                    InstanceID = context.InstanceId,
                    StationSchemeID = context.StationSchemeId,
                    OperationPlanID = targetPlanId,
                    ID = resultTrainIDs[solvedTrain.Id],
                    TrainNumber = sourceTrain.TrainNumber,
                    Name = sourceTrain.Name,
                    TrainType = sourceTrain.TrainType,
                    CalculationParameterSetID = sourceTrain.CalculationParameterSetID,
                    IsFixedOperation = sourceTrain.IsFixedOperation
                });
            if (insertedTrain != 1) throw new InvalidOperationException("保存结果计划列车失败。");

            for (var index = 0; index < solvedTrain.Movements.Count; index++)
            {
                var solvedMovement = solvedTrain.Movements[index];
                if (!movementMap.TryGetValue(MovementKey(solvedTrain.Id, solvedMovement.Id), out var sourceMovement))
                {
                    throw new InvalidOperationException(
                        $"求解结果中的列车作业 {solvedTrain.Id}/{solvedMovement.Id} 无法在源作业计划中找到。");
                }

                var movement = new MovementRow
                    {
                        InstanceID = context.InstanceId,
                        StationSchemeID = context.StationSchemeId,
                        OperationPlanID = targetPlanId,
                        TrainID = sourceMovement.TrainID,
                        MovementID = sourceMovement.MovementID,
                        Name = sourceMovement.Name,
                        RouteIDList = sourceMovement.RouteIDList,
                        MinDuration = sourceMovement.MinDuration,
                        EarliestStartTime = FormatTime(solvedMovement.StartSeconds, solvedMovement.StartTime, warnings),
                        LatestEndTime = FormatTime(solvedMovement.EndSeconds, solvedMovement.EndTime, warnings),
                        StartNodeID = sourceMovement.StartNodeID,
                        EndNodeID = sourceMovement.EndNodeID,
                        Route = solvedMovement.RouteId,
                        CellOccupationOverridesJson = sourceMovement.CellOccupationOverridesJson,
                        Tag = sourceMovement.Tag,
                        SortOrder = sourceMovement.SortOrder ?? index
                    };
                var cells = occupations.Generate(movement, useLegacyAbsoluteTimes: false);
                var solvedCells = MovementCellOccupations.Normalize(solvedMovement.CellOccupations.Select(cell => new MovementCellOccupation {
                    CellID = cell.CellId, RouteID = cells.FirstOrDefault(row => row.CellID == cell.CellId)?.RouteID ?? solvedMovement.RouteId,
                    StartSeconds = cell.StartSeconds, EndSeconds = cell.EndSeconds
                }).ToList())!;
                foreach (var cell in solvedCells) {
                    var indexOfCell = cells.FindIndex(row => row.CellID == cell.CellID);
                    if (indexOfCell < 0) cells.Add(cell);
                    else { cell.IsInterruptCell = cells[indexOfCell].IsInterruptCell; cells[indexOfCell] = cell; }
                }
                movement.CellOccupationsJson = MovementCellOccupations.Write(cells);
                movement.TrainID = resultTrainIDs[solvedTrain.Id];
                movement.MovementID = resultMovementIDs[MovementKey(solvedTrain.Id, solvedMovement.Id)];
                var insertedMovement = db.ExecuteNonQuery(
                    $@"INSERT INTO {Quote("movement")} (
                           InstanceID, StationSchemeID, OperationPlanID, TrainID,
                           MovementID, Name, RouteIDList, MinDuration, EarliestStartTime, LatestEndTime, StartNodeID, EndNodeID,
                           {Quote("Route")}, Tag, SortOrder, CellOccupationOverridesJson, CellOccupationsJson)
                       VALUES (
                           @InstanceID, @StationSchemeID, @OperationPlanID, @TrainID,
                           @MovementID, @Name, @RouteIDList, @MinDuration, @EarliestStartTime, @LatestEndTime, @StartNodeID, @EndNodeID,
                           @Route, @Tag, @SortOrder, @CellOccupationOverridesJson, @CellOccupationsJson)",
                    movement);
                if (insertedMovement != 1) throw new InvalidOperationException("保存结果计划移动失败。");
            }
        }
    }

    private static void InsertOperationPlan(DBConnector db, OperationPlanRow plan)
    {
        var inserted = db.ExecuteNonQuery(
            $@"INSERT INTO {Quote("operationplan")} (
                   InstanceID, StationSchemeID, OperationPlanID, SolveResultKey, Name, Description, SortOrder, CreatedDate, UpdatedDate)
               VALUES (
                   @InstanceID, @StationSchemeID, @OperationPlanID, @SolveResultKey, @Name, @Description, @SortOrder, @CreatedDate, @UpdatedDate)",
            plan);
        if (inserted != 1) throw new InvalidOperationException("保存结果作业计划失败。");
    }

    private static int GetNextSortOrder(DBConnector db, string instanceId, string stationSchemeId)
    {
        var values = db.Query<SortOrderRow>(
            $@"SELECT MAX(SortOrder) AS MaxSortOrder
               FROM {Quote("operationplan")}
               WHERE InstanceID = @instanceId AND StationSchemeID = @stationSchemeId",
            new { instanceId, stationSchemeId }) ?? new List<SortOrderRow>();
        return (values.FirstOrDefault()?.MaxSortOrder ?? -1) + 1;
    }

    private static string MovementKey(string trainId, string movementId) => $"{trainId}\u001f{movementId}";

    private static string FormatTime(double seconds, string? formatted, ICollection<string> warnings)
    {
        if (!double.IsFinite(seconds))
        {
            warnings.Add("求解结果的移动时刻无效，已保留代理返回的显示时间。");
            return formatted ?? string.Empty;
        }
        if (seconds < 0 || seconds > OperationProcessPlanScheduler.MaximumHorizonSeconds)
            warnings.Add("求解结果的移动时刻超出零至七天范围，已按返回值保存。");
        // 使用带符号的日期前缀保留负时刻和超出七天的结果，不裁剪代理返回的数据。
        var rounded = Math.Round(seconds, 7);
        var day = Math.Floor(rounded / 86_400);
        var clock = OperationProcessPlanScheduler.FormatTime(rounded - day * 86_400);
        return day == 0 ? clock : $"D{day:+0;-0} {clock}";
    }

    private static string Trim(string value, int maxLength)
    {
        var normalized = value.Trim();
        return normalized.Length <= maxLength ? normalized : normalized[..maxLength];
    }

    private static string Quote(string identifier) =>
        DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName)
            ? $"`{identifier.Replace("`", "``", StringComparison.Ordinal)}`"
            : $"\"{identifier.Replace("\"", "\"\"", StringComparison.Ordinal)}\"";

    private sealed class SortOrderRow
    {
        public int? MaxSortOrder { get; set; }
    }
}
