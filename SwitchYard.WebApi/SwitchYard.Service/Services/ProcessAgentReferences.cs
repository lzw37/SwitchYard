using System.Text.Json;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Read-only, bounded retrieval of explicitly shared examples from the current station.</summary>
public static class ProcessAgentReferences
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static List<ProcessAgentReference> Load(DBConnector db, ProcessScope scope, ProcessCatalog catalog)
    {
        if (!CapacityDataLifecycle.TableExists(db, "operationprocesstemplate")) return [];
        // Match the actual JSON boolean; never fetch unrelated/legacy template documents into memory.
        var approved = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName)
            ? "JSON_TYPE(JSON_EXTRACT(Document,'$.agentReference'))='BOOLEAN' AND JSON_UNQUOTE(JSON_EXTRACT(Document,'$.agentReference'))='true'"
            : "json_type(Document,'$.agentReference')='true'";
        var rows = db.Query<ReferenceRow>($"""
            SELECT TemplateID, Revision, Document FROM operationprocesstemplate
            WHERE InstanceID=@InstanceID AND StationSchemeID=@StationSchemeID AND OperationPlanID=''
              AND Revision>0 AND LENGTH(Document)<=65536
              AND CASE WHEN JSON_VALID(Document) THEN ({approved}) ELSE 0 END=1
            ORDER BY UpdatedAtUtc DESC, TemplateID LIMIT 12
            """, scope) ?? [];
        var references = new List<ProcessAgentReference>();
        foreach (var row in rows)
        {
            OperationProcessTemplate? template;
            try { template = JsonSerializer.Deserialize<OperationProcessTemplate>(row.Document, Json); }
            catch (JsonException) { continue; }
            if (template?.AgentReference != true || template.Activities is not { Count: > 0 and <= 12 } ||
                template.Precedences is not { Count: <= 24 }) continue;
            template.Id = row.TemplateID;
            if (OperationProcessValidator.ValidateForStorage(template).Count != 0 ||
                template.Activities.Sum(a => a.RouteList.Count) > 24) continue;
            OperationProcessDwellingAnchors.Refresh(template);
            if (OperationProcessValidator.Validate(template, catalog).Count > 0) continue;

            var example = Project(template, row.Revision);
            if (example is null) continue;
            references.Add(example);
            if (references.Count == 3) break;
        }
        return references;
    }

    private static ProcessAgentReference? Project(OperationProcessTemplate template, int revision)
    {
        // Only examples whose event references can be expressed by the v1 activity.endpoint syntax.
        var events = template.Events.ToDictionary(e => e.Id);
        var refs = new Dictionary<string, string>(StringComparer.Ordinal);
        var activities = new List<ProcessAgentReferenceActivity>();
        foreach (var a in template.Activities)
        {
            var key = $"a{activities.Count + 1}";
            if (!refs.TryAdd(a.StartEvent, $"{key}.start") || !refs.TryAdd(a.EndEvent, $"{key}.end")) return null;
            activities.Add(new(key, a.Name, a.Type, a.MinDuration, a.MaxDuration,
                events[a.StartEvent].Time, events[a.EndEvent].Time, a.SelectedRoute is null ? a.RouteList : [a.SelectedRoute]));
        }
        if (refs.Count != events.Count) return null;
        var links = template.Precedences.Select(p => new ProcessAgentReferencePrecedence(
            refs[p.LeadingEvent], refs[p.FollowingEvent], p.Interval, p.IsExact)).ToList();
        var description = template.Description;
        if (description.Length > 400)
        {
            var end = char.IsHighSurrogate(description[399]) ? 399 : 400;
            description = description[..end] + "…";
        }
        return new(template.Id, revision, template.Name, description, activities, links);
    }

    private sealed class ReferenceRow
    {
        public string TemplateID { get; set; } = "";
        public int Revision { get; set; }
        public string Document { get; set; } = "";
    }
}
