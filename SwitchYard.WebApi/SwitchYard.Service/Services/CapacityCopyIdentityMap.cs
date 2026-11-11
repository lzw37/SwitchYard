using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using SwitchYard.Capacity;

namespace SwitchYard.Service.Services;

/// <summary>Typed, scoped ID mapping: a node named "1" is never confused with route/train "1".</summary>
internal sealed partial class CapacityCopyIdentityMap(string sourceID, string targetID, Func<string> nextID)
{
    private readonly Dictionary<(string Kind, string Scope, string ID), string> mappings = new();
    private readonly HashSet<string> used = new(StringComparer.OrdinalIgnoreCase) { sourceID, targetID };
    private readonly HashSet<string> projectPresets = new(StringComparer.Ordinal);
    private readonly Dictionary<(string Scheme, string Plan, string Train), string> trainProcesses = new();
    private sealed record Scope(string Scheme = "", string Plan = "", string Train = "", string Template = "", string Set = "", string Case = "");

    public void Reserve(IEnumerable<string> ids) { foreach (var id in ids) used.Add(id); }

    public void MapScheme(string sourceSchemeID, string targetSchemeID)
    {
        mappings[("scheme", "", sourceSchemeID)] = targetSchemeID;
        used.Add(targetSchemeID);
    }

    public void PreserveProjectPreset(string id)
    {
        if (string.IsNullOrEmpty(id)) return;
        projectPresets.Add(id);
        mappings[("projectpreset", "", id)] = id;
        used.Add(id);
    }

    public void Register(string table, Dictionary<string, object?> row)
    {
        var scope = RowScope(table, row);
        if (table == "tractionprojecttrainpreset") projectPresets.Add(Text(row, "PresetID"));
        if (table == "trainprocesssnapshot")
        {
            var document = Parse(Text(row, "Document"));
            trainProcesses[(scope.Scheme, scope.Plan, scope.Train)] = JString(document, "sourceTemplateID");
        }
    }

    private static Scope RowScope(string table, Dictionary<string, object?> row) => new(
        table == "stationscheme" ? Text(row, "ID") : Text(row, "StationSchemeID"), Text(row, "OperationPlanID"),
        table == "train" ? Text(row, "ID") : Text(row, "TrainID"), Text(row, "TemplateID"),
        Text(row, "CalculationSetID"), Text(row, "RouteCaseID"));

    public Dictionary<string, object?> CopyRow(string table, Dictionary<string, object?> row)
    {
        var scope = RowScope(table, row);
        if (trainProcesses.TryGetValue((scope.Scheme, scope.Plan, scope.Train), out var template)) scope = scope with { Template = template };
        var result = new Dictionary<string, object?>(row, StringComparer.OrdinalIgnoreCase);
        foreach (var (column, value) in row)
        {
            if (value is not string text || text.Length == 0) continue;
            var key = column.ToLowerInvariant();
            if (key == "instanceid") { result[column] = targetID; continue; }
            if (key == "document" && table is "operationprocesstemplate" or "trainprocesssnapshot")
            {
                var document = Parse(text);
                // SQL ownership is authoritative for old scheme/plan copies with stale JSON scopes.
                Set(document, "instanceID", sourceID); Set(document, "stationSchemeID", scope.Scheme); Set(document, "operationPlanID", scope.Plan);
                if (table == "operationprocesstemplate") Set(document, "id", Text(row, "TemplateID"));
                else
                {
                    Set(document, "trainID", scope.Train);
                    if (Get(document, "process") is JsonObject process)
                    {
                        Set(process, "instanceID", sourceID); Set(process, "stationSchemeID", scope.Scheme); Set(process, "operationPlanID", scope.Plan);
                        if (scope.Template.Length > 0) Set(process, "id", scope.Template);
                    }
                }
                result[column] = RewriteJson(document, scope, table == "operationprocesstemplate" ? "process" : "snapshot")!.ToJsonString();
                continue;
            }
            if (table.StartsWith("traction", StringComparison.Ordinal) && key == "id")
            {
                var kind = table.EndsWith("device") ? Text(row, "Type").ToLowerInvariant()
                    : table.EndsWith("joint") || table.EndsWith("jointtime") ? "insulationjoint" : "cell";
                result[column] = Occurrence(kind, scope, text);
                continue;
            }
            if (key == "segmentid" && table.StartsWith("traction", StringComparison.Ordinal))
            {
                var segment = Regex.Match(text, @"^(\d+:)(.*)$");
                result[column] = segment.Success ? segment.Groups[1].Value + Map("link", scope, segment.Groups[2].Value) : Occurrence("link", scope, text);
                continue;
            }
            if (key == "rowkey") { result[column] = RowKey(scope, text); continue; }
            if (key == "groupkey") { result[column] = Map("category", scope, text); continue; }
            if (key.EndsWith("json") || key is "extraproperties" or "layoutmetadata" or "layoutextensions" or "displaystyles" or "gridsettings")
            {
                if (text.Trim() == "null") continue;
                if (key == "celloccupationoverridesjson")
                {
                    result[column] = RewriteDictionary(Parse(text), scope, "cell", null).ToJsonString(); continue;
                }
                var kind = key == "chartsjson" ? "chart:" + table : "";
                var listKind = FieldKind(key.Replace("json", ""));
                result[column] = RewriteJson(Parse(text), scope, kind, listKind)!.ToJsonString();
                continue;
            }
            var fieldKind = key == "id" ? EntityKind(table) : FieldKind(key);
            if (fieldKind is not null) result[column] = key.EndsWith("list") || key.EndsWith("ids")
                ? RewriteListOrID(text, fieldKind, scope) : Map(fieldKind, scope, text);
        }
        return result;
    }

    private string Map(string kind, Scope scope, string id)
    {
        if (string.IsNullOrEmpty(id)) return id;
        if (kind == "instance") return id == sourceID ? targetID : id;
        var group = kind switch
        {
            "scheme" or "job" or "projectpreset" => "",
            "plan" or "node" or "link" or "signal" or "switch" or "curve" or "insulationjoint" or "bufferstop" or "platform" or "annotation" or "cell" or "route" or "routeend" or "parameterset" or "process" or "calculationset" => scope.Scheme,
            "train" or "category" or "subtable" or "row" => Join(scope.Scheme, scope.Plan),
            "movement" => Join(scope.Scheme, scope.Plan, scope.Train),
            "activity" or "event" or "anchor" or "precedence" => Join(scope.Scheme, scope.Template),
            "routecase" => Join(scope.Scheme, scope.Set),
            "preset" => Join(scope.Scheme, scope.Set, scope.Case),
            _ => Join(scope.Scheme, scope.Plan)
        };
        if (kind == "preset" && projectPresets.Contains(id)) return Map("projectpreset", scope, id);
        var key = (kind, group, id);
        if (mappings.TryGetValue(key, out var mapped)) return mapped;
        if (planOnly && kind is not ("train" or "movement" or "category" or "subtable" or "row") && !kind.StartsWith("chart:", StringComparison.Ordinal)) return id;
        for (var attempt = 0; attempt < 100; attempt++)
        {
            var value = nextID();
            if (string.IsNullOrWhiteSpace(value) || !used.Add(value)) continue;
            mappings[key] = value;
            return value;
        }
        throw new InvalidOperationException("Cannot allocate unique IDs for project copy.");
    }

    private string RewriteListOrID(string value, string kind, Scope scope)
    {
        if (value.TrimStart().StartsWith('[')) return RewriteJson(Parse(value), scope, "", kind)!.ToJsonString();
        // Preserve legacy delimiters, including numeric identifiers with leading zeroes.
        return Regex.Replace(value, @"[^,;，；\s]+", match => Map(kind, scope, match.Value));
    }
    private string Occurrence(string kind, Scope scope, string id)
    {
        if (id == "__first-departure__") return id; // Calculation-local synthetic circuit, not a station identity.
        var match = Regex.Match(id, @"^(.*)(@\d+)$");
        return match.Success ? Map(kind, scope, match.Groups[1].Value) + match.Groups[2].Value : Map(kind, scope, id);
    }
    private string RowKey(Scope scope, string value)
    {
        if (value is "fixed-total" or "total" or "utilization") return value;
        var split = value.IndexOf(':');
        return split < 0 ? Map("row", scope, value) : value[..(split + 1)] + Map("route", scope, value[(split + 1)..]);
    }

    private static string EntityKind(string table) => table switch
    {
        "stationscheme" => "scheme", "operationplan" => "plan", "stationroute" => "route", "stationrouteend" => "routeend",
        "calculationparameterset" => "parameterset", "operationprocesstemplate" => "process",
        "tractionprojecttrainpreset" => "projectpreset", _ => table
    };
    private static string? FieldKind(string key) => key.ToLowerInvariant() switch
    {
        "instanceid" or "scopeid" => "instance",
        "stationschemeid" or "schemeid" => "scheme",
        "operationplanid" or "sourceoperationplanid" or "resultoperationplanid" => "plan",
        "trainid" or "trainids" or "generatedtrainids" => "train",
        "movementid" or "movementids" or "movementorder" => "movement",
        "templateid" or "sourcetemplateid" or "processtemplateid" or "operationprocessid" => "process",
        "activityid" or "dwellingactivityid" => "activity",
        "eventid" or "startevent" or "endevent" or "starteventid" or "endeventid" or "leadingevent" or "followingevent" or "leadingeventid" or "followingeventid" => "event",
        "anchorid" or "anchorids" or "anchorlist" or "selectedanchor" or "automaticanchorids" or "startanchor" or "endanchor" => "anchor",
        "nodeid" or "nodeids" or "nodelist" or "startnodeid" or "endnodeid" or "fromnodeid" or "tonodeid" or "bindingnodeid" or "vertexnodeid" or "routestartnodeid" or "routeendnodeid" or "endpointnodeids" => "node",
        "linkid" or "linkids" or "linklist" or "linkidlist" or "lineid" or "bindinglinkid" or "bindinglink1id" or "bindinglink2id" or "linkid1" or "linkid2" or "tangentlinkid1" or "tangentlinkid2" or "adjacentlineidlist" => "link",
        "cellid" or "cellids" or "cellidlist" or "celllist" or "interruptcelllist" or "interruptcellids" or "bottleneckcellid" or "stationplancellid" => "cell",
        "routeid" or "routeids" or "routelist" or "routeidlist" or "route" or "selectedroute" or "selectedrouteid" or "originalrouteid" or "continuationid" or "dwellingrouteid" or "candidaterouteids" => "route",
        "switchid" or "switchids" or "switchlist" => "switch",
        "signalid" or "signalids" or "signallist" => "signal",
        "calculationparametersetid" => "parameterset",
        "calculationsetid" or "selectedcalculationsetid" => "calculationset",
        "routecaseid" => "routecase",
        "presetid" or "selectedpresetid" => "preset",
        "categoryid" => "category", "subtableid" => "subtable",
        "jobid" or "retryofjobid" => "job",
        _ => null
    };
    private static string Text(Dictionary<string, object?> row, string key) => Convert.ToString(row.GetValueOrDefault(key), CultureInfo.InvariantCulture) ?? "";
    private static string Join(params string[] parts) => JsonSerializer.Serialize(parts);
    private static JsonNode Parse(string text) => JsonNode.Parse(text) ?? throw new InvalidDataException("Stored project JSON is empty.");
    private static JsonNode? Get(JsonNode? node, string key) => node is JsonObject obj ? obj.FirstOrDefault(p => p.Key.Equals(key, StringComparison.OrdinalIgnoreCase)).Value : null;
    private static string JString(JsonNode? node, string key) => Scalar(Get(node, key));
    private static string Scalar(JsonNode? node) => node is JsonValue value ? value.TryGetValue<string>(out var text) ? text : value.ToJsonString() : "";
    private static void Set(JsonNode node, string key, string value)
    {
        var obj = node.AsObject();
        obj[obj.Select(p => p.Key).FirstOrDefault(k => k.Equals(key, StringComparison.OrdinalIgnoreCase)) ?? key] = value;
    }
}
