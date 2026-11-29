using System.Text.Json.Serialization;

namespace SwitchYard.Service.Models;

/// <summary>Provider-independent v1 input. Times and intervals are relative minutes.</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class ProcessAgentIntent
{
    [JsonIgnore]
    public string? OriginalOutput { get; set; }
    public string Name { get; set; } = "";
    public string? Description { get; set; }
    public List<ProcessAgentActivity> Activities { get; set; } = [];
    public List<ProcessAgentPrecedence> Precedences { get; set; } = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<ProcessAgentEventAnchorBinding>? EventAnchorBindings { get; set; }
    public List<string> Questions { get; set; } = [];
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class ProcessAgentEventAnchorBinding
{
    public string Event { get; set; } = "";
    public string DwellingKey { get; set; } = "";
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class ProcessAgentActivity
{
    public string Key { get; set; } = "";
    public string Name { get; set; } = "";
    public string Type { get; set; } = "";
    public double? MinDuration { get; set; }
    public double? MaxDuration { get; set; }
    public double? StartTime { get; set; }
    public double? EndTime { get; set; }
    public List<string> RouteIDs { get; set; } = [];
    public string SourceText { get; set; } = "";
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class ProcessAgentPrecedence
{
    // Relative references such as "arrive.end" and "dwell.start", scoped to this intention.
    public string LeadingEvent { get; set; } = "";
    public string FollowingEvent { get; set; } = "";
    public double? Interval { get; set; }
    public bool? IsExact { get; set; }
    public string SourceText { get; set; } = "";
}

public sealed record ProcessAgentMemoryUse(string Id, int Revision, string Kind);

public sealed record ProcessAgentRetry(int RequestNumber, string Scope, int? ItemIndex, string? ProcessName,
    IReadOnlyList<string> Reasons);

public sealed class ProcessAgentBatchResult
{
    public string SchemaVersion => ProcessAgentContext.CurrentVersion;
    public string ProcessingMode { get; init; } = ProcessAgentDraftResult.AsGenerated;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? RawOutput { get; set; }
    public string AgentID { get; init; } = "";
    // Every item in a generated batch shares the same model request.
    public int GenerationAttempts { get; set; }
    public List<ProcessAgentRetry> RetryHistory { get; init; } = [];
    public IReadOnlyList<ProcessAgentMemoryUse> MemoryUses { get; init; } = [];
    public IReadOnlyList<string> Assumptions { get; init; } = [];
    public List<string> Diagnostics { get; init; } = [];
    public List<ProcessAgentDraftResult> Drafts { get; init; } = [];
}

/// <summary>Original task and shared clauses used by one independent process in a model response.</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class ProcessAgentBatchItem
{
    [JsonRequired]
    public List<string> SourceTexts { get; init; } = [];
    [JsonRequired]
    public ProcessAgentIntent Intent { get; init; } = new();
    [JsonIgnore]
    public string? RawOutput { get; init; }
    // Provider diagnostics for this grounded item. Never accept an error marker from model JSON.
    [JsonIgnore]
    public string? ValidationError { get; init; }
}

/// <summary>A preview only. An incomplete intention never exposes a template for adoption.</summary>
public sealed class ProcessAgentDraftResult
{
    public const string AsGenerated = "asGenerated";
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ProcessingMode { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? RawOutput { get; set; }
    public string SchemaVersion { get; } = "1";
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? AgentID { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public int GenerationAttempts { get; set; }
    public IReadOnlyList<ProcessAgentRetry> RetryHistory { get; set; } = [];
    public IReadOnlyList<ProcessAgentMemoryUse> MemoryUses { get; set; } = [];
    public IReadOnlyList<string> Assumptions { get; set; } = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ProcessName { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? SourceTexts { get; set; }
    public ProcessAgentIntent? Intent { get; set; }
    public OperationProcessTemplate? Template { get; set; }
    public List<string> Questions { get; set; } = [];
    public List<string> Diagnostics { get; set; } = [];
    public ProcessFeasibilityResult? Feasibility { get; set; }
}

public sealed class SaveGeneratedDraftsRequest : ProcessScope
{
    public string RequestId { get; init; } = "";
    [Microsoft.AspNetCore.Mvc.ModelBinding.Validation.ValidateNever]
    public List<ProcessAgentDraftResult> Drafts { get; init; } = [];
}

// Keep the source even when an unfinished intent cannot be drawn in the editor.
public sealed class SavedGeneratedDraft
{
    public ProcessAgentIntent? Intent { get; init; }
    public string? RawOutput { get; init; }
    public IReadOnlyList<string>? SourceTexts { get; init; }
    public string BatchFingerprint { get; init; } = "";
    public string RequestId { get; init; } = "";
    public int Index { get; init; }
}
