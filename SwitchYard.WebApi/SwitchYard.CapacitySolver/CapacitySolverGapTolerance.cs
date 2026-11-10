using System.Globalization;
using Google.OrTools.LinearSolver;

namespace SwitchYard.CapacitySolver;

/// <summary>统一设置后端的相对最优性间隙，兼容 CP-SAT 对通用 MIP 间隙参数的限制。</summary>
internal static class CapacitySolverGapTolerance
{
    public static MPSolverParameters Configure(Solver solver, string solverBackend, double gapTolerance)
    {
        if (!double.IsFinite(gapTolerance) || gapTolerance is < 0 or > 1)
            throw new ArgumentOutOfRangeException(nameof(gapTolerance), "gapTolerance 必须为 0 到 1 之间的有限数值。");

        // CP-SAT 的 MPSolver 适配器不会应用 RELATIVE_MIP_GAP，必须使用专用参数。
        if (solverBackend == "CP-SAT" && !solver.SetSolverSpecificParametersAsString(
                "relative_gap_limit: " + gapTolerance.ToString("R", CultureInfo.InvariantCulture)))
            throw new InvalidOperationException("CP-SAT 未接受 gapTolerance 参数。");

        var parameters = new MPSolverParameters();
        parameters.SetDoubleParam(MPSolverParameters.DoubleParam.RELATIVE_MIP_GAP, gapTolerance);
        return parameters;
    }
}
