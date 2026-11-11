using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Serilog;
using SwitchYard.Capacity;
using SwitchYard.CapacitySolver;

namespace SwitchYard.CapacityAgent;

internal interface ICapacitySolverExecutor
{
    Task<StationCapacitySolveResult> SolveAsync(CapacitySolveCommand command, CapacitySolverExecutionContext context, Func<int, string, Task> progress, CancellationToken token);
}

internal sealed class InProcessCapacitySolverExecutor(CapacitySolverRegistry registry) : ICapacitySolverExecutor
{
    public Task<StationCapacitySolveResult> SolveAsync(CapacitySolveCommand command, CapacitySolverExecutionContext context, Func<int, string, Task> progress, CancellationToken token)
    {
        if (!registry.TryGet(command.ModelId, out var solver)) throw new InvalidOperationException($"不支持求解器 {command.ModelId}。");
        var input = command.Input.Deserialize<StationCapacitySolveInput>(new JsonSerializerOptions(JsonSerializerDefaults.Web)) ?? throw new InvalidOperationException("求解输入为空。");
        return solver.SolveAsync(CapacityProblem.Build(input), context, progress, token);
    }
}

// 每个任务独占原生求解器的标准输出和标准错误流，避免并发求解时日志相互混杂。
internal sealed class CapacitySolverProcessExecutor : ICapacitySolverExecutor
{
    private readonly Func<string, string> _backendForModel;

    public CapacitySolverProcessExecutor(CapacityAgentOptions options)
    {
        _backendForModel = modelId => options.GetSolverOptions(modelId).SolverBackend;
    }

    /// <summary>供指定单一后端的类库调用方和独立回归测试使用。</summary>
    public CapacitySolverProcessExecutor(string solverBackend)
    {
        var backend = CapacitySolverBackend.Normalize(solverBackend);
        _backendForModel = _ => backend;
    }
    // 进程间通信的内部请求封装：后端与间隙条件来自本地配置，不读取服务端输入中的同名字段。
    private sealed record WorkerRequest(CapacitySolveCommand Command, string SolverBackend,
        double GapTolerance = CapacitySolverExecutionContext.DefaultGapTolerance);
    private static readonly object WorkerGate = new();
    private static readonly Dictionary<int, Process> Workers = new();
    private static TimeSpan FinishedCpu;
    public static (TimeSpan Cpu, long Memory) ResourceUsage()
    {
        lock (WorkerGate)
        {
            var cpu = FinishedCpu; long memory = 0;
            foreach (var worker in Workers.Values)
                try { worker.Refresh(); cpu += worker.TotalProcessorTime; memory += worker.WorkingSet64; } catch (InvalidOperationException) { }
            return (cpu, memory);
        }
    }
    private const string ProgressPrefix = "@@SWITCHYARD_PROGRESS@@";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    public async Task<StationCapacitySolveResult> SolveAsync(CapacitySolveCommand command, CapacitySolverExecutionContext context, Func<int, string, Task> progress, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var resultPath = Path.Combine(Path.GetTempPath(), "switchyard-solve-" + Guid.NewGuid().ToString("N") + ".json");
        var start = new ProcessStartInfo(Environment.ProcessPath ?? throw new InvalidOperationException("无法确定 Agent 程序路径。"))
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8, StandardInputEncoding = new UTF8Encoding(false), WorkingDirectory = AppContext.BaseDirectory
        };
        if (Path.GetFileNameWithoutExtension(start.FileName).Equals("dotnet", StringComparison.OrdinalIgnoreCase)) start.ArgumentList.Add(Assembly.GetEntryAssembly()!.Location);
        start.ArgumentList.Add("--solver-worker"); start.ArgumentList.Add(resultPath); start.ArgumentList.Add(Environment.ProcessId.ToString());
        using var process = new Process { StartInfo = start };
        int? workerId = null;
        Task output = Task.CompletedTask, error = Task.CompletedTask;
        void Stop() { try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch (InvalidOperationException) { } }
        try
        {
            process.Start();
            workerId = process.Id;
            lock (WorkerGate) Workers[workerId.Value] = process;
            using var registration = token.Register(Stop);
            async Task ReadAsync(StreamReader reader, bool control)
            {
                try
                {
                    while (await reader.ReadLineAsync() is { } line)
                    {
                        var marker = control ? line.IndexOf(ProgressPrefix, StringComparison.Ordinal) : -1;
                        if (marker >= 0)
                        {
                            CapacitySolveJobProgress? update = null;
                            try { update = JsonSerializer.Deserialize<CapacitySolveJobProgress>(line[(marker + ProgressPrefix.Length)..], JsonOptions); } catch (JsonException) { }
                            if (update != null)
                            {
                                if (marker > 0) context.Log?.Invoke(line[..marker]);
                                context.Log?.Invoke(update.Message);
                                await progress(update.Percent, update.Message);
                                continue;
                            }
                        }
                        context.Log?.Invoke(line);
                    }
                }
                catch { Stop(); throw; }
            }
            output = ReadAsync(process.StandardOutput, true);
            error = ReadAsync(process.StandardError, false);
            command.Resources = context.Resources;
            await JsonSerializer.SerializeAsync(process.StandardInput.BaseStream,
                new WorkerRequest(command, _backendForModel(command.ModelId), context.GapTolerance), JsonOptions, token);
            process.StandardInput.Close();
            await process.WaitForExitAsync();
            await Task.WhenAll(output, error);
            token.ThrowIfCancellationRequested();
            if (!File.Exists(resultPath)) throw new InvalidOperationException($"求解进程异常退出（{process.ExitCode}），请查看求解日志。");
            await using var resultStream = File.OpenRead(resultPath);
            var completion = await JsonSerializer.DeserializeAsync<CapacitySolveJobCompletion>(resultStream, JsonOptions, token);
            if (completion?.Success != true) throw new InvalidOperationException(completion?.Error ?? "求解进程未返回结果。");
            return completion.Result!.Value.Deserialize<StationCapacitySolveResult>(JsonOptions) ?? throw new InvalidOperationException("求解结果为空。");
        }
        catch (Exception) when (token.IsCancellationRequested) { throw new OperationCanceledException(token); }
        finally
        {
            Stop();
            // Kill 只发出终止请求；等进程真正退出后再释放任务配额，确保原生内存已归还操作系统。
            try
            {
                if (workerId.HasValue) await process.WaitForExitAsync();
                // 输入写入或取消失败也要等待读取回调结束，不把任务上下文挂在后台管道任务上。
                try { await Task.WhenAll(output, error); } catch { /* 主路径保留原始错误或取消状态。 */ }
            }
            finally
            {
                lock (WorkerGate)
                    if (workerId.HasValue && Workers.Remove(workerId.Value)) { try { FinishedCpu += process.TotalProcessorTime; } catch (InvalidOperationException) { } }
                if (File.Exists(resultPath)) File.Delete(resultPath);
            }
        }
    }

    // 内部工作进程模式通过标准输入接收一条指令，不执行代理的交互式登录流程。
    public static async Task<int> RunWorkerAsync(string resultPath, int? parentId = null)
    {
        Console.InputEncoding = Encoding.UTF8; Console.OutputEncoding = Encoding.UTF8;
        Log.Logger = new LoggerConfiguration().WriteTo.Console(outputTemplate: "{Timestamp:HH:mm:ss} [{Level:u3}] {Message:lj}{NewLine}{Exception}").CreateLogger();
        using var parent = parentId.HasValue ? Process.GetProcessById(parentId.Value) : null;
        using var flush = new Timer(_ => { FlushNative(); if (parent?.HasExited == true) Environment.Exit(1); }, null, 0, 100);
        var completion = new CapacitySolveJobCompletion();
        try
        {
            var request = await JsonSerializer.DeserializeAsync<WorkerRequest>(Console.OpenStandardInput(), JsonOptions)
                ?? throw new InvalidOperationException("求解指令为空。");
            var command = request.Command ?? throw new InvalidOperationException("求解指令为空。");
            completion.JobId = command.JobId;
            var result = await new InProcessCapacitySolverExecutor(new(request.SolverBackend)).SolveAsync(command,
                new(command.JobId, command.Resources) { GapTolerance = request.GapTolerance, Log = Console.WriteLine },
                (percent, message) => { Console.WriteLine(ProgressPrefix + JsonSerializer.Serialize(new CapacitySolveJobProgress { Percent = percent, Message = message }, JsonOptions)); Console.Out.Flush(); return Task.CompletedTask; }, CancellationToken.None);
            completion.Result = JsonSerializer.SerializeToElement(result, JsonOptions); completion.Success = true;
        }
        catch (Exception exception) { completion.Error = exception.Message; Console.Error.WriteLine(exception); }
        finally { FlushNative(); Log.CloseAndFlush(); }
        await using var resultStream = File.Create(resultPath);
        await JsonSerializer.SerializeAsync(resultStream, completion, JsonOptions);
        return completion.Success ? 0 : 1;
    }
    private static void FlushNative()
    {
        if (OperatingSystem.IsWindows()) FlushWindows(IntPtr.Zero); else FlushUnix(IntPtr.Zero);
    }
    [DllImport("ucrtbase.dll", EntryPoint = "fflush")] private static extern int FlushWindows(IntPtr stream);
    [DllImport("libc", EntryPoint = "fflush")] private static extern int FlushUnix(IntPtr stream);
}
