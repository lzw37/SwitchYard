using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using SwitchYard.Capacity;
using SwitchYard.Service.Models;
using SwitchYard.Service.Services;

namespace SwitchYard.Service.Controllers;

public partial class OperationPlanController
{
    private ConflictObjectResult ProcessGenerationRevisionConflict() => Conflict(new {
        message = "作业过程已被修改或删除，请刷新并重新选择已保存版本。"
    });

    private IActionResult? AuthorizeProcessGenerationScope(DBConnector db, ProcessScope scope)
    {
        var instance = db.Query<CapacityInstance>("SELECT * FROM capacityinstance WHERE ID = @InstanceID", scope)?.FirstOrDefault();
        if (instance is null) return NotFound(new { message = "能力分析实例不存在。" });
        var username = User.Identity?.Name;
        if (string.IsNullOrWhiteSpace(username)) return Unauthorized(new { message = "登录用户信息无效。" });
        var admin = string.Equals(username, "Admin", StringComparison.OrdinalIgnoreCase) ||
            User.Claims.Any(c => c.Type == ClaimTypes.Role && string.Equals(c.Value, "Admin", StringComparison.OrdinalIgnoreCase));
        if (!CapacityProjectAccess.CanReadWrite(db, scope.InstanceID, username, admin))
            return StatusCode(403, new { message = "无权访问此能力分析实例。" });
        if ((db.Query<int>("SELECT COUNT(1) FROM stationscheme WHERE InstanceID = @InstanceID AND ID = @StationSchemeID", scope)?.FirstOrDefault() ?? 0) == 0)
            return NotFound(new { message = "当前实例下不存在此站场方案。" });
        if (!OperationPlanExists(db, scope.InstanceID, scope.StationSchemeID, scope.OperationPlanID))
            return NotFound(new { message = "当前站场方案下不存在此作业计划。" });
        return null;
    }
}
