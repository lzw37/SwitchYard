namespace SwitchYard.CapacitySolver;

/// <summary>Agent 配置和求解器共用的 OR-Tools 后端名称，规则与 Python Agent 保持一致。</summary>
public static class CapacitySolverBackend
{
    public const string Default = "SCIP";

    /// <summary>规范化配置名称；拒绝空值、未知后端及不支持整数决策的线性求解器。</summary>
    public static string Normalize(string? value) => value?.Trim().ToUpperInvariant().Replace('_', '-') switch
    {
        "SCIP" => "SCIP",
        "CBC" => "CBC",
        "CP-SAT" or "SAT" or "CPSAT" => "CP-SAT",
        _ => throw new InvalidOperationException("solverBackend 必须为 SCIP、CBC 或 CP-SAT。")
    };
}
