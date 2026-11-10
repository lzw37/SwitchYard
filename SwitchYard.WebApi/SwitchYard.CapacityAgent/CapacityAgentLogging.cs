using Serilog;
using Serilog.Events;
using SwitchYard.CapacitySolver;

namespace SwitchYard.CapacityAgent;

/// <summary>统一管理代理主进程的日志配置、运行记录及退出时刷盘。</summary>
internal static class CapacityAgentLogging
{
    /// <summary>在日志生命周期内执行代理主流程，记录未处理异常并设置失败退出码。</summary>
    public static async Task RunAsync(Func<Task> runAgent)
    {
        var logDirectory = Path.Combine(AppContext.BaseDirectory, "logs");
        Configure(logDirectory);

        try
        {
            Log.Information("SwitchYard CapacityAgent 启动，日志目录：{LogDirectory}", logDirectory);
            await runAgent();
        }
        catch (Exception exception)
        {
            Log.Fatal(exception, "CapacityAgent 因未处理异常退出");
            Environment.ExitCode = 1;
        }
        finally
        {
            Log.Information("CapacityAgent 已退出");
            Log.CloseAndFlush();
        }
    }

    /// <summary>记录已加载的配置路径、求解器后端及资源配额。</summary>
    public static void LogConfigurationLoaded(string configPath, CapacityAgentOptions options)
    {
        Log.Information(
            "已加载配置 {ConfigPath}：并发上限 {MaxConcurrentJobs}，每任务 CPU {CpuCoresPerJob} 核、内存 {MemoryLimitMbPerJob} MB，状态上报间隔 {StatusIntervalSeconds} 秒",
            configPath,
            options.MaxConcurrentJobs,
            options.CpuCoresPerJob,
            options.MemoryLimitMbPerJob,
            options.StatusReportIntervalSeconds);
        Log.Information("连接策略：建连超时 {ConnectionTimeoutSeconds} 秒，Hub 调用超时 {HubInvocationTimeoutSeconds} 秒，重连间隔 {ReconnectIntervalSeconds} 秒",
            options.ConnectionTimeoutSeconds, options.HubInvocationTimeoutSeconds, options.ReconnectIntervalSeconds);
        foreach (var model in options.CreateSolverRegistry().Descriptors)
        {
            if (model.Id == FastCapacitySolver.ModelId)
            {
                Log.Information("求解器 {ModelId}（{ModelName}）", model.Id, model.Name);
                continue;
            }
            var settings = options.GetSolverOptions(model.Id);
            Log.Information("求解器 {ModelId}（{ModelName}）：后端 {SolverBackend}，GapTolerance {GapTolerance:P2}（比例值 {GapToleranceValue}）",
                model.Id, model.Name, settings.SolverBackend, settings.GapTolerance, settings.GapTolerance);
        }
    }

    /// <summary>记录初始化完成的代理身份、服务地址及支持的求解器。</summary>
    public static void LogAgentInitialized(
        string agentName,
        string agentId,
        Uri serverUri,
        string username,
        CapacitySolverRegistry solvers)
    {
        Log.Information(
            "Agent 初始化完成：{AgentName} ({AgentId})，服务器 {ServerUri}，用户 {Username}，求解器 {Solvers}",
            agentName,
            agentId,
            serverUri,
            username,
            solvers.Descriptors.Select(solver => solver.Id).ToArray());
    }

    /// <summary>记录用户请求停止代理。</summary>
    public static void LogShutdownRequested()
    {
        Log.Information("收到退出信号，正在停止 CapacityAgent");
    }

    /// <summary>配置全局 Serilog，输出到控制台及按日期和大小滚动的文件。</summary>
    private static void Configure(string logDirectory)
    {
        var loggerConfiguration = new LoggerConfiguration()
            .MinimumLevel.Information()
            .MinimumLevel.Override("Microsoft", LogEventLevel.Warning)
            .Enrich.FromLogContext()
            .WriteTo.Console(
                outputTemplate: "{Timestamp:HH:mm:ss} [{Level:u3}] {Message:lj}{NewLine}{Exception}");
        Directory.CreateDirectory(logDirectory);
        loggerConfiguration.WriteTo.File(
            path: Path.Combine(logDirectory, "capacity-agent-.log"),
            rollingInterval: RollingInterval.Day,
            outputTemplate: "{Timestamp:yyyy-MM-dd HH:mm:ss.fff zzz} [{Level:u3}] [{SourceContext}] {Message:lj} {Properties:j}{NewLine}{Exception}",
            retainedFileCountLimit: 30,
            fileSizeLimitBytes: 50 * 1024 * 1024,
            rollOnFileSizeLimit: true,
            shared: true,
            flushToDiskInterval: TimeSpan.FromSeconds(1));

        // 全局实例同时供代理客户端和求解库使用。
        Log.Logger = loggerConfiguration.CreateLogger();
    }
}
