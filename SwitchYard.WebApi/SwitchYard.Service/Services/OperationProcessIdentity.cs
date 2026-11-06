using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Replaces draft identities while preserving persisted graph identities and all graph references.</summary>
internal static class OperationProcessIdentity
{
    public static void Assign(OperationProcessTemplate template, OperationProcessTemplate? original, Func<string> nextID)
    {
        Dictionary<string, string> Map(IEnumerable<string> values, IEnumerable<string>? persisted)
        {
            var known = persisted?.ToHashSet(StringComparer.Ordinal) ?? new HashSet<string>(StringComparer.Ordinal);
            return values.ToDictionary(id => id, id => known.Contains(id) ? id : nextID(), StringComparer.Ordinal);
        }
        var activities = Map(template.Activities.Select(x => x.Id), original?.Activities.Select(x => x.Id));
        var events = Map(template.Events.Select(x => x.Id), original?.Events.Select(x => x.Id));
        var anchors = Map(template.Anchors.Select(x => x.Id), original?.Anchors.Select(x => x.Id));
        var precedences = Map(template.Precedences.Select(x => x.Id), original?.Precedences.Select(x => x.Id));
        string? Reference(Dictionary<string, string> map, string? value) => value is null ? null : map.GetValueOrDefault(value, value);
        foreach (var activity in template.Activities)
        {
            activity.Id = activities[activity.Id];
            activity.StartEvent = Reference(events, activity.StartEvent)!;
            activity.EndEvent = Reference(events, activity.EndEvent)!;
        }
        foreach (var ev in template.Events)
        {
            ev.Id = events[ev.Id];
            ev.AnchorList = ev.AnchorList.Select(id => Reference(anchors, id)!).ToList();
            ev.AutomaticAnchorIDs = ev.AutomaticAnchorIDs.Select(id => Reference(anchors, id)!).ToList();
            ev.SelectedAnchor = Reference(anchors, ev.SelectedAnchor);
        }
        foreach (var anchor in template.Anchors)
        {
            anchor.Id = anchors[anchor.Id];
            anchor.DwellingActivityID = Reference(activities, anchor.DwellingActivityID);
        }
        foreach (var precedence in template.Precedences)
        {
            precedence.Id = precedences[precedence.Id];
            precedence.LeadingEvent = Reference(events, precedence.LeadingEvent)!;
            precedence.FollowingEvent = Reference(events, precedence.FollowingEvent)!;
        }
        foreach (var binding in template.RouteAnchors)
        {
            binding.StartAnchor = Reference(anchors, binding.StartAnchor);
            binding.EndAnchor = Reference(anchors, binding.EndAnchor);
        }
    }
}
