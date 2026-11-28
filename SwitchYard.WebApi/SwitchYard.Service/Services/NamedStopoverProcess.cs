using System.Text.RegularExpressions;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>Identifies named passenger directions for memory retrieval and route validation.</summary>
public static partial class NamedStopoverProcess
{
    [GeneratedRegex(@"\A(?:(?:请帮我|请|帮我|我想要?|我希望)?(?:安排|编排|生成|设计)\s*)?(?:一[列个项]\s*)?(?:从|由|自)?(?<from>[\p{L}0-9·]{1,24}?)\s*(?:到|至)\s*(?<to>[\p{L}0-9·]{1,24}?)(?<!不)\s*(?:方向的?\s*(?:停站(?:通过)?列车|(?:列车的?)?(?:停留|停站)的?作业(?:过程)?)|(?:方向)?的?\s*停站通过(?:列车)?)", RegexOptions.CultureInvariant)]
    private static partial Regex StopoverPhrase();

    // Do not consume an instruction embedded in an apparent place name.
    [GeneratedRegex(@"上行|下行|左端|右端|咽喉|停留|停站|股道|分钟|小时|指定|至少|最多|编排|安排|生成|设计|高铁站|区段站|不要|不是|不想|不用|请勿|排除|取消|假如|如果|[0-9０-９一二三四五六七八九十IVXLCDM]+号?道", RegexOptions.CultureInvariant)]
    private static partial Regex Qualifier();

    [GeneratedRegex(@"\A(?:自(?<from>.+?)往(?<to>.+?)的(?:接车|发车)进路|Route from (?<from>.+?) to (?<to>.+?) for .+)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex GeneratedRouteName();

    [GeneratedRegex(@"\A(?:来自|开往|自|往|向)?(?:上行|下行)?\s*(?<place>.+?)\s*(?:方向|区间接口|区间|端)?\s*(?:[（(]?(?:上行|下行)[）)]?)?\z", RegexOptions.CultureInvariant)]
    private static partial Regex SegmentName();

    // A longer request can use the same memories, but its extra instructions belong to the model.
    public static bool UsesNamedStopoverDefaults(string description) => Parse(description) != null;
    public static bool IsUnqualified(string description) => Parse(description, complete: true) != null;

    private static Match? Parse(string description, bool complete = false)
    {
        var text = description.Trim().TrimEnd('。', '！', '!', '.').TrimEnd();
        if (text.Length >= 2 && (text[0], text[^1]) is ('“', '”') or ('「', '」') or ('"', '"'))
            text = text[1..^1].Trim();
        var match = StopoverPhrase().Match(text);
        if (!match.Success || Qualifier().IsMatch(match.Groups["from"].Value) || Qualifier().IsMatch(match.Groups["to"].Value)) return null;
        if (complete && !string.IsNullOrWhiteSpace(text[match.Length..])) return null;
        return match;
    }

    public static bool TryGetDirectionRoutes(ProcessAgentContext context, string description, bool entering, out IReadOnlySet<string> routeIDs)
    {
        var match = Parse(description);
        routeIDs = match == null ? new HashSet<string>() :
            DirectionRoutes(context, match.Groups[entering ? "from" : "to"].Value, entering)
                .Select(route => route.Id).ToHashSet(StringComparer.Ordinal);
        return match != null;
    }

    private static List<ProcessCatalogRoute> DirectionRoutes(ProcessAgentContext context, string direction, bool entering)
    {
        var endTags = context.Layout.RouteEnds.Where(e => e.BindingNodeID != null)
            .ToLookup(e => e.BindingNodeID!, StringComparer.Ordinal);
        var nodes = context.Layout.Nodes.ToDictionary(n => n.Id, StringComparer.Ordinal);
        bool HasDirection(ProcessCatalogRoute route)
        {
            var external = entering ? route.StartNodeID : route.EndNodeID;
            if (external == null) return false;
            var tags = endTags[external].Where(e => !string.IsNullOrWhiteSpace(e.SegmentTag)).ToArray();
            if (tags.Any(e => MatchesDirection(e.SegmentTag, direction))) return true;
            if (tags.Length > 0) return false;
            if (nodes.TryGetValue(external, out var node) && MatchesDirection(node.Name, direction)) return true;
            var named = GeneratedRouteName().Match(route.Name);
            return named.Success && MatchesDirection(named.Groups[entering ? "from" : "to"].Value, direction);
        }
        return context.Catalog.Routes.Where(r => r.Type == (entering ? "Arrival" : "Departure") && HasDirection(r)).ToList();
    }

    private static bool MatchesDirection(string? label, string direction)
    {
        if (string.IsNullOrWhiteSpace(label)) return false;
        var value = label.Trim();
        // A preposition in a direction label can also be the first character of a station name.
        if (value.Equals(direction, StringComparison.OrdinalIgnoreCase) || value.Equals(direction + "方向", StringComparison.OrdinalIgnoreCase))
            return true;
        var match = SegmentName().Match(value);
        return match.Success && string.Equals(match.Groups["place"].Value, direction, StringComparison.OrdinalIgnoreCase);
    }
}
