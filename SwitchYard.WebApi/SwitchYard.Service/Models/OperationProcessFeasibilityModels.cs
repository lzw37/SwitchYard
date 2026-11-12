namespace SwitchYard.Service.Models;

public sealed class ProcessFeasibilityRequest
{
    public OperationProcessTemplate? Template { get; set; }
    public string? CalculationParameterSetID { get; set; }
}

public sealed class ProcessFeasibilityIssue
{
    public string Category { get; set; } = "structure";
    public string Severity { get; set; } = "error";
    public string Message { get; set; } = "";
    public List<string> ActivityIDs { get; set; } = new();
    public List<string> RouteIDs { get; set; } = new();
    public List<string> EventIDs { get; set; } = new();
    public List<string> CellIDs { get; set; } = new();
}

public sealed class ProcessFeasibilityActivity
{
    public string ActivityID { get; set; } = "";
    public string Name { get; set; } = "";
    public string RouteID { get; set; } = "";
    public string RouteName { get; set; } = "";
    public double StartSeconds { get; set; }
    public double EndSeconds { get; set; }
}

public sealed class ProcessFeasibilityResult
{
    // Unknown never means infeasible: a bounded search or missing parameters cannot prove that.
    public string Status { get; set; } = "unknown";
    public string Summary { get; set; } = "";
    public string CalculationParameterSetID { get; set; } = "";
    public string CalculationParameterSetName { get; set; } = "";
    public long ElapsedMilliseconds { get; set; }
    public int CheckedCombinations { get; set; }
    public List<ProcessFeasibilityIssue> Issues { get; set; } = new();
    public List<ProcessFeasibilityActivity> Schedule { get; set; } = new();
}

public sealed record ProcessOccupationTiming(string CellID, string CellName, double StartSeconds, double EndSeconds);
public sealed class ProcessRouteTiming
{
    public double? OperationTimeSeconds { get; set; }
    public List<ProcessOccupationTiming> Occupations { get; set; } = new();
    public List<string> MissingParameters { get; set; } = new();
}
