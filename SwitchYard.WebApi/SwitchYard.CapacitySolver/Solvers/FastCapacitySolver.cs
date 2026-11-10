using SwitchYard.Capacity;
using System;
using System.Collections.Generic;
using System.Text;

namespace SwitchYard.CapacitySolver
{
    /// <summary>
    /// 快速启发式求解器
    /// </summary>
    public class FastCapacitySolver : ICapacitySolver
    {
        public const string ModelId = "station-capacity-fast-v1";
        public CapacityModelDescriptor Descriptor { get; } = new()
        {
            Id = ModelId,
            Name = "铁路车站通过能力启发式求解器",
            Version = "2.5.0",
            Description = "支持原列车作业与完整作业过程事件图、资源地点、持续时间和轨道电路占用约束。"
        };

        public Task<StationCapacitySolveResult> SolveAsync(CapacityProblem problem, CapacitySolverExecutionContext executionContext, Func<int, string, Task> reportProgress, CancellationToken cancellationToken)
        {
            throw new NotImplementedException();
        }
    }
}
