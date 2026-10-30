namespace SwitchYard.Capacity;

/// <summary>Route names and endpoint semantics shared by search, persistence and operation catalogs.</summary>
public static class StationRouteTypeRules
{
    public static string Normalize(string? value) => Key(value) switch
    {
        "arrival" or "arr" or "接车" or "接车进路" => "Arrival",
        "departure" or "dep" or "发车" or "发车进路" => "Departure",
        "through" or "pass" or "通过" or "通过进路" => "Through",
        "shunting" or "调车" or "调车进路" => "Shunting",
        "locomotive" or "机车出入段" or "机车出入段进路" or "机车走行" => "Locomotive",
        "dwelling" or "停留" or "停留进路" => "Dwelling",
        _ => value?.Trim() ?? ""
    };

    public static bool IsStationBoundary(string? type) => Key(type) is
        "stationentrance" or "entrance" or "stationexit" or "exit" or
        "stationentranceandexit" or "entranceandexit";

    public static bool IsHomeSignal(string? type)
    {
        var key = Key(type);
        return key is "home" or "进站信号机" || key.StartsWith("homesignal", StringComparison.Ordinal);
    }

    public static string EndpointType(string nodeID, IEnumerable<StationRouteEndRow> ends, IEnumerable<StationSignalRow> signals)
    {
        // Explicit endpoint roles also represent legacy layouts with no separate signal drawing.
        var role = ends.FirstOrDefault(end => end.BindingNodeID?.Trim() == nodeID)?.Type;
        if (!string.IsNullOrWhiteSpace(role)) return Key(role);
        var signalTypes = signals.Where(signal => signal.BindingNodeID?.Trim() == nodeID).Select(signal => Key(signal.Type)).ToArray();
        if (signalTypes.Any(IsHomeSignal)) return "stationentranceandexit";
        if (signalTypes.Any(type => type is "departure" or "出站信号机" || type.StartsWith("departuresignal", StringComparison.Ordinal)))
            return "departuresignal";
        return "";
    }

    public static StationRouteTypes Infer(string startNodeID, string endNodeID, IEnumerable<StationRouteEndRow> ends, IEnumerable<StationSignalRow> signals)
    {
        if (startNodeID == endNodeID) return StationRouteTypes.None;
        var start = EndpointType(startNodeID, ends, signals);
        var end = EndpointType(endNodeID, ends, signals);
        if (start is "locomotivedepot" or "locomotivewaitingline" || end is "locomotivedepot" or "locomotivewaitingline")
            return StationRouteTypes.Locomotive;
        if (IsStationBoundary(start) && IsStationBoundary(end)) return StationRouteTypes.Through;
        if (IsStationBoundary(start) && end == "departuresignal") return StationRouteTypes.Arrival;
        if (start == "departuresignal" && IsStationBoundary(end)) return StationRouteTypes.Departure;
        return StationRouteTypes.Shunting;
    }

    private static string Key(string? value) => string.Concat((value ?? "").Where(c => !char.IsWhiteSpace(c) && c is not '_' and not '-')).ToLowerInvariant();
}
