namespace SwitchYard.Service.Models;

/// <summary>A reviewed station-specific example, identified by the saved template revision.</summary>
public sealed record ProcessAgentReference(string TemplateID, int Revision, string Name, string Description,
    List<ProcessAgentReferenceActivity> Activities, List<ProcessAgentReferencePrecedence> Precedences);

public sealed record ProcessAgentReferenceActivity(string Key, string Name, string Type, double MinDuration, double MaxDuration,
    double? StartTime, double? EndTime, List<string> RouteIDs);

public sealed record ProcessAgentReferencePrecedence(string LeadingEvent, string FollowingEvent, double Interval, bool IsExact);
