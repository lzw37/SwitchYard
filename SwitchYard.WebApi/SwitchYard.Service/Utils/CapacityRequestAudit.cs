using System.Diagnostics;
using System.Reflection;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Serilog.Context;
using SwitchYard.Capacity;
using SwitchYard.Service.Controllers;
using SwitchYard.Service.Models;
using SwitchYard.Service.Services;

namespace SwitchYard.Service.Utils;

[AttributeUsage(AttributeTargets.Class)]
internal sealed class CapacityAuditedAttribute : ActionFilterAttribute
{
    // Capture bound project IDs even when ApiController returns an automatic validation error.
    public CapacityAuditedAttribute() => Order = int.MinValue;

    public override void OnActionExecuting(ActionExecutingContext context)
    {
        var scope = context.HttpContext.Features.Get<CapacityAudit.Scope>();
        if (scope is null) return;

        var action = (ControllerActionDescriptor)context.ActionDescriptor;
        var projectParameter = CapacityRequestAuditMiddleware.ProjectParameter(action);
        if (context.ActionArguments.TryGetValue(projectParameter, out var value) &&
            value is string id && !string.IsNullOrWhiteSpace(id))
        {
            scope.ProjectId = id;
            return;
        }

        // Resolve identifiers from MVC-bound DTOs without reading request content again.
        scope.ProjectId = action.Parameters
            .Where(parameter => parameter.BindingInfo?.BindingSource != BindingSource.Services)
            .Select(parameter => context.ActionArguments.TryGetValue(parameter.Name, out var argument)
                ? GetProjectId(argument)
                : null)
            .FirstOrDefault(id => !string.IsNullOrWhiteSpace(id)) ?? scope.ProjectId;
    }

    private static string? GetProjectId(object? value) => value switch
    {
        CapacityInstance project => project.ID,
        CapacityController.CopyCapacityInstanceRequest copy => copy.SourceInstanceID,
        ProcessFeasibilityRequest feasibility => feasibility.Template?.InstanceID,
        CapacitySolveJobRequest solve when string.IsNullOrWhiteSpace(solve.InstanceId) =>
            CapacitySolveJobService.InputField(solve.Input, "instanceId"),
        _ => value?.GetType()
            .GetProperty("InstanceId", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase)
            ?.GetValue(value) as string
    };
}

internal sealed class CapacityRequestAuditMiddleware(RequestDelegate next, ILogger<CapacityRequestAuditMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext http)
    {
        var endpoint = http.GetEndpoint();
        var action = endpoint?.Metadata.GetMetadata<ControllerActionDescriptor>();
        if (action is null || endpoint?.Metadata.GetMetadata<CapacityAuditedAttribute>() is null)
        {
            await next(http);
            return;
        }

        var request = http.Request;
        var scope = new CapacityAudit.Scope(
            http.User.Identity?.Name,
            ReadProjectParameter(request, action),
            $"{action.ControllerName}.{action.ActionName}");
        http.Features.Set(scope);
        using var logContext = LogContext.Push(scope);
        var started = Stopwatch.GetTimestamp();
        try
        {
            await next(http);
            var status = scope.StreamStatusCode ?? http.Response.StatusCode;
            if (http.RequestAborted.IsCancellationRequested && status < 400) status = 499;
            if (status >= 400 || IsKeyOperation(action, request.Method))
                LogResult(request.Method, status, started);
        }
        catch (Exception exception)
        {
            var status = exception switch
            {
                OperationCanceledException when http.RequestAborted.IsCancellationRequested => 499,
                BadHttpRequestException badRequest => badRequest.StatusCode,
                _ => StatusCodes.Status500InternalServerError
            };
            LogResult(request.Method, status, started, status >= 500 ? exception : null);
            throw;
        }
        finally
        {
            http.Features.Set<CapacityAudit.Scope>(null);
        }
    }

    internal static string ProjectParameter(ControllerActionDescriptor action) =>
        action.ControllerTypeInfo.AsType() == typeof(CapacityController) &&
        action.ActionName == nameof(CapacityController.DeleteInstance) ? "id" : "instanceId";

    private static string? ReadProjectParameter(HttpRequest request, ControllerActionDescriptor action)
    {
        var name = ProjectParameter(action);
        if (!action.Parameters.Any(parameter => parameter.ParameterType == typeof(string) &&
                                               string.Equals(parameter.Name, name, StringComparison.OrdinalIgnoreCase)))
            return null;
        return request.RouteValues[name] as string ?? request.Query[name].FirstOrDefault();
    }

    private static bool IsKeyOperation(ControllerActionDescriptor action, string method) =>
        action.ControllerTypeInfo.AsType() == typeof(CapacityController) &&
        action.ActionName == nameof(CapacityController.ExportProject) ||
        !HttpMethods.IsGet(method) && !HttpMethods.IsHead(method) &&
        !action.ActionName.StartsWith("Get", StringComparison.Ordinal);

    private void LogResult(string method, int status, long started, Exception? exception = null)
    {
        var level = status >= 500 ? LogLevel.Error : status >= 400 ? LogLevel.Warning : LogLevel.Information;
        logger.Log(level, exception, "Capacity {HttpMethod} operation finished with status {StatusCode} in {ElapsedMs:0.0} ms.",
            method, status, Stopwatch.GetElapsedTime(started).TotalMilliseconds);
    }
}
