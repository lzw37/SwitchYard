using Microsoft.OpenApi.Models;
using Swashbuckle.AspNetCore.SwaggerGen;
using SwitchYard.Service.Controllers;
using SwitchYard.Service.Models;

namespace SwitchYard.Service.Services;

internal sealed class ProcessAgentGenerateResponseFilter : IOperationFilter
{
    public void Apply(OpenApiOperation operation, OperationFilterContext context)
    {
        if (context.MethodInfo.DeclaringType != typeof(OperationProcessController) ||
            context.MethodInfo.Name != nameof(OperationProcessController.GenerateDraft) ||
            !operation.Responses.TryGetValue("200", out var response)) return;

        var single = context.SchemaGenerator.GenerateSchema(typeof(ProcessAgentDraftResult), context.SchemaRepository);
        var batch = context.SchemaGenerator.GenerateSchema(typeof(ProcessAgentBatchResult), context.SchemaRepository);
        foreach (var media in response.Content.Values)
            media.Schema = new OpenApiSchema {
                Description = "allowMultiple=true returns ProcessAgentBatchResult. Otherwise the response is ProcessAgentDraftResult.",
                AnyOf = [single, batch]
            };
        response.Content[ProcessAgentProgressStream.MediaType] = new OpenApiMediaType { Schema = new OpenApiSchema {
            Type = "string", Description = "Newline-delimited JSON. Progress frames are followed by one result or error frame."
        } };
    }
}
