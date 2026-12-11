using Serilog.Context;
using Serilog.Core;
using Serilog.Events;

namespace SwitchYard.Service.Utils;

internal static class CapacityAudit
{
    public const string NoProject = "-";
    public const string SystemUser = "system";
    public const string AnonymousUser = "anonymous";
    public const string LogMessageTemplate = "{CapacityAuditPrefix:l}{Message:lj}{NewLine}{Exception}";

    public static IDisposable Begin(string? username, string? projectId, string operation) =>
        LogContext.Push(new Scope(string.IsNullOrWhiteSpace(username) ? SystemUser : username, projectId, operation));

    public static void SetProjectId(HttpContext? http, string? projectId)
    {
        if (http?.Features.Get<Scope>() is { } scope && !string.IsNullOrWhiteSpace(projectId))
            scope.ProjectId = projectId;
    }

    public static void SetUsername(HttpContext? http, string username)
    {
        if (http?.Features.Get<Scope>() is { } scope)
            scope.Username = username;
    }

    public static string NormalizeIdentifier(string? value, string fallback)
    {
        if (string.IsNullOrWhiteSpace(value)) return fallback;
        var trimmed = value.Trim();
        var chars = trimmed.AsSpan(0, Math.Min(trimmed.Length, 160));
        return string.Create(chars.Length, chars, static (output, input) =>
        {
            for (var i = 0; i < input.Length; i++)
                output[i] = char.IsControl(input[i]) || input[i] is '\u2028' or '\u2029' ? ' ' : input[i];
        });
    }

    internal sealed class Scope(string? username, string? projectId, string operation) : ILogEventEnricher
    {
        public string? Username { get; set; } = username;
        public string? ProjectId { get; set; } = projectId;
        public int? StreamStatusCode { get; set; }

        public void Enrich(LogEvent logEvent, ILogEventPropertyFactory properties)
        {
            logEvent.AddPropertyIfAbsent(properties.CreateProperty("Username", NormalizeIdentifier(Username, AnonymousUser)));
            logEvent.AddPropertyIfAbsent(properties.CreateProperty("ProjectId", NormalizeIdentifier(ProjectId, NoProject)));
            logEvent.AddPropertyIfAbsent(properties.CreateProperty("Operation", operation));
            var fields = logEvent.Properties;
            logEvent.AddPropertyIfAbsent(properties.CreateProperty("CapacityAuditPrefix",
                $"[Username={fields["Username"]:l} ProjectId={fields["ProjectId"]:l} Operation={fields["Operation"]:l}] "));
        }
    }
}
