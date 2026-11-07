using Microsoft.AspNetCore.SignalR;

namespace SwitchYard.Service.Hubs;

/// <summary>Shared by the production Hub registration and the Agent interoperability host.</summary>
public static class CapacityAgentHubConfiguration
{
    public const long MaximumReceiveMessageSize = 80L * 1024 * 1024;

    public static void Configure(HubOptions options)
    {
        // CompleteJob carries the whole result; the default 32 KiB is too small.
        options.MaximumReceiveMessageSize = MaximumReceiveMessageSize;
    }
}
