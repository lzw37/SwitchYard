using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

/// <summary>A provider reads one authorized station snapshot and proposes a v1 intent.
/// The host owns compilation, feasibility checks, draft adoption and persistence.
/// The v1 feedback argument is retained for source compatibility. The host supplies an empty list.</summary>
public interface IOperationProcessAgent
{
    string Id { get; }
    Task<ProcessAgentIntent> GenerateAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, CancellationToken token);

    /// <summary>Reports the cumulative length and recent text of public output as it arrives. Zero signals the first upstream delta.</summary>
    Task<ProcessAgentIntent> GenerateWithProgressAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, Func<int, string, Task> onOutput, CancellationToken token) =>
        GenerateAsync(context, description, answers, feedback, token);

    /// <summary>Optionally reports reasoning text explicitly returned by the provider on a separate channel.</summary>
    Task<ProcessAgentIntent> GenerateWithProgressAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, Func<int, string, Task> onOutput,
        Func<string, Task>? onReasoning, CancellationToken token) =>
        GenerateWithProgressAsync(context, description, answers, feedback, onOutput, token);

    /// <summary>Providers can interpret a whole request as several independent processes in one call.</summary>
    async Task<IReadOnlyList<ProcessAgentBatchItem>> GenerateBatchAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, CancellationToken token)
    {
        var intent = await GenerateAsync(context, description, answers, feedback, token);
        return [new() { SourceTexts = [description, .. answers], Intent = intent }];
    }

    Task<IReadOnlyList<ProcessAgentBatchItem>> GenerateBatchWithProgressAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, Func<int, string, Task> onOutput, CancellationToken token) =>
        GenerateBatchAsync(context, description, answers, feedback, token);

    /// <summary>Optionally streams provider-supplied reasoning and complete, one-based draft candidates before final batch validation.</summary>
    Task<IReadOnlyList<ProcessAgentBatchItem>> GenerateBatchWithProgressAsync(ProcessAgentContext context, string description,
        IReadOnlyList<string> answers, IReadOnlyList<string> feedback, Func<int, string, Task> onOutput,
        Func<string, Task>? onReasoning, Func<int, ProcessAgentBatchItem, Task>? onItem, CancellationToken token) =>
        GenerateBatchWithProgressAsync(context, description, answers, feedback, onOutput, token);
}

public sealed class ProcessAgentUnavailableException(int statusCode, string message) : Exception(message)
{
    public int StatusCode { get; } = statusCode;
}

/// <summary>A provider output diagnostic for the current generation receipt.</summary>
public sealed class ProcessAgentOutputException(string message, string? rawOutput) : Exception(message)
{
    public ProcessAgentOutputException(string message) : this(message, null) { }

    public string? RawOutput { get; } = rawOutput;
}
