using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using SwitchYard.Service.Models;
using SwitchYard.Service.Utils;

namespace SwitchYard.Service.Services;

internal sealed record ProcessAgentProgress(string Stage, int? Attempt = null, int? ItemIndex = null,
    int? ItemCount = null, string? ProcessName = null, int? OutputChars = null, string? OutputPreview = null,
    int? MemoryCount = null, bool? Accepted = null, ProcessAgentRetry? Retry = null,
    int? RequestNumber = null, string? ReasoningDelta = null, ProcessAgentDraftResult? Draft = null,
    string? FeasibilityStatus = null);

internal sealed class ProcessAgentProgressStream(HttpResponse response, CancellationToken cancellation, bool reasoning, bool previews)
{
    public bool IncludeReasoning { get; } = reasoning;
    public bool IncludePreviews { get; } = previews;
    internal const string MediaType = "application/x-ndjson";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) {
        NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals
    };
    private static readonly JsonSerializerOptions ProgressJson = new(Json) { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
    private readonly SemaphoreSlim writeLock = new(1);
    private ProcessAgentProgress? bufferedOutput;
    private long lastOutput;

    // Model callbacks are sequential. Coalesce token bursts, then flush the exact final count at the next stage.
    public async Task ReportAsync(ProcessAgentProgress progress)
    {
        if (progress.Stage == "output")
        {
            if (lastOutput != 0 && Stopwatch.GetElapsedTime(lastOutput) < TimeSpan.FromMilliseconds(250))
            {
                bufferedOutput = progress;
                return;
            }
            bufferedOutput = null;
            lastOutput = Stopwatch.GetTimestamp();
        }
        else await FlushOutputAsync();
        await WriteAsync(new { type = "progress", progress }, ProgressJson);
    }

    private async Task FlushOutputAsync()
    {
        if (bufferedOutput != null)
            await WriteAsync(new { type = "progress", progress = bufferedOutput }, ProgressJson);
        bufferedOutput = null;
        lastOutput = 0;
    }

    public static async Task<IActionResult> RunAsync(HttpContext http, bool reasoning, bool previews,
        Func<ProcessAgentProgressStream, CancellationToken, Task<IActionResult>> generate)
    {
        http.Response.ContentType = MediaType + "; charset=utf-8";
        http.Response.Headers.CacheControl = "no-store, no-transform";
        http.Response.Headers["X-Accel-Buffering"] = "no";
        http.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
        using var work = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted);
        using var stopHeartbeat = CancellationTokenSource.CreateLinkedTokenSource(work.Token);
        var stream = new ProcessAgentProgressStream(http.Response, work.Token, reasoning, previews);
        var heartbeat = stream.KeepAliveAsync(stopHeartbeat.Token, work);
        try
        {
            var result = await generate(stream, work.Token);
            stopHeartbeat.Cancel();
            await heartbeat;
            work.Token.ThrowIfCancellationRequested();
            await stream.FlushOutputAsync();
            if (result is OkObjectResult success)
                await stream.WriteAsync(new { type = "result", result = success.Value }, Json);
            else
            {
                var status = (result as ObjectResult)?.StatusCode ?? (result as StatusCodeResult)?.StatusCode ?? 500;
                SetAuditStatus(status);
                var details = JsonSerializer.SerializeToElement((result as ObjectResult)?.Value, Json);
                var message = details.ValueKind == JsonValueKind.Object && details.TryGetProperty("message", out var value)
                    ? value.GetString() : null;
                await stream.WriteAsync(new { type = "error", status, message = message ?? "编排请求未完成，请重试。" }, Json);
            }
        }
        catch (OperationCanceledException) when (work.IsCancellationRequested) { SetAuditStatus(499); }
        catch (IOException) { work.Cancel(); SetAuditStatus(499); }
        finally
        {
            stopHeartbeat.Cancel();
            await heartbeat;
            stream.writeLock.Dispose();
        }
        return new EmptyResult();

        void SetAuditStatus(int status)
        {
            if (http.Features.Get<CapacityAudit.Scope>() is { } audit)
                audit.StreamStatusCode = status;
        }
    }

    private async Task KeepAliveAsync(CancellationToken stop, CancellationTokenSource work)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10));
        try
        {
            while (await timer.WaitForNextTickAsync(stop))
                await WriteAsync(new { type = "progress", progress = new { stage = "waiting" } }, ProgressJson);
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        catch (IOException) { work.Cancel(); }
    }

    private async Task WriteAsync<T>(T frame, JsonSerializerOptions options)
    {
        var line = JsonSerializer.Serialize(frame, options) + "\n";
        await writeLock.WaitAsync(cancellation);
        try
        {
            await response.WriteAsync(line, cancellation);
            await response.Body.FlushAsync(cancellation);
        }
        finally { writeLock.Release(); }
    }
}
