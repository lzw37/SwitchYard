using System.Text.Json.Serialization;

namespace SwitchYard.Service.Models;

/// <summary>Versioned, scheme-scoped facts that an operation-process agent may consult.</summary>
public sealed class ProcessAgentContext
{
    public const string CurrentVersion = "1";
    public string SchemaVersion => CurrentVersion;
    public string ContextVersion { get; set; } = "";
    public string InstanceID { get; init; } = "";
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? InstanceName { get; init; }
    public string StationSchemeID { get; init; } = "";
    public string StationSchemeName { get; init; } = "";
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SchemeStationType { get; init; }
    public ProcessCatalog Catalog { get; init; } = new();
    public ProcessAgentLayout Layout { get; init; } = new();
    public List<ProcessAgentReference> References { get; init; } = [];
    // Request-specific evidence, supplied to providers after the station snapshot is versioned.
    [JsonIgnore]
    public IReadOnlyList<ProcessAgentMemory> Memories { get; internal set; } = [];
    [JsonIgnore]
    public string? StationType { get; internal set; }
    public List<ProcessAgentParameterSet> ParameterSets { get; init; } = [];
    public string CalculationParameterSetID { get; init; } = "";
    public IReadOnlyDictionary<string, ProcessRouteTiming> RouteTimings { get; init; } = new Dictionary<string, ProcessRouteTiming>();
    public IReadOnlyList<string> Agents { get; set; } = [];
    public string DefaultAgentID { get; set; } = "";
}

public sealed record ProcessAgentParameterSet(string Id, string Name, bool IsDefault);

public sealed class ProcessAgentLayout
{
    public List<ProcessAgentNode> Nodes { get; init; } = [];
    public List<ProcessAgentLink> Links { get; init; } = [];
    public List<ProcessAgentPlatform> Platforms { get; init; } = [];
    public List<ProcessAgentCell> Cells { get; init; } = [];
    public List<ProcessAgentSignal> Signals { get; init; } = [];
    public List<ProcessAgentRouteEnd> RouteEnds { get; init; } = [];
    public List<ProcessAgentRoutePath> RoutePaths { get; init; } = [];
}

/// <summary>X and Y are station diagram coordinates. X increases to the right on the diagram.
/// ActualX is the optional surveyed coordinate. Traffic direction comes from the station's route data.</summary>
public sealed record ProcessAgentNode(string Id, string Name, double X, double Y, double? ActualX);
public sealed record ProcessAgentLink(string Id, string? Name, string FromNodeID, string ToNodeID);
public sealed record ProcessAgentPlatform(string Id, string? Name, double X, double Y, double Width, double Height);
public sealed record ProcessAgentCell(string Id, string? Name, List<string> LinkIDs);
public sealed record ProcessAgentSignal(string Id, string? Name, string? Type, string? Direction, string? BindingNodeID);
public sealed record ProcessAgentRouteEnd(string Id, string? BindingNodeID, string? Type, string? SegmentTag, string? SidingTag);
public sealed record ProcessAgentRoutePath(string RouteID, List<string> NodeIDs, List<string> LinkIDs, List<string> CellIDs, List<string> SignalIDs,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] List<string>? TrainTypes = null);

public abstract class ProcessAgentDraftRequest : ProcessScope
{
    public string SchemaVersion { get; init; } = "";
    public string? ContextVersion { get; init; }
    public string? CalculationParameterSetID { get; init; }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class CompileAgentDraftRequest : ProcessAgentDraftRequest
{
    public ProcessAgentIntent? Intent { get; init; }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class PreviewAgentBatchOutputRequest : ProcessAgentDraftRequest
{
    public string RawOutput { get; init; } = "";
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class GenerateAgentDraftRequest : ProcessAgentDraftRequest
{
    public string Description { get; init; } = "";
    public bool AllowMultiple { get; init; }
    public string? StationType { get; init; }
    public List<string> Answers { get; init; } = [];
    public string? AgentID { get; init; }
}
