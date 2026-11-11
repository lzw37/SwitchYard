using System.Runtime;

namespace SwitchYard.CapacitySolver;

/// <summary>在任务建模栈退出、原生求解器已释放后回收临时对象和大对象堆。</summary>
internal static class CapacitySolverMemory
{
    private static readonly object Gate = new();

    public static void ReleaseUnusedMemory()
    {
        // GC 是进程级操作；并发任务只在完成边界串行回收，不在逐列迭代中触发。
        lock (Gate)
        {
            GCSettings.LargeObjectHeapCompactionMode = GCLargeObjectHeapCompactionMode.CompactOnce;
            GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
            GC.WaitForPendingFinalizers();
            // OR-Tools 包装对象可能带终结器，需要再次回收终结器队列释放的对象。
            GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
        }
    }
}
