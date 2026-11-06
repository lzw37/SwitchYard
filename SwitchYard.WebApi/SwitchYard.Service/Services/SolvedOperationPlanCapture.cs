using System.Text.Json;
using SwitchYard.Capacity;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

public sealed partial class SaturatedOperationPlanService
{
    public SaturatedPlanJobContext Capture(SaturatedPlanJobContext context, JsonElement inputElement)
    {
        var input = inputElement.Deserialize<StationCapacitySolveInput>(JsonOptions)
            ?? throw new InvalidOperationException("求解输入为空。");
        if (input.InstanceId != context.InstanceId || input.StationSchemeId != context.StationSchemeId || input.OperationPlanId != context.SourceOperationPlanId)
            throw new InvalidOperationException("求解输入与源作业计划范围不一致。");
        var db = DBConnector.GetDBConnector(DBConnector.CapacityDatabaseSectionName);
        ValidateOwner(db, context);
        var source = ReadSourceSnapshot(db, context);
        var trainMap = source.Trains.ToDictionary(train => train.ID!, StringComparer.OrdinalIgnoreCase);
        var movementMap = source.Movements.ToDictionary(movement => MovementKey(movement.TrainID!, movement.MovementID!), StringComparer.OrdinalIgnoreCase);
        var trains = new List<TrainRow>();
        var movements = new List<MovementRow>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var train in input.Trains)
        {
            if (string.IsNullOrWhiteSpace(train.Id) || !seen.Add(train.Id) || !trainMap.TryGetValue(train.Id, out var row))
                throw new InvalidOperationException($"输入列车 {train.Id} 在源计划中不存在或标识重复。");
            // The input carries the display number as well as the stable ID, so
            // editing the source plan after input generation cannot relabel it.
            row.TrainNumber = train.TrainNumber ?? row.TrainNumber;
            trains.Add(row);
            var movementIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var movement in train.Movements)
            {
                if (string.IsNullOrWhiteSpace(movement.Id) || !movementIds.Add(movement.Id) ||
                    !movementMap.TryGetValue(MovementKey(train.Id, movement.Id), out var sourceMovement))
                    throw new InvalidOperationException($"输入作业 {train.Id}/{movement.Id} 在源计划中不存在或标识重复。");
                movements.Add(sourceMovement);
            }
        }
        source.Trains = trains; source.Movements = movements;
        source.Processes = source.Processes.Where(snapshot => seen.Contains(snapshot.TrainID)).ToList();
        foreach (var snapshot in source.Processes)
        {
            var train = input.Trains.Single(train => string.Equals(train.Id, snapshot.TrainID, StringComparison.OrdinalIgnoreCase));
            if (string.IsNullOrWhiteSpace(train.OperationProcessId))
            {
                if (train.ProcessConstraints is null) throw new InvalidOperationException($"列车 {train.Id} 的输入缺少源计划作业过程。");
                continue;
            }
            var definition = input.OperationProcesses.SingleOrDefault(process => process.Id == train.OperationProcessId)
                ?? throw new InvalidOperationException($"输入缺少作业过程 {train.OperationProcessId} 的定义。");
            var savedProcess = SwitchYard.Service.Controllers.OperationProcessController.FindTemplate(db,
                new ProcessScope { InstanceID = context.InstanceId, StationSchemeID = context.StationSchemeId }, snapshot.SourceTemplateID)
                ?? throw new InvalidOperationException($"列车 {train.Id} 的已保存作业过程不存在。");
            if (definition.Id != savedProcess.Id ||
                !SameIDs(definition.Activities.Select(item => item.Id), savedProcess.Activities.Select(item => item.Id)) ||
                !SameIDs(definition.Events.Select(item => item.Id), savedProcess.Events.Select(item => item.Id)) ||
                !SameIDs(definition.Anchors.Select(item => item.Id), savedProcess.Anchors.Select(item => item.Id)) ||
                !SameIDs(definition.Precedences.Select(item => item.Id), savedProcess.Precedences.Select(item => item.Id)))
                throw new InvalidOperationException($"列车 {train.Id} 的作业过程 ID 必须与已保存模板一致；请刷新求解输入。");
            snapshot.Process = JsonSerializer.Deserialize<OperationProcessTemplate>(JsonSerializer.Serialize(definition, JsonOptions), JsonOptions)!;
            snapshot.Process.InstanceID = context.InstanceId; snapshot.Process.StationSchemeID = context.StationSchemeId;
            snapshot.Process.OperationPlanID = context.SourceOperationPlanId;
            snapshot.SourceTemplateID = definition.Id; snapshot.SourceRevision = definition.Revision; snapshot.SourceName = definition.Name;
            snapshot.OriginSeconds = train.ProcessOriginSeconds ?? snapshot.OriginSeconds;
            snapshot.ActivityMovementMap = train.Movements.Where(movement => !string.IsNullOrWhiteSpace(movement.ActivityId))
                .ToDictionary(movement => movement.ActivityId!, movement => movement.Id, StringComparer.Ordinal);
            snapshot.Precedences = null;
            TrainProcessSnapshotStore.EnsurePrecedences(snapshot);
        }
        return new SaturatedPlanJobContext
        {
            InstanceId = context.InstanceId, StationSchemeId = context.StationSchemeId, SourceOperationPlanId = context.SourceOperationPlanId,
            RequestedBy = context.RequestedBy, RequestedByAdmin = context.RequestedByAdmin,
            PresetId = context.PresetId, PresetName = context.PresetName, SourceSnapshot = source
        };
    }

    private static bool SameIDs(IEnumerable<string> requested, IEnumerable<string> stored) =>
        requested.OrderBy(id => id, StringComparer.Ordinal).SequenceEqual(stored.OrderBy(id => id, StringComparer.Ordinal), StringComparer.Ordinal);

    private static void ValidateResultIdentity(StationCapacitySolveResult result, SolveSourcePlanSnapshot source, JsonElement? inputElement)
    {
        var expectedTrains = source.Trains.ToDictionary(train => train.ID!, StringComparer.OrdinalIgnoreCase);
        if (result.Trains.Count != expectedTrains.Count || result.Trains.Any(train => string.IsNullOrWhiteSpace(train.Id)) ||
            result.Trains.Select(train => train.Id).Distinct(StringComparer.OrdinalIgnoreCase).Count() != expectedTrains.Count ||
            result.Trains.Any(train => !expectedTrains.ContainsKey(train.Id)))
            throw new InvalidOperationException("求解结果中的列车必须与输入计划逐一对应，不能缺失、新增或重复。");
        var input = inputElement?.Deserialize<StationCapacitySolveInput>(JsonOptions);
        var inputs = input?.Trains.ToDictionary(train => train.Id, StringComparer.OrdinalIgnoreCase);
        foreach (var train in result.Trains)
        {
            var expected = source.Movements.Where(movement => string.Equals(movement.TrainID, train.Id, StringComparison.OrdinalIgnoreCase))
                .Select(movement => movement.MovementID!).ToHashSet(StringComparer.OrdinalIgnoreCase);
            if (train.Movements.Count != expected.Count || train.Movements.Any(movement => !expected.Contains(movement.Id)) ||
                train.Movements.Select(movement => movement.Id).Distinct(StringComparer.OrdinalIgnoreCase).Count() != expected.Count)
                throw new InvalidOperationException($"求解结果中列车 {train.Id} 的作业与输入计划不对应。");
            foreach (var movement in train.Movements)
            {
                if (!double.IsFinite(movement.StartSeconds) || !double.IsFinite(movement.EndSeconds) || movement.StartSeconds < 0 || movement.EndSeconds < movement.StartSeconds)
                    throw new InvalidOperationException($"求解结果中作业 {train.Id}/{movement.Id} 的时刻无效。");
                var original = inputs?.GetValueOrDefault(train.Id)?.Movements.FirstOrDefault(item => string.Equals(item.Id, movement.Id, StringComparison.OrdinalIgnoreCase));
                if (original != null && !original.CandidateRouteIds.Contains(movement.RouteId, StringComparer.OrdinalIgnoreCase))
                    throw new InvalidOperationException($"求解结果中作业 {train.Id}/{movement.Id} 的进路不在输入候选中。");
            }
        }
    }
}
