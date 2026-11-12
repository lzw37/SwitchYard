using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR.Client;
using Serilog;
using Serilog.Context;
using SwitchYard.Capacity;
using SwitchYard.CapacitySolver;

namespace SwitchYard.CapacityAgent;

/// <summary>
/// 计算代理客户端，负责服务端认证、SignalR 连接、任务调度、资源上报及任务结果的确认回传。
/// </summary>
internal sealed class CapacityAgentClient
{
    /// <summary>
    /// 与服务端交换认证、任务及错误数据时使用的 Web 默认 JSON 序列化配置。
    /// </summary>
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    /// <summary>
    /// 带有代理客户端类型上下文的日志记录器，用于记录连接、认证、调度和结果回传状态。
    /// </summary>
    private readonly Serilog.ILogger Logger = Log.ForContext<CapacityAgentClient>();
    /// <summary>
    /// 服务端基础地址，用于构造认证接口和 SignalR Hub 地址。
    /// </summary>
    private readonly Uri _serverUri;
    /// <summary>
    /// 启动时输入的登录用户名，用于向服务端提交身份验证请求。
    /// </summary>
    private readonly string _username;
    /// <summary>
    /// 启动时输入密码的 SHA-256 摘要，以小写十六进制保存并提交给认证接口。
    /// </summary>
    private readonly string _passwordHash;
    /// <summary>
    /// 当前代理的稳定标识，用于向服务端注册并关联代理身份。
    /// </summary>
    private readonly string _agentId;
    /// <summary>
    /// 当前代理向控制台和服务端展示的名称，已在启动阶段处理默认值与首尾空白。
    /// </summary>
    private readonly string _agentName;
    /// <summary>
    /// 实际能力求解器的注册表，供任务查找求解器及向服务端公布描述信息。
    /// </summary>
    private readonly CapacitySolverRegistry _capacitySolverRegistry;
    /// <summary>
    /// 已加载并校验的代理配置，提供并发上限、资源配额、状态上报间隔和共享策略。
    /// </summary>
    private readonly CapacityAgentOptions _options;
    /// <summary>
    /// 用于调用服务端认证接口的 HTTP 客户端，基础地址及请求超时由连接配置控制。
    /// </summary>
    private readonly HttpClient _httpClient;
    /// <summary>
    /// 串行执行任务去重和并发上限检查，运行中的任务集合就是唯一的槽位计数。
    /// </summary>
    private readonly object _jobLock = new();
    /// <summary>负责生成代理进程资源状态的采样器。</summary>
    private readonly CapacityAgentResources _resources = new();
    /// <summary>
    /// 串行执行身份验证的互斥信号量，避免多个调用同时刷新访问令牌。
    /// </summary>
    private readonly SemaphoreSlim _tokenLock = new(1, 1);
    /// <summary>
    /// 按不区分大小写的任务标识保存运行中任务，供重复任务检查、取消处理和资源统计使用。
    /// </summary>
    private readonly ConcurrentDictionary<string, ActiveJob> _activeJobs = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>
    /// 按任务标识保存已落盘结果的索引；仅写盘失败时保留完整结果，确认后删除。
    /// </summary>
    private readonly ConcurrentDictionary<string, CapacityAgentPendingResult> _pendingCompletions = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>
    /// 保护结果回传流程的互斥信号量，避免状态上报、任务完成和重新注册同时发送队列中的结果。
    /// </summary>
    private readonly SemaphoreSlim _completionLock = new(1, 1);
    /// <summary>
    /// 最近一次成功注册的 SignalR 连接，用于任务进度和结果回传；初始状态、重连中或连接关闭时为空。
    /// </summary>
    private HubConnection? _registeredConnection;
    /// <summary>连接关闭或业务上报失败时唤醒连接循环，由该循环统一重连。</summary>
    private readonly SemaphoreSlim _connectionChanged = new(0);
    /// <summary>所有通信调用同时响应代理退出，避免关闭时继续等待网络确认。</summary>
    private CancellationToken _shutdownToken;
    private readonly CapacityAgentResultStore _resultStore;
    private readonly CapacityAgentJsonHistory _jsonHistory;
    private readonly CapacityAgentLogOutbox _logOutbox;
    private readonly ICapacitySolverExecutor _solverExecutor;
    private readonly SemaphoreSlim _logLock = new(1, 1);

    /// <summary>
    /// 最近一次认证成功后缓存的访问令牌，初始为空，由 SignalR 连接及重连时使用。
    /// </summary>
    private string _accessToken = string.Empty;
    /// <summary>
    /// 缓存令牌的预计 UTC 到期时刻，初始为最小值；剩余有效期不超过两分钟时重新认证。
    /// </summary>
    private DateTimeOffset _accessTokenExpiresAt = DateTimeOffset.MinValue;
    /// <summary>
    /// 服务端认证响应确认的用户名，初始为空，用于访问策略日志中的所有者说明。
    /// </summary>
    private string _authenticatedUsername = string.Empty;
    /// <summary>
    /// 最近一次认证响应确认的管理员标志，默认关闭，决定共享访问配置是否生效。
    /// </summary>
    private bool _isAdministrator;
    /// <summary>
    /// 是否已在首次认证成功后记录实际生效的访问策略，避免令牌更新时重复输出该策略。
    /// </summary>
    private bool _accessPolicyLogged;

    /// <summary>
    /// 初始化代理身份、服务地址、求解器注册表和运行配置，并创建认证用的 HTTP 客户端。
    /// </summary>
    public CapacityAgentClient(
        Uri serverUri,
        string username,
        string password,
        string agentId,
        string agentName,
        CapacitySolverRegistry solvers,
        CapacityAgentOptions options,
        ICapacitySolverExecutor? solverExecutor = null)
    {
        _serverUri = serverUri;
        _username = username;
        _passwordHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(password))).ToLowerInvariant();
        _agentId = agentId;
        _agentName = agentName;
        _capacitySolverRegistry = solvers;
        _options = options;
        _solverExecutor = solverExecutor ?? new InProcessCapacitySolverExecutor(solvers);
        _logOutbox = new CapacityAgentLogOutbox(serverUri, agentId, options.StateDirectory);
        _resultStore = new CapacityAgentResultStore(serverUri, agentId, options.StateDirectory);
        _jsonHistory = new CapacityAgentJsonHistory(serverUri, agentId, options.StateDirectory);
        Logger.Information("本地输入输出 JSON 目录：{HistoryDirectory}，保留最近 {RetentionLimit} 个任务", _jsonHistory.DirectoryPath, CapacityAgentJsonHistory.RetentionLimit);
        foreach (var jobId in _resultStore.LoadJobIds()) _pendingCompletions[jobId] = new(jobId);
        Logger.Information("本地待回传结果目录：{ResultDirectory}，已恢复 {ResultCount} 项结果", _resultStore.DirectoryPath, _pendingCompletions.Count);
        _httpClient = new HttpClient { BaseAddress = serverUri, Timeout = TimeSpan.FromSeconds(options.ConnectionTimeoutSeconds) };
    }

    /// <summary>统一负责连接、注册及状态监控；结果和日志由独立补传循环处理。</summary>
    public async Task RunAsync(CancellationToken cancellationToken)
    {
        _shutdownToken = cancellationToken;
        using var pumpStop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var logPump = PumpLogsAsync(pumpStop.Token);
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                try
                {
                    await RunConnectionAsync(cancellationToken);
                }
                catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
                {
                    Logger.Warning(exception, "CapacityAgent 连接、注册或状态上报失败：{Reason}", exception.Message);
                }

                cancellationToken.ThrowIfCancellationRequested();
                Logger.Information("将在 {RetrySeconds} 秒后重新连接 {ServerUri}", _options.ReconnectIntervalSeconds, _serverUri);
                await Task.Delay(TimeSpan.FromSeconds(_options.ReconnectIntervalSeconds), cancellationToken);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // Ctrl+C 或调用方取消时正常结束循环，运行中的任务使用同一个关闭信号。
        }
        finally
        {
            Volatile.Write(ref _registeredConnection, null);
            // 同一进程内需要等待取消生效，确保求解器退出后才结束代理。
            Task[] running;
            lock (_jobLock) running = _activeJobs.Values.Select(job => job.Completion).ToArray();
            await Task.WhenAll(running);
            pumpStop.Cancel();
            await logPump;
        }
    }

    /// <summary>每次恢复都创建新连接，隔离旧连接尚未结束的回调和调用。</summary>
    private async Task RunConnectionAsync(CancellationToken cancellationToken)
    {
        while (_connectionChanged.Wait(0)) { }
        using var startTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        await using var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(_serverUri, "hubs/capacity-agent"), options =>
                options.AccessTokenProvider = () => EnsureTokenAsync(startTimeout.Token))
            .Build();
        string? connectionId = null;
        var stopping = 0;
        connection.Closed += exception =>
        {
            if (!cancellationToken.IsCancellationRequested && Volatile.Read(ref stopping) == 0)
            {
                Logger.Warning(exception, "CapacityAgent 连接已断开：{ServerUri}，连接 ID {ConnectionId}，原因：{Reason}",
                    _serverUri, connectionId, exception?.Message ?? "服务端关闭了连接");
                Interlocked.CompareExchange(ref _registeredConnection, null, connection);
                _connectionChanged.Release();
            }
            return Task.CompletedTask;
        };
        connection.On<CapacitySolveCommand>("Solve", command => StartJobAsync(command, connection, cancellationToken));
        connection.On<string>("CancelJob", jobId =>
        {
            if (_activeJobs.TryGetValue(jobId, out var job)) job.Cancel();
            return Task.CompletedTask;
        });

        try
        {
            Logger.Information("正在连接 {ServerUri}", _serverUri);
            startTimeout.CancelAfter(TimeSpan.FromSeconds(_options.ConnectionTimeoutSeconds));
            try { await connection.StartAsync(startTimeout.Token); }
            catch (OperationCanceledException exception) when (startTimeout.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
            {
                throw new TimeoutException($"连接服务端超过 {_options.ConnectionTimeoutSeconds} 秒。", exception);
            }
            // 后续传输的令牌刷新仍响应退出，但不再受首次建连计时器影响。
            startTimeout.CancelAfter(Timeout.InfiniteTimeSpan);
            connectionId = connection.ConnectionId;
            await RegisterAsync(connection, cancellationToken);
            Logger.Information("CapacityAgent 已注册：{AgentName} ({AgentId})，连接 ID {ConnectionId}，运行中任务 {ActiveCount}，待确认结果 {PendingCount}",
                _agentName, _agentId, connectionId, _activeJobs.Count, _pendingCompletions.Count);

            while (ReferenceEquals(Volatile.Read(ref _registeredConnection), connection) && connection.State == HubConnectionState.Connected)
            {
                cancellationToken.ThrowIfCancellationRequested();
                await ReportStatusAsync(connection, cancellationToken);
                await _connectionChanged.WaitAsync(TimeSpan.FromSeconds(_options.StatusReportIntervalSeconds), cancellationToken);
            }
        }
        finally
        {
            // 主动关闭不再重复记录断线警告；真实断线的延迟通知仍应保留原因。
            if (connection.State != HubConnectionState.Disconnected) Interlocked.Exchange(ref stopping, 1);
            Interlocked.CompareExchange(ref _registeredConnection, null, connection);
        }
    }

    /// <summary>通信失败只使当前连接失效，旧连接的延迟回调不能影响新连接。</summary>
    private void RequestReconnect(HubConnection connection, Exception exception, string operation)
    {
        if (_shutdownToken.IsCancellationRequested ||
            !ReferenceEquals(Interlocked.CompareExchange(ref _registeredConnection, null, connection), connection)) return;
        Logger.Warning(exception, "{Operation}失败，准备重新连接：{Reason}", operation, exception.Message);
        _connectionChanged.Release();
    }

    /// <summary>所有 Hub 调用均有独立超时，并同时响应任务取消和代理退出。</summary>
    private async Task<T> InvokeAsync<T>(HubConnection connection, string method, object argument, CancellationToken cancellationToken = default)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _shutdownToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(_options.HubInvocationTimeoutSeconds));
        try { return await connection.InvokeCoreAsync<T>(method, [argument], timeout.Token); }
        catch (OperationCanceledException exception) when (timeout.IsCancellationRequested &&
            !cancellationToken.IsCancellationRequested && !_shutdownToken.IsCancellationRequested)
        {
            throw new TimeoutException($"调用 {method} 超过 {_options.HubInvocationTimeoutSeconds} 秒未收到服务端确认。", exception);
        }
    }

    private Task InvokeAsync(HubConnection connection, string method, object argument, CancellationToken cancellationToken = default) =>
        InvokeAsync<object?>(connection, method, argument, cancellationToken);

    /// <summary>检查重复任务和并发上限，通过后直接启动任务；满载时记录失败结果等待回传。</summary>
    private async Task StartJobAsync(CapacitySolveCommand command, HubConnection connection, CancellationToken shutdown)
    {
        ActiveJob? job;
        var duplicate = false;
        lock (_jobLock)
        {
            if (shutdown.IsCancellationRequested) return;
            duplicate = _activeJobs.ContainsKey(command.JobId) || _pendingCompletions.ContainsKey(command.JobId);
            if (duplicate) job = null;
            else if (_activeJobs.Count >= _options.MaxConcurrentJobs)
            {
                job = null;
                QueueCompletion(new CapacitySolveJobCompletion
                {
                    JobId = command.JobId,
                    Error = $"CapacityAgent 并发任务已达上限 {_options.MaxConcurrentJobs}。"
                }, command);
            }
            else
            {
                job = new ActiveJob(NormalizeTaskResources(command.Resources), shutdown);
                _activeJobs[command.JobId] = job;
            }
        }

        if (!duplicate) TryArchive(() => _jsonHistory.SaveInput(command), command.JobId);
        if (command.RequiresAcknowledgement)
        {
            try
            {
                var canExecute = await InvokeAsync<bool>(connection, "AcknowledgeJob", command.JobId, shutdown);
                if (!canExecute && job is not null) job.Cancel();
            }
            catch (Microsoft.AspNetCore.SignalR.HubException exception)
            {
                job?.Cancel();
                Logger.Warning(exception, "任务 {JobId} 的接收确认被 Service 拒绝，停止本次执行", command.JobId);
            }
            catch (Exception exception)
            {
                // 接收确认本身可能丢失，因此保留已接收的任务；
                // 重连后通过注册和进度上报再次确认。
                if (shutdown.IsCancellationRequested) job?.Cancel();
                else Logger.Warning(exception, "任务 {JobId} 接收确认暂未送达，将在重连后核对", command.JobId);
            }
        }
        if (duplicate) { _ = FlushCompletionsAsync(); return; }
        if (job is null)
        {
            Logger.Warning("拒绝任务 {JobId}：并发任务已满", command.JobId);
            _ = FlushCompletionsAsync();
        }
        else
        {
            _ = Task.Run(() => ProcessJobAsync(command, job));
        }
    }

    /// <summary>完成求解及持久化后，先解除输入和临时结果引用，再回收并回传。</summary>
    private async Task ProcessJobAsync(CapacitySolveCommand command, ActiveJob job)
    {
        try { await SolveAndQueueJobAsync(command, job); }
        finally
        {
            // 输入已由 JSON history 归档；此时所有求解回调均已结束。
            command.Input = default;
            try { CapacitySolverMemory.ReleaseUnusedMemory(); }
            finally
            {
                _activeJobs.TryRemove(command.JobId, out _);
                job.Dispose();
            }
        }
        await FlushCompletionsAsync();
        await TryReportStatusAsync(CancellationToken.None);
    }

    /// <summary>独立的任务作用域，返回后不再持有领域对象或完整结果。</summary>
    private async Task SolveAndQueueJobAsync(CapacitySolveCommand command, ActiveJob job)
    {
        using var jobContext = LogContext.PushProperty("JobId", command.JobId);
        var completion = new CapacitySolveJobCompletion { JobId = command.JobId };
        try
        {
            var solverOptions = _options.GetSolverOptions(command.ModelId);
            Logger.Information("开始求解，求解器 {SolverId}，CPU {CpuCoreCount} 核、内存 {MemoryLimitMb} MB，GapTolerance {GapTolerance:P2}",
                command.ModelId, job.Resources.CpuCoreCount, job.Resources.MemoryLimitBytes / (1024L * 1024L), solverOptions.GapTolerance);
            await TryReportStatusAsync(job.Token);
            RecordLog(command.JobId, $"开始求解：{command.ModelId}");
            var result = await _solverExecutor.SolveAsync(command,
                new CapacitySolverExecutionContext(command.JobId, job.Resources)
                {
                    GapTolerance = solverOptions.GapTolerance,
                    Log = line => RecordLog(command.JobId, line)
                },
                (percent, message) => ReportProgressAsync(command.JobId, percent, message, job.Token), job.Token);
            completion.Result = JsonSerializer.SerializeToElement(result, JsonOptions);
            completion.Success = true;
            Logger.Information("求解任务已完成");
        }
        catch (OperationCanceledException) when (job.Token.IsCancellationRequested)
        {
            completion.Cancelled = true;
            completion.Error = "求解任务已取消。";
            Logger.Warning("求解任务已取消");
        }
        catch (Exception exception)
        {
            completion.Error = exception.Message;
            Logger.Error(exception, "求解任务失败");
        }
        finally
        {
            // 先保存结果再移除运行标记，避免重复指令在任务状态切换时被再次接受。
            try { RecordLog(command.JobId, completion.Cancelled ? "求解任务已取消" : completion.Success ? "求解任务已完成" : "求解任务失败：" + completion.Error); }
            finally { QueueCompletion(completion, command); }
        }
    }

    private void RecordLog(string jobId, string text)
    {
        _logOutbox.Append(jobId, text);
        Logger.Information("任务 {JobId}：{SolverOutput}", jobId, text);
    }

    private async Task PumpLogsAsync(CancellationToken token)
    {
        try
        {
            while (!token.IsCancellationRequested)
            {
                await FlushCompletionsAsync();
                var backlog = await FlushLogsAsync();
                await Task.Delay(backlog ? 1 : 50, token);
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
    }

    private async Task<bool> FlushLogsAsync()
    {
        if (!await _logLock.WaitAsync(0)) return false;
        try
        {
            var connection = Volatile.Read(ref _registeredConnection);
            if (connection?.State != HubConnectionState.Connected) return false;
            var timer = Stopwatch.StartNew();
            // 每轮各任务发送一批，积压时连续补传；定期让出执行权以便回传结果。
            for (var round = 0; round < 32; round++)
            {
                var sent = false;
                foreach (var jobId in _logOutbox.JobIds)
                {
                    var batch = _logOutbox.ReadBatch(jobId);
                    if (batch.Entries.Count == 0) { ForgetDeliveredLogs(jobId); continue; }
                    try
                    {
                        var acknowledged = await InvokeAsync<long?>(connection, "AppendLogs", batch);
                        if (acknowledged == null) { _logOutbox.Forget(jobId); break; }
                        _logOutbox.Acknowledge(jobId, acknowledged.Value);
                        sent = true;
                        ForgetDeliveredLogs(jobId);
                    }
                    catch (OperationCanceledException) when (_shutdownToken.IsCancellationRequested) { return false; }
                    catch (Exception exception)
                    {
                        Logger.Warning(exception, "任务 {JobId} 日志尚未确认，保留队列等待重传", jobId);
                        if (exception is TimeoutException || connection.State != HubConnectionState.Connected)
                            RequestReconnect(connection, exception, "日志回传");
                        return false;
                    }
                }
                if (!sent || timer.ElapsedMilliseconds >= 200) break;
            }
            return _logOutbox.JobIds.Any(_logOutbox.HasPending);
        }
        finally { _logLock.Release(); }
    }

    private void ForgetDeliveredLogs(string jobId)
    {
        try
        {
            lock (_jobLock)
                if (!_activeJobs.ContainsKey(jobId) && !_pendingCompletions.ContainsKey(jobId) && !_logOutbox.HasPending(jobId))
                    _logOutbox.Forget(jobId);
        }
        catch (Exception exception) { Logger.Warning(exception, "任务 {JobId} 日志已送达，但本地队列清理失败，将重试", jobId); }
    }

    /// <summary>通过当前已注册连接回传进度，临时通信故障只记录日志，求解继续执行。</summary>
    private async Task ReportProgressAsync(string jobId, int percent, string message, CancellationToken cancellationToken)
    {
        Logger.Information("任务 {JobId} 进度 {Percent}%：{ProgressMessage}", jobId, percent, message);
        try
        {
            var connection = Volatile.Read(ref _registeredConnection);
            if (connection is null) return;
            await InvokeAsync(connection, "ReportProgress", new CapacitySolveJobProgress
            {
                JobId = jobId,
                Percent = percent,
                Message = message
            }, cancellationToken);
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            Logger.Warning(exception, "进度回传暂时失败，将继续求解");
        }
    }

    /// <summary>
    /// 向服务端注册代理身份、求解器、未完成任务、资源状态和访问策略，成功后允许补传循环发送结果。
    /// </summary>
    private async Task RegisterAsync(HubConnection connection, CancellationToken cancellationToken)
    {
        await InvokeAsync(connection,
            "RegisterAgent",
            new CapacityAgentRegistration
            {
                AgentId = _agentId,
                Name = _agentName,
                Models = _capacitySolverRegistry.Descriptors.ToList(),
                ActiveJobIds = _activeJobs.Keys.Concat(_pendingCompletions.Keys).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(id => id, StringComparer.Ordinal).ToList(),
                Resources = _resources.CreateStatus(_options, _activeJobs.Values.Select(job => job.Resources)),
                AccessPolicy = CreateAccessPolicy()
            },
            cancellationToken);
        if (connection.State != HubConnectionState.Connected) throw new IOException("注册完成前连接已断开。");
        Volatile.Write(ref _registeredConnection, connection);
    }

    /// <summary>
    /// 生成供服务端使用的共享访问策略；仅管理员可启用所有用户访问或配置白名单。
    /// </summary>
    private CapacityAgentAccessPolicy CreateAccessPolicy()
    {
        if (!_isAdministrator)
        {
            return new CapacityAgentAccessPolicy();
        }

        return new CapacityAgentAccessPolicy
        {
            AllowAllUsers = _options.AllowAllUsers,
            AllowedUsers = _options.AllowedUsers.ToList()
        };
    }

    /// <summary>
    /// 任务侧尽力上报状态；失败时通知连接循环恢复，求解任务继续运行。
    /// </summary>
    private async Task TryReportStatusAsync(CancellationToken cancellationToken)
    {
        var connection = Volatile.Read(ref _registeredConnection);
        if (connection is null) return;
        try
        {
            await ReportStatusAsync(connection, cancellationToken);
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            RequestReconnect(connection, exception, "资源状态上报");
        }
    }

    /// <summary>连接监控使用严格上报；异常交给唯一的连接循环，关闭旧连接后重新注册。</summary>
    private Task ReportStatusAsync(HubConnection connection, CancellationToken cancellationToken) =>
        InvokeAsync(connection, "ReportStatus", _resources.CreateStatus(_options, _activeJobs.Values.Select(job => job.Resources)), cancellationToken);

    /// <summary>
    /// 以代理配置补齐未指定的任务资源，并限制请求上限，保证至少一个 CPU 核和 256 MiB 内存。
    /// </summary>
    private CapacityTaskResourceLimits NormalizeTaskResources(CapacityTaskResourceLimits? requested)
    {
        var cpuCoreCount = requested?.CpuCoreCount > 0
            ? Math.Min(requested.CpuCoreCount, _options.CpuCoresPerJob)
            : _options.CpuCoresPerJob;
        var memoryLimitBytes = requested?.MemoryLimitBytes > 0
            ? Math.Min(requested.MemoryLimitBytes, _options.MemoryLimitBytesPerJob)
            : _options.MemoryLimitBytesPerJob;
        return new CapacityTaskResourceLimits
        {
            CpuCoreCount = Math.Max(1, cpuCoreCount),
            MemoryLimitBytes = Math.Max(256L * 1024L * 1024L, memoryLimitBytes)
        };
    }

    /// <summary>
    /// 结果先原子落盘，再加入待回传缓存；落盘异常会记录并在补传前重试。
    /// </summary>
    private void QueueCompletion(CapacitySolveJobCompletion completion, CapacitySolveCommand command)
    {
        completion.FinalLogSequence ??= _logOutbox.LastSequence(completion.JobId);
        var persisted = false;
        try { _resultStore.Save(completion); persisted = true; }
        catch (Exception exception)
        {
            Logger.Error(exception, "任务 {JobId} 结果落盘失败，暂保留在内存并重试；请检查 {ResultDirectory}", completion.JobId, _resultStore.DirectoryPath);
        }
        _pendingCompletions[completion.JobId] = new(completion.JobId, persisted ? null : completion);
        TryArchive(() => _jsonHistory.SaveOutput(command, completion), completion.JobId);
    }

    private void TryArchive(Action save, string jobId)
    {
        try { save(); }
        catch (Exception exception) { Logger.Warning(exception, "任务 {JobId} 的 JSON 归档失败，请检查 {HistoryDirectory}", jobId, _jsonHistory.DirectoryPath); }
    }

    /// <summary>先确保结果落盘，再等待服务端确认，成功后删除文件和缓存。</summary>
    private async Task FlushCompletionsAsync()
    {
        if (!await _completionLock.WaitAsync(0)) return;
        var attempted = false;
        try
        {
            var connection = Volatile.Read(ref _registeredConnection);
            if (connection?.State != HubConnectionState.Connected) return;
            foreach (var pending in _pendingCompletions.Values)
            {
                try
                {
                    attempted = true;
                    await SendPendingCompletionAsync(connection, pending);
                }
                catch (OperationCanceledException) when (_shutdownToken.IsCancellationRequested) { return; }
                catch (Exception exception)
                {
                    Logger.Warning(exception, "任务 {JobId} 结果尚未确认，将在连接恢复后继续回传", pending.JobId);
                    if (exception is TimeoutException || connection.State != HubConnectionState.Connected)
                        RequestReconnect(connection, exception, "结果回传");
                    break;
                }
            }
        }
        finally
        {
            // 发送作用域已退出，断线时也不把本轮读出的完整 JSON 留在堆中等待下次重试。
            try { if (attempted) CapacitySolverMemory.ReleaseUnusedMemory(); }
            finally { _completionLock.Release(); }
        }
    }

    private async Task SendPendingCompletionAsync(HubConnection connection, CapacityAgentPendingResult pending)
    {
        var completion = pending.Read(_resultStore);
        completion.FinalLogSequence ??= _logOutbox.LastSequence(pending.JobId);
        await InvokeAsync(connection, "CompleteJob", completion);
        _resultStore.Delete(pending.JobId);
        _pendingCompletions.TryRemove(pending.JobId, out _);
        ForgetDeliveredLogs(pending.JobId);
    }

    /// <summary>
    /// 复用有效期超过两分钟的令牌，否则串行执行身份验证并更新令牌、到期时间及用户角色。
    /// </summary>
    private async Task<string?> EnsureTokenAsync(CancellationToken cancellationToken)
    {
        if (!string.IsNullOrWhiteSpace(_accessToken) &&
            _accessTokenExpiresAt > DateTimeOffset.UtcNow.AddMinutes(2))
        {
            return _accessToken;
        }

        await _tokenLock.WaitAsync(cancellationToken);
        try
        {
            if (!string.IsNullOrWhiteSpace(_accessToken) &&
                _accessTokenExpiresAt > DateTimeOffset.UtcNow.AddMinutes(2))
            {
                return _accessToken;
            }

            using var response = await _httpClient.PostAsJsonAsync(
                "api/capacity-agents/authenticate",
                new CapacityAgentAuthenticationRequest
                {
                    Username = _username,
                    Password = _passwordHash
                },
                JsonOptions,
                cancellationToken);
            var content = await response.Content.ReadAsStringAsync(cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                throw new InvalidOperationException(
                    $"身份验证失败 ({(int)response.StatusCode})：{ReadErrorMessage(content)}");
            }

            var authentication = JsonSerializer.Deserialize<CapacityAgentAuthenticationResponse>(content, JsonOptions)
                ?? throw new InvalidOperationException("身份验证响应格式不正确。");
            _accessToken = authentication.Token;
            _accessTokenExpiresAt = DateTimeOffset.UtcNow.AddSeconds(Math.Max(60, authentication.ExpiresIn));
            _authenticatedUsername = authentication.Username;
            _isAdministrator = authentication.IsAdministrator;
            Logger.Information(
                "身份验证成功：{AuthenticatedUsername}（{Role}），访问令牌将在 {ExpiresAt} 到期",
                _authenticatedUsername,
                _isAdministrator ? "管理员" : "普通用户",
                _accessTokenExpiresAt);
            if (!_accessPolicyLogged)
            {
                LogEffectiveAccessPolicy();
                _accessPolicyLogged = true;
            }
            return _accessToken;
        }
        finally
        {
            _tokenLock.Release();
        }
    }

    /// <summary>
    /// 优先从 JSON 响应的 message 字段提取错误信息；不存在该字段或 JSON 无效时返回原始内容。
    /// </summary>
    private static string ReadErrorMessage(string content)
    {
        try
        {
            using var document = JsonDocument.Parse(content);
            return document.RootElement.TryGetProperty("message", out var message)
                ? message.GetString() ?? content
                : content;
        }
        catch (JsonException)
        {
            return content;
        }
    }

    /// <summary>
    /// 根据认证角色和配置记录实际生效的访问策略，并提示普通用户的共享配置被忽略。
    /// </summary>
    private void LogEffectiveAccessPolicy()
    {
        if (!_isAdministrator)
        {
            if (_options.AllowAllUsers || _options.AllowedUsers.Count > 0)
            {
                Logger.Warning("普通用户启动的 CapacityAgent 不能授权其他用户；配置的 allowAllUsers/allowedUsers 已忽略");
            }

            Logger.Information("CapacityAgent 访问策略：仅允许所有者 {OwnerUsername}", _authenticatedUsername);
            return;
        }

        if (_options.AllowAllUsers)
        {
            Logger.Information("CapacityAgent 访问策略：允许所有已登录用户使用");
        }
        else if (_options.AllowedUsers.Count > 0)
        {
            Logger.Information(
                "CapacityAgent 访问策略：允许所有者和白名单用户 {AllowedUsers}",
                _options.AllowedUsers);
        }
        else
        {
            Logger.Information("CapacityAgent 访问策略：未配置白名单，仅允许所有者 {OwnerUsername}", _authenticatedUsername);
        }
    }

    /// <summary>
    /// 运行中任务的资源配额和取消信号；任务标识由外层字典保存。
    /// </summary>
    private sealed class ActiveJob : IDisposable
    {
        /// <summary>
        /// 运行中任务的取消令牌源，与代理关闭令牌关联，并允许对单个任务发出取消请求。
        /// </summary>
        private readonly CancellationTokenSource _cancellation;
        /// <summary>
        /// 任务取消令牌源是否已进入释放状态，默认关闭，在实例锁内更新并用于阻止释放后的取消操作。
        /// </summary>
        private bool _disposed;
        /// <summary>任务清理完成信号，代理退出时等待所有任务释放求解器。</summary>
        private readonly TaskCompletionSource _completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        /// <summary>表示求解器已完成执行及清理的任务。</summary>
        public Task Completion => _completion.Task;
        /// <summary>
        /// 经代理配置限制后的实际任务资源配额，包含 CPU 核数与内存字节数上限。
        /// </summary>
        public CapacityTaskResourceLimits Resources { get; }
        /// <summary>
        /// 任务执行使用的取消令牌；任务单独取消或代理关闭时均会触发。
        /// </summary>
        public CancellationToken Token => _cancellation.Token;
        /// <summary>
        /// 保存任务资源配额，并创建随代理关闭而取消的任务令牌源。
        /// </summary>
        public ActiveJob(CapacityTaskResourceLimits resources, CancellationToken shutdown)
        {
            Resources = resources;
            _cancellation = CancellationTokenSource.CreateLinkedTokenSource(shutdown);
        }
        /// <summary>
        /// 在锁保护下请求取消尚未释放的任务，避免与令牌源释放发生竞争。
        /// </summary>
        public void Cancel() { lock (this) { if (!_disposed) _cancellation.Cancel(); } }
        /// <summary>
        /// 在锁保护下标记任务已释放并释放其取消令牌源。
        /// </summary>
        public void Dispose()
        {
            lock (this)
            {
                _disposed = true;
                _cancellation.Dispose();
                _completion.TrySetResult();
            }
        }
    }
}
