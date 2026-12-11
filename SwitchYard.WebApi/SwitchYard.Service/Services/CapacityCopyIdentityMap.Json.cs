using System.Text.Json;
using System.Text.Json.Nodes;
using SwitchYard.Capacity;

namespace SwitchYard.Service.Services;

internal sealed partial class CapacityCopyIdentityMap
{
    private JsonNode? RewriteJson(JsonNode? node, Scope scope, string entity = "", string? scalarKind = null)
    {
        if (node is null) return null;
        if (node is JsonValue)
            return scalarKind is null ? node.DeepClone() : JsonValue.Create(Map(scalarKind, scope, Scalar(node)));
        if (node is JsonArray array)
            return new JsonArray(array.Select(item => RewriteJson(item, scope, entity, scalarKind)).ToArray());
        var obj = node.AsObject();
        var scheme = JString(obj, "stationSchemeId");
        var plan = JString(obj, "operationPlanId");
        if (scheme.Length > 0) scope = scope with { Scheme = scheme };
        if (plan.Length > 0) scope = scope with { Plan = plan };
        if (JString(obj, "trainId") is { Length: > 0 } trainID)
            scope = scope with { Train = trainID, Template = trainProcesses.GetValueOrDefault((scope.Scheme, scope.Plan, trainID), scope.Template) };
        if (entity == "process") scope = scope with { Template = JString(obj, "id") };
        if (entity == "snapshot") scope = scope with { Template = JString(obj, "sourceTemplateId"), Train = JString(obj, "trainId") };
        if (entity == "train")
        {
            var train = JString(obj, "id");
            if (train.Length == 0) train = JString(obj, "trainId");
            var process = JString(obj, "operationProcessId");
            if (process.Length == 0) process = trainProcesses.GetValueOrDefault((scope.Scheme, scope.Plan, train), scope.Template);
            scope = scope with { Train = train, Template = process };
        }
        var result = new JsonObject();
        foreach (var (name, value) in obj)
        {
            var key = name.ToLowerInvariant();
            if (value is null) { result[name] = null; continue; }
            if (key.EndsWith("json") && value is JsonValue encoded && encoded.TryGetValue<string>(out var json))
            {
                if (string.IsNullOrWhiteSpace(json) || json.Trim() == "null") result[name] = value.DeepClone();
                else result[name] = key == "celloccupationoverridesjson" ? RewriteDictionary(Parse(json), scope, "cell", null).ToJsonString()
                    : RewriteJson(Parse(json), scope)!.ToJsonString();
                continue;
            }
            if (key == "activitymovementmap") { result[name] = RewriteDictionary(value, scope, "activity", "movement"); continue; }
            if (key == "eventtimes") { result[name] = RewriteDictionary(value, scope, "event", null); continue; }
            if (key == "selectedrouteids") { result[name] = RewriteDictionary(value, scope, "activity", "route"); continue; }
            if (key == "routeoccupations" && value is JsonObject) { result[name] = RewriteDictionary(value, scope, "parameterset", null); continue; }
            if (key is "startlocationsbyroute" or "endlocationsbyroute" or "startlocationidsbyroute" or "endlocationidsbyroute")
            {
                var locations = new JsonObject();
                foreach (var (route, list) in value.AsObject())
                    locations[Map("route", scope, route)] = list is JsonArray items
                        ? new JsonArray(items.Select(item => RewriteLocation(item, scope)).ToArray()) : RewriteJson(list, scope);
                result[name] = locations; continue;
            }
            if (key == "anchorchoicesbylocation")
            {
                var choices = new JsonObject();
                foreach (var (location, choice) in value.AsObject())
                    choices[Scalar(RewriteLocation(JsonValue.Create(location), scope))] = RewriteJson(choice, scope);
                result[name] = choices; continue;
            }
            if (key == "locationids" && value is JsonArray tokens)
            {
                result[name] = new JsonArray(tokens.Select(item => RewriteLocation(item, scope)).ToArray()); continue;
            }
            var field = key == "id" && entity.Length > 0 ? entity : key == "chartid" ? entity : FieldKind(key);
            if (entity is "job" or "saturated" && key == "presetid") field = null; // Account-level solver preset, not project train preset.
            if (field is not null && value is JsonValue or JsonArray)
            {
                result[name] = value is JsonValue scalar && scalar.TryGetValue<string>(out var list) && (key.EndsWith("list") || key.EndsWith("ids"))
                    ? JsonValue.Create(RewriteListOrID(list, field, scope)) : RewriteJson(value, scope, "", field);
                continue;
            }
            var childEntity = key switch
            {
                "nodes" => "node", "tracks" or "links" => "link", "routes" => "route", "cells" => "cell",
                "signals" => "signal", "switches" => "switch", "curves" => "curve", "insulationjoints" => "insulationjoint",
                "platforms" => "platform", "bufferstops" => "bufferstop", "annotations" => "annotation",
                "trains" => "train", "movements" => "movement", "process" or "operationprocesses" => "process",
                "activities" => "activity", "events" => "event", "anchors" => "anchor", "precedences" => "precedence",
                "parametersets" or "sets" or "calculationparametersets" => "parameterset", "job" => "job", "saturatedplancontext" => "saturated",
                "processes" => "snapshot", _ => ""
            };
            result[name] = RewriteJson(value, scope, childEntity);
        }
        return result;
    }

    private JsonObject RewriteDictionary(JsonNode value, Scope scope, string keyKind, string? valueKind)
    {
        var result = new JsonObject();
        foreach (var (key, item) in value.AsObject()) result[Map(keyKind, scope, key)] = RewriteJson(item, scope, "", valueKind);
        return result;
    }

    private JsonNode? RewriteLocation(JsonNode? node, Scope scope)
    {
        if (node is not JsonValue) return RewriteJson(node, scope);
        var text = Scalar(node);
        if (!text.TrimStart().StartsWith('[')) return JsonValue.Create(Map("node", scope, text));
        var items = Parse(text).AsArray();
        if (items.Count != 3) throw new InvalidDataException("Invalid legacy event location.");
        var kinds = new[] { "node", "anchor", "route" };
        return JsonValue.Create(new JsonArray(items.Select((item, i) => RewriteJson(item, scope, "", kinds[i])).ToArray()).ToJsonString());
    }

    public StoredCapacitySolveJob CopyJob(StoredCapacitySolveJob original, string owner)
    {
        var input = original.Request.Input.ValueKind == JsonValueKind.Object ? JsonNode.Parse(original.Request.Input.GetRawText()) : null;
        var scheme = new[] { original.Job.StationSchemeId, original.SaturatedPlanContext?.StationSchemeId, JString(input, "stationSchemeId") }.FirstOrDefault(id => !string.IsNullOrWhiteSpace(id)) ?? "";
        var plan = new[] { original.Job.SourceOperationPlanId, original.SaturatedPlanContext?.SourceOperationPlanId, JString(input, "operationPlanId") }.FirstOrDefault(id => !string.IsNullOrWhiteSpace(id)) ?? "";
        var scope = new Scope(scheme, plan);
        // Model property lookup is case-insensitive, but dictionary keys are scoped IDs and may differ only by case.
        var document = JsonNode.Parse(JsonSerializer.Serialize(original, TrainProcessSnapshotStore.JsonOptions))!;
        var rewritten = RewriteJson(document, scope)!;
        if (Get(rewritten, "saturatedPlanContext") is JsonObject context)
        {
            Set(context, "instanceId", targetID);
            Set(context, "requestedBy", owner);
            context[context.Select(p => p.Key).FirstOrDefault(k => k.Equals("requestedByAdmin", StringComparison.OrdinalIgnoreCase)) ?? "requestedByAdmin"] = false;
        }
        var mapped = rewritten.Deserialize<StoredCapacitySolveJob>(TrainProcessSnapshotStore.JsonOptions)!;
        mapped.Job.InstanceId = targetID;
        mapped.Request.InstanceId = targetID;
        mapped.Job.RequestedBy = owner;
        mapped.RunRequestedBy = null;
        // Copy the data snapshot, never the ownership of an active Agent execution.
        if (CapacitySolveJobService.IsActive(mapped.Job.Status))
        {
            mapped.Job.Status = "draft";
            mapped.Job.Progress = 0;
            mapped.Job.ProgressMessage = "从项目复制保存的求解草稿，尚未开始求解";
            mapped.Job.StartedAt = null;
            mapped.Job.CompletedAt = null;
        }
        mapped.Job.RequiresAcknowledgement = false;
        mapped.Job.AcceptedAt = null;
        mapped.Job.AgentConnected = null;
        mapped.Job.AgentLastSeenAt = null;
        return mapped;
    }
}
