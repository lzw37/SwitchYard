using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SwitchYard.Capacity;
using SwitchYard.Service.Models;
using SwitchYard.Service.Services;
using SwitchYard.Service.Utils;

namespace SwitchYard.Service.Controllers
{
    [ApiController]
    [Route("[controller]/[action]")]
    [Authorize]
    public class CapacityController : ControllerBase
    {
        private readonly ILogger<CapacityController> _logger;
        private readonly SnowflakeIdGenerator _snowflakeIdGenerator;
        private readonly UserService _userService;
        private readonly CapacitySolveJobService? _solveJobs;

        public CapacityController(
            ILogger<CapacityController> logger,
            SnowflakeIdGenerator snowflakeIdGenerator,
            UserService userService,
            CapacitySolveJobService? solveJobs = null)
        {
            _logger = logger;
            _snowflakeIdGenerator = snowflakeIdGenerator;
            _userService = userService;
            _solveJobs = solveJobs;
        }

        [HttpGet]
        public IActionResult GetInstances()
        {
            try
            {
                var username = User.Identity?.Name;
                var isAdmin = IsCurrentUserAdmin();
                if (!isAdmin && string.IsNullOrWhiteSpace(username))
                {
                    return Unauthorized("Invalid user context.");
                }

                var dbConnector = GetCapacityDbConnector();
                var instances = isAdmin
                    ? dbConnector.Query<CapacityInstance>("SELECT * FROM capacityinstance ORDER BY CreatedDate DESC, ID DESC")
                    : dbConnector.Query<CapacityInstance>(
                        "SELECT * FROM capacityinstance WHERE Owner = @username ORDER BY CreatedDate DESC, ID DESC",
                        new { username });

                _logger.LogInformation("Retrieved {InstanceCount} CapacityInstances.", instances?.Count ?? 0);
                return Ok(instances ?? new List<CapacityInstance>());
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error getting CapacityInstances.");
                return StatusCode(500, "Internal server error while getting CapacityInstances.");
            }
        }

        [HttpGet]
        public IActionResult GetInstancePage([FromQuery] PaginationQuery query)
        {
            try
            {
                var username = User.Identity?.Name;
                var isAdmin = IsCurrentUserAdmin();
                if (!isAdmin && string.IsNullOrWhiteSpace(username))
                {
                    return Unauthorized("Invalid user context.");
                }

                var dbConnector = GetCapacityDbConnector();
                var whereSql = isAdmin ? string.Empty : "WHERE Owner = @username";
                object? baseParameters = isAdmin ? null : new { username };

                var totalCount = (dbConnector.Query<int>(
                    $"SELECT COUNT(1) FROM capacityinstance {whereSql}",
                    baseParameters) ?? new List<int> { 0 }).FirstOrDefault();

                var items = dbConnector.Query<CapacityInstance>(
                    $@"SELECT * FROM capacityinstance
                       {whereSql}
                       ORDER BY CreatedDate DESC, ID DESC
                       LIMIT @pageSize OFFSET @offset",
                    isAdmin
                        ? new { pageSize = query.PageSize, offset = query.Offset }
                        : new { username, pageSize = query.PageSize, offset = query.Offset }) ?? new List<CapacityInstance>();

                var result = new PagedResult<CapacityInstance>
                {
                    Items = items,
                    PageNumber = query.PageNumber,
                    PageSize = query.PageSize,
                    TotalCount = totalCount
                };

                _logger.LogInformation(
                    "Retrieved paged CapacityInstances. Page {PageNumber}, PageSize {PageSize}, TotalCount {TotalCount}.",
                    query.PageNumber,
                    query.PageSize,
                    totalCount);
                return Ok(result);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error getting paged CapacityInstances.");
                return StatusCode(500, "Internal server error while getting paged CapacityInstances.");
            }
        }

        [HttpPost]
        public IActionResult CreateInstance([FromBody] CreateCapacityInstanceRequest request)
        {
            try
            {
                if (request == null || string.IsNullOrWhiteSpace(request.Name))
                {
                    return BadRequest("Invalid instance payload or missing name.");
                }

                var username = User.Identity?.Name;
                if (string.IsNullOrWhiteSpace(username))
                {
                    return Unauthorized("Invalid user context.");
                }

                var targetOwner = username;
                if (IsCurrentUserAdmin())
                {
                    if (!TryNormalizeOwnerForPersistence(request.Owner, out var normalizedOwner, out var ownerError))
                    {
                        return BadRequest(ownerError);
                    }

                    targetOwner = normalizedOwner;
                }

                var dbConnector = GetCapacityDbConnector();
                var instance = new CapacityInstance
                {
                    ID = GenerateUniqueInstanceId(dbConnector),
                    Name = request.Name.Trim(),
                    Owner = targetOwner,
                    CreatedDate = DateTime.Now,
                    IsActive = NormalizeIsActive(request.IsActive)
                };

                var result = dbConnector.ExecuteNonQuery(
                    "INSERT INTO capacityinstance (ID, Name, Owner, CreatedDate, IsActive) VALUES (@ID, @Name, @Owner, @CreatedDate, @IsActive)",
                    instance);

                if (result > 0)
                {
                    _logger.LogInformation("Created CapacityInstance with ID {InstanceID}.", instance.ID);
                    return Ok(instance);
                }

                _logger.LogWarning("Failed to create CapacityInstance for user {Username}.", username);
                return StatusCode(500, "Failed to create instance.");
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error creating CapacityInstance.");
                return StatusCode(500, "Internal server error while creating CapacityInstance.");
            }
        }

        [HttpPost]
        public IActionResult CopyCapacityInstance([FromBody] CopyCapacityInstanceRequest request)
        {
            try
            {
                if (request == null)
                {
                    return BadRequest("Invalid copy request.");
                }

                var sourceInstanceID = request.SourceInstanceID?.Trim() ?? string.Empty;
                var newInstanceName = request.NewInstanceName?.Trim() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(sourceInstanceID) || string.IsNullOrWhiteSpace(newInstanceName))
                {
                    return BadRequest("Source instance ID and new instance name are required.");
                }

                var authResult = ValidateCapacityInstanceOwnershipOrFail(sourceInstanceID);
                if (authResult != null)
                {
                    return authResult;
                }

                var username = User.Identity?.Name;
                if (string.IsNullOrWhiteSpace(username))
                {
                    return Unauthorized("Invalid user context.");
                }

                var dbConnector = GetCapacityDbConnector();
                var sourceInstance = GetCapacityInstanceById(dbConnector, sourceInstanceID);
                if (sourceInstance == null)
                {
                    return NotFound("Source instance not found.");
                }

                var targetOwner = username;
                if (IsCurrentUserAdmin())
                {
                    var ownerInput = string.IsNullOrWhiteSpace(request.Owner) ? sourceInstance.Owner : request.Owner;
                    if (!TryNormalizeOwnerForPersistence(ownerInput, out var normalizedOwner, out var ownerError))
                    {
                        return BadRequest(ownerError);
                    }

                    targetOwner = normalizedOwner;
                }

                var copiedInstance = new CapacityInstance
                {
                    ID = GenerateUniqueInstanceId(dbConnector),
                    Name = newInstanceName,
                    Owner = targetOwner,
                    CreatedDate = DateTime.Now,
                    IsActive = NormalizeIsActive(sourceInstance.IsActive)
                };

                var jobs = new CapacityInstanceCopyService(dbConnector, _snowflakeIdGenerator)
                    .Copy(sourceInstanceID, copiedInstance, sourceInstance.Owner);
                _solveJobs?.RegisterCopiedJobs(jobs);
                _logger.LogInformation("Copied complete CapacityInstance from {SourceInstanceID} to {TargetInstanceID}.", sourceInstanceID, copiedInstance.ID);
                return Ok(copiedInstance);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error copying CapacityInstance.");
                return StatusCode(500, "Internal server error while copying CapacityInstance.");
            }
        }

        [HttpGet]
        public IActionResult ExportProject([FromQuery] string instanceID)
        {
            try
            {
                instanceID = instanceID?.Trim() ?? string.Empty;
                var authResult = ValidateCapacityInstanceOwnershipOrFail(instanceID);
                if (authResult != null) return authResult;

                var db = GetCapacityDbConnector();
                var source = GetCapacityInstanceById(db, instanceID);
                if (source is null) return NotFound("Project not found.");
                // Recheck ownership after the initial authorization read, then again in the snapshot transaction.
                if (!IsCurrentUserAdmin() && source.Owner != User.Identity?.Name)
                    return Unauthorized("Instance not owned by user.");

                var archive = new CapacityProjectArchiveService(db, _snowflakeIdGenerator).Export(instanceID, source.Owner);
                var bytes = CapacityProjectArchiveService.Serialize(archive);
                var safeName = System.Text.RegularExpressions.Regex.Replace(source.Name ?? "project", @"[\p{C}<>:""/\\|?*]", "_").Trim().TrimEnd('.');
                if (safeName.Length == 0) safeName = "project";
                if (safeName.Length > 80) safeName = safeName[..80];
                Response.Headers.CacheControl = "no-store";
                return File(bytes, "application/zip", $"{safeName}-{source.ID}.capacity");
            }
            catch (InvalidDataException ex)
            {
                return BadRequest(ex.Message);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error exporting Capacity project {InstanceID}.", instanceID);
                return StatusCode(500, "Unable to export the project. Reload and try again.");
            }
        }

        [HttpPost]
        [Consumes("multipart/form-data")]
        [RequestSizeLimit(CapacityProjectArchiveService.MaxFileSizeBytes + 1024 * 1024)]
        [RequestFormLimits(MultipartBodyLengthLimit = CapacityProjectArchiveService.MaxFileSizeBytes)]
        public async Task<IActionResult> ImportProject(IFormFile? file, [FromForm] string? name = null)
        {
            var username = User.Identity?.Name;
            if (string.IsNullOrWhiteSpace(username)) return Unauthorized("Invalid user context.");
            if (file is null || file.Length == 0) return BadRequest("Select a Capacity project archive.");
            if (file.Length > CapacityProjectArchiveService.MaxFileSizeBytes)
                return BadRequest("Project archives cannot exceed 100 MiB.");
            if (!Path.GetExtension(file.FileName).Equals(".capacity", StringComparison.OrdinalIgnoreCase))
                return BadRequest("Select a .capacity project archive.");

            try
            {
                using var stream = new MemoryStream((int)file.Length);
                await file.CopyToAsync(stream, HttpContext.RequestAborted);
                var archive = CapacityProjectArchiveService.Deserialize(stream.ToArray());
                var projectName = string.IsNullOrWhiteSpace(name) ? archive.Project.Name?.Trim() : name.Trim();
                if (string.IsNullOrWhiteSpace(projectName) || projectName.Length > 100)
                    return BadRequest("Project name must contain between 1 and 100 characters.");

                var db = GetCapacityDbConnector();
                var project = new CapacityInstance
                {
                    ID = GenerateUniqueInstanceId(db),
                    Name = projectName,
                    Owner = username,
                    CreatedDate = DateTime.Now,
                    IsActive = NormalizeIsActive(archive.Project.IsActive)
                };
                var jobs = new CapacityProjectArchiveService(db, _snowflakeIdGenerator).Import(archive, project);
                _solveJobs?.RegisterCopiedJobs(jobs);
                _logger.LogInformation("Imported Capacity project {InstanceID} for {Username}.", project.ID, username);
                return Ok(project);
            }
            catch (InvalidDataException ex)
            {
                return BadRequest(ex.Message);
            }
            catch (System.Text.Json.JsonException)
            {
                return BadRequest("Invalid JSON in the Capacity project archive.");
            }
            catch (OperationCanceledException) when (HttpContext.RequestAborted.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error importing a Capacity project.");
                return StatusCode(500, "Unable to import the project. No project data was imported.");
            }
        }

        [HttpPut]
        public IActionResult EditInstance([FromBody] CapacityInstance instance)
        {
            try
            {
                if (instance == null || string.IsNullOrWhiteSpace(instance.ID) || string.IsNullOrWhiteSpace(instance.Name))
                {
                    return BadRequest("Invalid instance payload or missing ID/name.");
                }

                var authResult = ValidateCapacityInstanceOwnershipOrFail(instance.ID);
                if (authResult != null)
                {
                    return authResult;
                }

                var username = User.Identity?.Name;
                var isAdmin = IsCurrentUserAdmin();
                if (!isAdmin && string.IsNullOrWhiteSpace(username))
                {
                    return Unauthorized("Invalid user context.");
                }

                var dbConnector = GetCapacityDbConnector();
                var trimmedName = instance.Name.Trim();
                var normalizedIsActive = NormalizeIsActive(instance.IsActive);
                if (GetCapacityInstanceById(dbConnector, instance.ID) is null)
                {
                    return NotFound("Instance not found.");
                }
                // Older non-admin clients omitted Owner when editing only the name/status.
                var ownerInput = instance.Owner ?? (isAdmin ? null : username);
                if (!TryNormalizeOwnerForPersistence(ownerInput, out var normalizedOwner, out var ownerError))
                {
                    return BadRequest(ownerError);
                }

                // Recheck the current owner in the write itself: a stale editor cannot take
                // a project back after another request has transferred it.
                var result = dbConnector.ExecuteNonQuery(
                    "UPDATE capacityinstance SET Name = @Name, Owner = @Owner, IsActive = @IsActive WHERE ID = @ID"
                        + (isAdmin ? "" : " AND Owner = @CurrentOwner"),
                    new { Name = trimmedName, Owner = normalizedOwner, IsActive = normalizedIsActive, ID = instance.ID, CurrentOwner = username });

                if (result > 0)
                {
                    _logger.LogInformation("Updated CapacityInstance with ID {InstanceID}.", instance.ID);
                    return Ok("Instance updated successfully.");
                }

                _logger.LogWarning("Failed to update CapacityInstance with ID {InstanceID}.", instance.ID);
                return Conflict("Instance changed. Reload before editing.");
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error updating CapacityInstance.");
                return StatusCode(500, "Internal server error while updating CapacityInstance.");
            }
        }

        [HttpDelete]
        public IActionResult DeleteInstance(string id)
        {
            DBConnector? dbConnector = null;
            try
            {
                if (string.IsNullOrWhiteSpace(id))
                {
                    return BadRequest("Instance ID is required.");
                }

                var authResult = ValidateCapacityInstanceOwnershipOrFail(id);
                if (authResult != null)
                {
                    return authResult;
                }

                var username = User.Identity?.Name;
                var isAdmin = IsCurrentUserAdmin();
                dbConnector = GetCapacityDbConnector();
                if (GetCapacityInstanceById(dbConnector, id) is null)
                    return NotFound("Instance not found.");
                dbConnector.BeginTransaction();
                CapacityDataLifecycle.DeleteInstanceChildren(dbConnector, id);
                var result = isAdmin
                    ? dbConnector.ExecuteNonQuery("DELETE FROM capacityinstance WHERE ID = @id", new { id })
                    : dbConnector.ExecuteNonQuery(
                        "DELETE FROM capacityinstance WHERE ID = @id AND Owner = @username",
                        new { id, username });

                if (result > 0)
                {
                    CapacityDataLifecycle.VerifyInstanceDeleted(dbConnector, id);
                    dbConnector.Commit();
                    _logger.LogInformation("Deleted CapacityInstance with ID {InstanceID}.", id);
                    return Ok("Instance deleted successfully.");
                }

                dbConnector.Rollback();
                _logger.LogWarning("Failed to delete CapacityInstance with ID {InstanceID}.", id);
                return StatusCode(500, "Failed to delete instance.");
            }
            catch (Exception ex)
            {
                dbConnector?.Rollback();
                _logger.LogError(ex, "Error deleting CapacityInstance.");
                return StatusCode(500, "Internal server error while deleting CapacityInstance.");
            }
        }

        public sealed class CreateCapacityInstanceRequest
        {
            public string Name { get; set; } = string.Empty;

            public string? Owner { get; set; }

            public int IsActive { get; set; } = 1;
        }

        public sealed class CopyCapacityInstanceRequest
        {
            public string SourceInstanceID { get; set; } = string.Empty;

            public string NewInstanceName { get; set; } = string.Empty;

            public string? Owner { get; set; }
        }

        private DBConnector GetCapacityDbConnector()
        {
            return DBConnector.GetDBConnector(DBConnector.CapacityDatabaseSectionName);
        }

        private CapacityInstance? GetCapacityInstanceById(DBConnector dbConnector, string instanceID)
        {
            return (dbConnector.Query<CapacityInstance>(
                "SELECT * FROM capacityinstance WHERE ID = @instanceID",
                new { instanceID }) ?? new List<CapacityInstance>()).FirstOrDefault();
        }

        private IActionResult? ValidateCapacityInstanceOwnershipOrFail(string instanceID)
        {
            if (string.IsNullOrWhiteSpace(instanceID))
            {
                return BadRequest("Instance ID is required.");
            }

            if (IsCurrentUserAdmin())
            {
                return null;
            }

            var username = User.Identity?.Name;
            if (string.IsNullOrWhiteSpace(username))
            {
                return Unauthorized("Invalid user context.");
            }

            var dbConnector = GetCapacityDbConnector();
            var instance = GetCapacityInstanceById(dbConnector, instanceID);
            if (instance == null)
            {
                return NotFound("Instance not found.");
            }

            if (!string.Equals(instance.Owner, username, StringComparison.Ordinal))
            {
                _logger.LogWarning(
                    "User {Username} is not the owner of capacity instance {InstanceID}.",
                    username,
                    instanceID);
                return Unauthorized("Instance not owned by user.");
            }

            return null;
        }

        private bool IsCurrentUserAdmin()
        {
            var username = User?.Identity?.Name;
            if (string.Equals(username, "Admin", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            var role = User?.FindFirst(System.Security.Claims.ClaimTypes.Role)?.Value;
            return string.Equals(role, "Admin", StringComparison.OrdinalIgnoreCase);
        }

        private bool TryNormalizeOwnerForPersistence(string? ownerInput, out string normalizedOwner, out string errorMessage)
        {
            normalizedOwner = string.Empty;
            errorMessage = string.Empty;

            if (string.IsNullOrWhiteSpace(ownerInput))
            {
                errorMessage = "Owner is required.";
                return false;
            }

            var trimmedOwner = ownerInput.Trim();
            var userById = _userService.GetUserById(trimmedOwner);
            if (userById != null)
            {
                normalizedOwner = userById.Name;
                return true;
            }

            var userByName = _userService.GetUserByUsername(trimmedOwner);
            if (userByName != null)
            {
                normalizedOwner = userByName.Name;
                return true;
            }

            errorMessage = "Owner does not exist.";
            return false;
        }

        private string GenerateUniqueInstanceId(DBConnector dbConnector)
        {
            for (var attempt = 0; attempt < 5; attempt++)
            {
                var candidate = _snowflakeIdGenerator.NextIdString();
                var exists = (dbConnector.Query<CapacityInstance>(
                    "SELECT * FROM capacityinstance WHERE ID = @id",
                    new { id = candidate }) ?? new List<CapacityInstance>()).Any();

                if (!exists)
                {
                    return candidate;
                }
            }

            throw new InvalidOperationException("Failed to generate a unique instance ID.");
        }

        private static int NormalizeIsActive(int isActive)
        {
            return isActive == 0 ? 0 : 1;
        }
    }
}
