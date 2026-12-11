using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using System.Text.Json;
using SwitchYard.Capacity;
using SwitchYard.Service.Models;
using SwitchYard.Service.Services;
using SwitchYard.Service.Utils;

namespace SwitchYard.Service.Controllers;

[ApiController]
[CapacityAudited]
[Route("api/capacity-agents")]
public sealed class CapacityAgentsController : ControllerBase
{
    private readonly UserService _users;
    private readonly JwtTokenService _tokens;
    private readonly CapacityAgentRegistry _agents;
    private readonly CapacitySolveJobService _jobs;
    private readonly StationCapacityInputBuilder _inputBuilder;
    private readonly CapacitySolvePresetService _presets;
    private readonly ILogger<CapacityAgentsController> _logger;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public CapacityAgentsController(
        UserService users,
        JwtTokenService tokens,
        CapacityAgentRegistry agents,
        CapacitySolveJobService jobs,
        StationCapacityInputBuilder inputBuilder,
        CapacitySolvePresetService presets,
        ILogger<CapacityAgentsController> logger)
    {
        _users = users;
        _tokens = tokens;
        _agents = agents;
        _jobs = jobs;
        _inputBuilder = inputBuilder;
        _presets = presets;
        _logger = logger;
    }

    [AllowAnonymous]
    [EnableRateLimiting("auth")]
    [HttpPost("authenticate")]
    public IActionResult Authenticate([FromBody] CapacityAgentAuthenticationRequest request)
    {
        var user = _users.ValidateUser(request.Username?.Trim() ?? string.Empty, request.Password ?? string.Empty);
        if (user == null || user.MustChangePassword == 1)
        {
            _logger.LogWarning(
                "CapacityAgent authentication failed for account {AttemptedUsername} from {ClientIp}.",
                CapacityAudit.NormalizeIdentifier(request.Username, CapacityAudit.AnonymousUser),
                HttpContext.Connection.RemoteIpAddress);
            return Unauthorized(new { message = "用户名或密码错误，账号未激活，或账号需要先修改密码。" });
        }

        CapacityAudit.SetUsername(HttpContext, user.Name);
        return Ok(new CapacityAgentAuthenticationResponse
        {
            Token = _tokens.GenerateCapacityAgentToken(user),
            ExpiresIn = _tokens.GetCapacityAgentExpirationSeconds(),
            Username = user.Name,
            IsAdministrator = string.Equals(user.Name, "Admin", StringComparison.OrdinalIgnoreCase) ||
                              string.Equals(user.Role, "Admin", StringComparison.OrdinalIgnoreCase)
        });
    }

    [Authorize]
    [HttpGet]
    public IActionResult GetAgents()
    {
        var username = User.Identity?.Name;
        return string.IsNullOrWhiteSpace(username)
            ? Unauthorized()
            : Ok(_agents.GetAgents(username));
    }

    [Authorize]
    [HttpGet("presets")]
    public IActionResult GetPresets()
    {
        var username = User.Identity?.Name;
        return string.IsNullOrWhiteSpace(username)
            ? Unauthorized()
            : Ok(_presets.GetAll(username));
    }

    [Authorize]
    [HttpPost("presets")]
    public IActionResult CreatePreset([FromBody] CapacitySolvePresetSaveRequest request)
    {
        return SavePreset(request, null);
    }

    [Authorize]
    [HttpPut("presets/{presetId}")]
    public IActionResult UpdatePreset(string presetId, [FromBody] CapacitySolvePresetSaveRequest request)
    {
        return SavePreset(request, presetId);
    }

    [Authorize]
    [HttpDelete("presets/{presetId}")]
    public IActionResult DeletePreset(string presetId)
    {
        var username = User.Identity?.Name;
        if (string.IsNullOrWhiteSpace(username))
        {
            return Unauthorized();
        }

        return _presets.Delete(presetId, username) ? NoContent() : NotFound();
    }

    [Authorize]
    [HttpPost("preview-input")]
    public IActionResult PreviewInput([FromBody] StationCapacityInputRequest request)
    {
        var validation = ValidateInputScope(request);
        if (validation != null)
        {
            return validation;
        }

        try
        {
            var input = _inputBuilder.Build(request);
            if (input.Routes.Count == 0)
            {
                return BadRequest(new { message = "所选站场方案没有可用于求解的进路。" });
            }

            if (input.Trains.Count == 0 || input.Trains.All(train => train.Movements.Count == 0))
            {
                return BadRequest(new { message = "所选作业计划没有可用于求解的列车作业。" });
            }

            return Ok(input);
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "Failed to build station capacity input.");
            return StatusCode(500, new { message = "生成求解输入失败。", detail = GetExceptionDetail(exception) });
        }
    }

    [Authorize]
    [HttpPost("jobs/drafts")]
    public IActionResult CreateDraft([FromBody] CapacitySolveDraftRequest request)
    {
        var username = User.Identity?.Name;
        if (string.IsNullOrWhiteSpace(username)) return Unauthorized();
        var (job, error) = _jobs.CreateDraft(request, username, IsAdmin());
        return job == null ? BadRequest(new { message = error }) : CreatedAtAction(nameof(GetJob), new { jobId = job.JobId }, job);
    }

    [Authorize]
    [HttpPut("jobs/{jobId}/draft")]
    public IActionResult UpdateDraft(string jobId, [FromBody] CapacitySolveDraftRequest request)
    {
        var access = CheckJobAccess(jobId, out var username);
        if (access != null) return access;
        var (job, error) = _jobs.UpdateDraft(jobId, request, username, IsAdmin());
        return job == null ? Conflict(new { message = error }) : Ok(job);
    }

    [Authorize]
    [HttpPost("jobs/{jobId}/start")]
    public async Task<IActionResult> StartJob(string jobId, [FromBody] CapacitySolveStartRequest request, CancellationToken cancellationToken)
    {
        var access = CheckJobAccess(jobId, out var username);
        if (access != null) return access;
        var (job, error) = await _jobs.StartAsync(jobId, request.Revision, username, cancellationToken, IsAdmin());
        if (job == null) return Conflict(new { message = error });
        if (error != null) return StatusCode(503, job);
        return AcceptedAtAction(nameof(GetJob), new { jobId = job.JobId }, job);
    }

    [Authorize]
    [HttpPost("jobs")]
    public async Task<IActionResult> SubmitJob(
        [FromBody] CapacitySolveJobRequest request,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.AgentId) ||
            string.IsNullOrWhiteSpace(request.ModelId) ||
            request.Input.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
        {
            return BadRequest(new { message = "Agent、模型和求解输入均不能为空。" });
        }

        var username = User.Identity?.Name;
        if (string.IsNullOrWhiteSpace(username))
        {
            return Unauthorized();
        }

        var (job, error) = await _jobs.SubmitAsync(request, username, cancellationToken, requestedByAdmin: IsAdmin());
        if (job == null)
        {
            return Conflict(new { message = error });
        }

        if (!string.IsNullOrWhiteSpace(error))
        {
            return StatusCode(503, job);
        }

        return AcceptedAtAction(nameof(GetJob), new { jobId = job.JobId }, job);
    }

    [Authorize]
    [HttpPost("saturated-plan-jobs")]
    public async Task<IActionResult> SubmitSaturatedPlanJob(
        [FromBody] SaturatedPlanSolveRequest request,
        CancellationToken cancellationToken)
    {
        var inputRequest = new StationCapacityInputRequest
        {
            InstanceId = request.InstanceId,
            StationSchemeId = request.StationSchemeId,
            OperationPlanId = request.OperationPlanId
        };
        var validation = ValidateInputScope(inputRequest);
        if (validation != null)
        {
            return validation;
        }

        var username = User.Identity?.Name;
        if (string.IsNullOrWhiteSpace(username))
        {
            return Unauthorized();
        }

        var preset = _presets.Get(request.PresetId, username);
        if (preset == null)
        {
            return NotFound(new { message = "所选求解预设不存在。" });
        }
        if (!string.Equals(preset.ModelId, CapacityAgentProtocol.StationCapacityModelId, StringComparison.OrdinalIgnoreCase))
        {
            return BadRequest(new { message = "所选预设的模型不能生成饱和作业计划。" });
        }

        try
        {
            var input = _inputBuilder.Build(inputRequest);
            if (input.Routes.Count == 0)
            {
                return BadRequest(new { message = "所选站场方案没有可用于求解的进路。" });
            }
            if (input.Trains.Count == 0 || input.Trains.All(train => train.Movements.Count == 0))
            {
                return BadRequest(new { message = "所选作业计划没有可用于求解的列车作业。" });
            }

            input.Settings = CapacitySolvePresetService.NormalizeSettings(preset.Settings);
            var solveRequest = new CapacitySolveJobRequest
            {
                AgentId = preset.AgentId,
                ModelId = preset.ModelId,
                Input = JsonSerializer.SerializeToElement(input, JsonOptions)
            };
            var context = new SaturatedPlanJobContext
            {
                InstanceId = inputRequest.InstanceId,
                StationSchemeId = inputRequest.StationSchemeId,
                SourceOperationPlanId = inputRequest.OperationPlanId,
                PresetId = preset.PresetId,
                PresetName = preset.Name,
                RequestedBy = username,
                RequestedByAdmin = IsAdmin()
            };
            var (job, error) = await _jobs.SubmitAsync(solveRequest, username, cancellationToken, context, requestedByAdmin: IsAdmin());
            if (job == null)
            {
                return Conflict(new { message = error });
            }
            if (!string.IsNullOrWhiteSpace(error))
            {
                return StatusCode(503, job);
            }

            return AcceptedAtAction(nameof(GetJob), new { jobId = job.JobId }, job);
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "Failed to submit saturated operation plan job.");
            return StatusCode(500, new { message = "生成饱和计划求解数据失败。", detail = GetExceptionDetail(exception) });
        }
    }

    [Authorize]
    [HttpGet("jobs")]
    public IActionResult GetJobs([FromQuery] int limit = 50, [FromQuery] string? instanceId = null)
    {
        var username = User.Identity?.Name ?? string.Empty;
        return Ok(_jobs.GetRecent(username, IsAdmin(), limit, instanceId));
    }

    [Authorize]
    [HttpGet("jobs/page")]
    public IActionResult GetJobPage([FromQuery] int limit = 20, [FromQuery] int offset = 0, [FromQuery] string? status = null, [FromQuery] string? instanceId = null)
    {
        var page = _jobs.GetPage(User.Identity?.Name ?? string.Empty, IsAdmin(), limit, offset, status, instanceId);
        return Ok(new { items = page.Items, total = page.Total });
    }

    [Authorize]
    [HttpPost("jobs/{jobId}/cancel")]
    public async Task<IActionResult> CancelJob(string jobId)
    {
        var access = CheckJobAccess(jobId, out var username);
        if (access != null) return access;
        var job = await _jobs.CancelAsync(jobId, username, IsAdmin());
        return job is null ? Forbid() : Ok(job);
    }

    [Authorize]
    [HttpPost("jobs/{jobId}/retry")]
    public async Task<IActionResult> RetryJob(string jobId, CancellationToken cancellationToken)
    {
        var access = CheckJobAccess(jobId, out var username);
        if (access != null) return access;
        var (job, error) = await _jobs.RetryAsync(jobId, username, cancellationToken, IsAdmin());
        if (job == null) return Conflict(new { message = error });
        if (error != null) return StatusCode(503, job);
        return AcceptedAtAction(nameof(GetJob), new { jobId = job.JobId }, job);
    }

    [Authorize]
    [HttpDelete("jobs/{jobId}")]
    public IActionResult DeleteJob(string jobId)
    {
        var access = CheckJobAccess(jobId, out var username);
        if (access != null) return access;
        return _jobs.Delete(jobId, username, IsAdmin()) ? NoContent() : Conflict(new { message = "请先取消任务并等待计算代理确认停止，再删除记录。" });
    }

    [Authorize]
    [HttpGet("jobs/{jobId}/input")]
    public IActionResult GetJobInput(string jobId)
    {
        var access = CheckJobAccess(jobId, out _);
        return access ?? Ok(_jobs.GetInput(jobId));
    }

    [Authorize]
    [HttpGet("jobs/{jobId}/logs")]
    public IActionResult GetJobLogs(string jobId, [FromQuery] long after = 0, [FromQuery] int limit = 1000)
    {
        var access = CheckJobAccess(jobId, out _);
        return access ?? Ok(_jobs.GetLogs(jobId, after, limit));
    }

    private IActionResult? CheckJobAccess(string jobId, out string username)
    {
        username = User.Identity?.Name ?? string.Empty;
        if (string.IsNullOrWhiteSpace(username)) return Unauthorized();
        var job = _jobs.Get(jobId, includeResult: false);
        if (job == null) return NotFound();
        CapacityAudit.SetProjectId(HttpContext, job.InstanceId);
        return _jobs.CanAccess(jobId, username, IsAdmin()) ? null : Forbid();
    }

    [Authorize]
    [HttpGet("jobs/{jobId}")]
    public IActionResult GetJob(string jobId)
    {
        var access = CheckJobAccess(jobId, out _);
        if (access != null) return access;
        var job = _jobs.Get(jobId);
        if (job == null)
        {
            return NotFound();
        }

        return Ok(job);
    }

    private IActionResult SavePreset(CapacitySolvePresetSaveRequest request, string? presetId)
    {
        var username = User.Identity?.Name;
        if (string.IsNullOrWhiteSpace(username))
        {
            return Unauthorized();
        }

        try
        {
            return Ok(_presets.Save(request, username, presetId));
        }
        catch (KeyNotFoundException exception)
        {
            return NotFound(new { message = exception.Message });
        }
        catch (ArgumentException exception)
        {
            return BadRequest(new { message = exception.Message });
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "Failed to save capacity solve preset.");
            return StatusCode(500, new { message = "保存求解预设失败。", detail = GetExceptionDetail(exception) });
        }
    }

    private static string GetExceptionDetail(Exception exception)
    {
        var root = exception.GetBaseException();
        return ReferenceEquals(root, exception) || string.Equals(root.Message, exception.Message, StringComparison.Ordinal)
            ? exception.Message
            : $"{exception.Message} 原因：{root.Message}";
    }

    private IActionResult? ValidateInputScope(StationCapacityInputRequest request)
    {
        request.InstanceId = request.InstanceId?.Trim() ?? string.Empty;
        request.StationSchemeId = request.StationSchemeId?.Trim() ?? string.Empty;
        request.OperationPlanId = request.OperationPlanId?.Trim() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(request.InstanceId) ||
            string.IsNullOrWhiteSpace(request.StationSchemeId) ||
            string.IsNullOrWhiteSpace(request.OperationPlanId))
        {
            return BadRequest(new { message = "实例、站场方案和作业计划均不能为空。" });
        }

        var dbConnector = DBConnector.GetDBConnector(DBConnector.CapacityDatabaseSectionName);
        var instance = (dbConnector.Query<CapacityInstance>(
            "SELECT ID, Name, Owner, CreatedDate, IsActive FROM capacityinstance WHERE ID = @id",
            new { id = request.InstanceId }) ?? new List<CapacityInstance>()).FirstOrDefault();
        if (instance == null)
        {
            return NotFound(new { message = "能力计算实例不存在。" });
        }

        if (!CapacityProjectAccess.CanReadWrite(dbConnector, request.InstanceId, User.Identity?.Name, IsAdmin()))
        {
            return Forbid();
        }

        return null;
    }

    private bool IsAdmin()
    {
        return string.Equals(User.Identity?.Name, "Admin", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(User.FindFirst(System.Security.Claims.ClaimTypes.Role)?.Value, "Admin", StringComparison.OrdinalIgnoreCase);
    }
}
