using System.Text.RegularExpressions;
using System.Text.Json.Serialization;

namespace SwitchYard.Service.Models;

public sealed record ProcessAgentMemory(string Id, int Revision, string Kind, string Body,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ProcessAgentStopoverDefaults? StopoverDefaults = null);

/// <summary>Editable planning ranges. Values use minutes and describe an activity, not a route timing parameter.</summary>
public sealed record ProcessAgentStopoverDefaults(double MinDwellMinutes, double MaxDwellMinutes, string TrackNamePattern,
    double MinTurnaroundMinutes = 12, double MaxTurnaroundMinutes = 180, double MinDepotMinutes = 18, double MaxDepotMinutes = 180)
{
    public const double MinMovementMinutes = 5;
    public const double MaxMovementMinutes = 15;
    public static ProcessAgentStopoverDefaults Standard { get; } = new(2, 30,
        @"(?:(?:第\s*)?[0-9０-９]+\s*(?:号?(?:股道|道|线)|G)?|(?:到发线|股道)\s*[0-9０-９]+)(?:\s*(?:上行|下行))?");

    public bool MatchesTrackName(string? name) => name != null && Regex.IsMatch(name.Trim(), $@"\A(?:{TrackNamePattern})\z",
        RegexOptions.NonBacktracking | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
}
