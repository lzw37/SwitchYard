using System.Globalization;
using System.Runtime.InteropServices;
using Serilog;

namespace SwitchYard.CapacityAgent;

/// <summary>同一次系统采样的物理总内存与可用内存；默认值表示采样不可用。</summary>
internal readonly record struct CapacityMemorySnapshot(long TotalBytes, long AvailableBytes)
{
    public long LoadBytes => TotalBytes - AvailableBytes;
}

/// <summary>
/// 实时读取系统可用内存（包括可回收缓存），不能使用上一次 GC 的内存压力快照。
/// </summary>
internal static class CapacitySystemMemory
{
    private static int _failureReported;
    // mach_host_self 创建一个 send right；整个进程共用，避免每次心跳增加一个引用。
    private static readonly Lazy<uint> MacHost = new(NativeMethods.mach_host_self);

    public static CapacityMemorySnapshot Read()
    {
        try
        {
            var sample = OperatingSystem.IsWindows() ? ReadWindows()
                : OperatingSystem.IsLinux() ? ParseLinux(File.ReadLines("/proc/meminfo"))
                : OperatingSystem.IsMacOS() ? ReadMacOS()
                : throw new PlatformNotSupportedException("无法采样此操作系统的物理内存。");
            if (sample.TotalBytes <= 0 || sample.AvailableBytes < 0 || sample.AvailableBytes > sample.TotalBytes)
                throw new InvalidDataException("系统内存采样无效。");
            Interlocked.Exchange(ref _failureReported, 0);
            return sample;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException
            or System.ComponentModel.Win32Exception or PlatformNotSupportedException
            or DllNotFoundException or EntryPointNotFoundException or OverflowException)
        {
            if (Interlocked.Exchange(ref _failureReported, 1) == 0)
                Log.Warning(exception, "无法读取系统可用内存，本次上报内存容量未知；下次状态上报将重新采样");
            // 与协议既有语义一致：total=0 是未知，不能把采样失败展示为内存耗尽。
            return default;
        }
    }

    internal static CapacityMemorySnapshot ParseLinux(IEnumerable<string> lines)
    {
        long total = 0;
        long? available = null;
        foreach (var line in lines)
        {
            var fields = line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (fields.Length != 3 || fields[2] != "kB" ||
                !long.TryParse(fields[1], NumberStyles.None, CultureInfo.InvariantCulture, out var value)) continue;
            if (fields[0] == "MemTotal:") total = checked(value * 1024);
            if (fields[0] == "MemAvailable:") available = checked(value * 1024);
        }
        // MemFree 不含可回收缓存，不能替代 MemAvailable。
        if (total <= 0 || available is null || available < 0 || available > total)
            throw new InvalidDataException("/proc/meminfo 缺少有效的 MemTotal/MemAvailable。");
        return new(total, available.Value);
    }

    private static CapacityMemorySnapshot ReadWindows()
    {
        var status = new MemoryStatusEx { Length = (uint)Marshal.SizeOf<MemoryStatusEx>() };
        if (!NativeMethods.GlobalMemoryStatusEx(ref status))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        return new(checked((long)status.TotalPhysical), checked((long)status.AvailablePhysical));
    }

    private static CapacityMemorySnapshot ReadMacOS()
    {
        nuint size = sizeof(ulong);
        if (NativeMethods.sysctlbyname("hw.memsize", out var total, ref size, IntPtr.Zero, 0) != 0)
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        var host = MacHost.Value;
        uint count = (uint)Marshal.SizeOf<VmStatistics>() / sizeof(uint);
        if (NativeMethods.host_page_size(host, out var pageSize) != 0 ||
            NativeMethods.host_statistics(host, 2 /* HOST_VM_INFO */, out var statistics, ref count) != 0)
            throw new IOException("无法读取 macOS 虚拟内存统计。");
        // 与 Python Agent 的 psutil 口径相同：空闲页 + 可回收的 inactive 页。
        // free_count 已含 speculative 页，不再次累加。
        var available = checked(((long)statistics.FreeCount + statistics.InactiveCount) * pageSize);
        return new(checked((long)total), available);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatusEx
    {
        public uint Length, MemoryLoad;
        public ulong TotalPhysical, AvailablePhysical, TotalPageFile, AvailablePageFile;
        public ulong TotalVirtual, AvailableVirtual, AvailableExtendedVirtual;
    }

    // vm_statistics_data_t (HOST_VM_INFO)：字段单位为页；布局在支持的 macOS 架构上一致。
    [StructLayout(LayoutKind.Sequential)]
    private struct VmStatistics
    {
        public uint FreeCount, ActiveCount, InactiveCount, WireCount;
        public uint ZeroFillCount, Reactivations, Pageins, Pageouts, Faults, CowFaults, Lookups, Hits;
        public uint PurgeableCount, Purges, SpeculativeCount;
    }

    private static class NativeMethods
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx status);

        private const string LibSystem = "/usr/lib/libSystem.B.dylib";

        [DllImport(LibSystem, SetLastError = true)]
        internal static extern int sysctlbyname(string name, out ulong value, ref nuint size, IntPtr newValue, nuint newSize);

        [DllImport(LibSystem)]
        internal static extern uint mach_host_self();

        [DllImport(LibSystem)]
        internal static extern int host_page_size(uint host, out uint pageSize);

        [DllImport(LibSystem)]
        internal static extern int host_statistics(uint host, int flavor, out VmStatistics statistics, ref uint count);
    }
}
