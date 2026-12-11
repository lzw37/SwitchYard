using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SwitchYard.Capacity;
using SwitchYard.Service.Models;
using SwitchYard.Service.Services;
using SwitchYard.Service.Utils;

namespace SwitchYard.Service.Controllers
{
    [ApiController]
    [CapacityAudited]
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
                if (string.IsNullOrWhiteSpace(username))
                {
                    return Unauthorized("Invalid user context.");
                }

                var dbConnector = GetCapacityDbConnector();
                var instances = dbConnector.Query<CapacityInstance>(
                    $"SELECT i.* FROM capacityinstance i {(isAdmin ? "" : AccessibleInstancesWhere())} ORDER BY i.CreatedDate DESC, i.ID DESC",
                    new { username }) ?? [];

                _logger.LogInformation("Retrieved {InstanceCount} CapacityInstances.", instances?.Count ?? 0);
                return Ok(WithCapabilities(instances, username, isAdmin));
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
                if (string.IsNullOrWhiteSpace(username))
                {
                    return Unauthorized("Invalid user context.");
                }

                var dbConnector = GetCapacityDbConnector();
                var whereSql = isAdmin ? string.Empty : AccessibleInstancesWhere();
                object? baseParameters = isAdmin ? null : new { username };

                var totalCount = (dbConnector.Query<int>(
                    $"SELECT COUNT(1) FROM capacityinstance i {whereSql}",
                    baseParameters) ?? new List<int> { 0 }).FirstOrDefault();

                var items = dbConnector.Query<CapacityInstance>(
                    $@"SELECT i.* FROM capacityinstance i
                       {whereSql}
                       ORDER BY i.CreatedDate DESC, i.ID DESC
                       LIMIT @pageSize OFFSET @offset",
                    isAdmin
                        ? new { pageSize = query.PageSize, offset = query.Offset }
                        : new { username, pageSize = query.PageSize, offset = query.Offset }) ?? new List<CapacityInstance>();

                var result = new PagedResult<CapacityInstanceResponse>
                {
                    Items = WithCapabilities(items, username, isAdmin),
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

        [HttpGet]
        public IActionResult GetProjectMembers([FromQuery] string instanceID)
        {
            try
            {
                instanceID = instanceID?.Trim() ?? string.Empty;
                var access = ValidateCapacityInstanceOwnershipOrFail(instanceID);
                if (access is not null) return access;
                return Ok(GetCapacityDbConnector().Query<string>(
                    "SELECT Username FROM capacityprojectmember WHERE InstanceID=@instanceID ORDER BY Username", new { instanceID }) ?? []);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error reading shared users of Capacity project {InstanceID}.", instanceID);
                return StatusCode(500, "Unable to read project shared users.");
            }
        }

        [HttpGet]
        public IActionResult GetProjectMemberDetails([FromQuery] string instanceID)
        {
            try
            {
                instanceID = instanceID?.Trim() ?? string.Empty;
                var access = ValidateCapacityInstanceOwnershipOrFail(instanceID);
                if (access is not null) return access;
                return Ok(ReadProjectMemberDetails(GetCapacityDbConnector(), instanceID));
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error reading shared user names of Capacity project {InstanceID}.", instanceID);
                return StatusCode(500, "Unable to read project shared users.");
            }
        }

        [HttpPost]
        public IActionResult AddProjectMember([FromBody] AddProjectMemberRequest request)
        {
            if (request is null) return BadRequest("Project ID and username are required.");
            return ChangeProjectMember(request.InstanceID, request.Username, add: true);
        }

        [HttpDelete]
        public IActionResult RemoveProjectMember([FromQuery] string instanceID, [FromQuery] string username)
        {
            return ChangeProjectMember(instanceID, username, add: false);
        }

        private IActionResult ChangeProjectMember(string instanceID, string memberUsername, bool add)
        {
            DBConnector? db = null;
            try
            {
                if (string.IsNullOrWhiteSpace(instanceID) || string.IsNullOrWhiteSpace(memberUsername))
                    return BadRequest("Project ID and username are required.");
                instanceID = instanceID.Trim();
                memberUsername = memberUsername.Trim();
                var access = ValidateCapacityInstanceOwnershipOrFail(instanceID, requireManage: true);
                if (access is not null) return access;

                db = GetCapacityDbConnector();
                db.BeginTransaction();
                var project = LockProject(db, instanceID);
                if (project is null)
                {
                    db.Rollback();
                    return NotFound("Instance not found.");
                }
                var username = User.Identity?.Name;
                if (string.IsNullOrWhiteSpace(username) || (!IsCurrentUserAdmin() && !string.Equals(project.Owner, username, StringComparison.Ordinal)))
                {
                    db.Rollback();
                    return StatusCode(StatusCodes.Status403Forbidden, "Only the project owner or an administrator can change shared users.");
                }

                if (add)
                {
                    if (string.Equals(project.Owner, memberUsername, StringComparison.Ordinal))
                    {
                        db.Rollback();
                        return BadRequest(new { code = "project_owner", message = "The project owner already has access." });
                    }
                    // The lookup keeps exact identity keys even under MySQL's case-insensitive user collation.
                    // It accepts usernames only and does not load passwords or other account details.
                    if (!_userService.GetDisplayNames([memberUsername]).ContainsKey(memberUsername))
                    {
                        db.Rollback();
                        return NotFound(new { code = "user_not_found", message = "User does not exist." });
                    }
                    var exists = (db.Query<long>(
                        "SELECT COUNT(*) FROM capacityprojectmember WHERE InstanceID=@instanceID AND Username=@memberUsername",
                        new { instanceID, memberUsername })?.SingleOrDefault() ?? 0) > 0;
                    if (!exists && db.ExecuteNonQuery(
                        "INSERT INTO capacityprojectmember(InstanceID,Username) VALUES(@instanceID,@memberUsername)",
                        new { instanceID, memberUsername }) != 1)
                        throw new InvalidOperationException("Failed to add the project shared user.");
                }
                else
                {
                    // Removing a stale or already removed membership is also successful.
                    db.ExecuteNonQuery("DELETE FROM capacityprojectmember WHERE InstanceID=@instanceID AND Username=@memberUsername",
                        new { instanceID, memberUsername });
                }

                var members = ReadProjectMemberDetails(db, instanceID);
                db.Commit();
                _logger.LogInformation("Project member operation {MemberChange} completed for {MemberUsername}.",
                    add ? "add" : "remove", CapacityAudit.NormalizeIdentifier(memberUsername, CapacityAudit.AnonymousUser));
                return Ok(members);
            }
            catch (Exception ex)
            {
                db?.Rollback();
                _logger.LogError(ex, "Error changing a shared user of Capacity project {InstanceID}.", instanceID);
                return StatusCode(500, "Unable to update project shared users. No changes were saved.");
            }
        }

        [HttpPut]
        public IActionResult SetProjectOwner([FromBody] SetProjectOwnerRequest request)
        {
            DBConnector? db = null;
            try
            {
                if (request is null || string.IsNullOrWhiteSpace(request.InstanceID) || string.IsNullOrWhiteSpace(request.Username))
                    return BadRequest("Project ID and username are required.");
                var instanceID = request.InstanceID.Trim();
                var owner = request.Username.Trim();
                var access = ValidateCapacityInstanceOwnershipOrFail(instanceID, requireManage: true);
                if (access is not null) return access;

                db = GetCapacityDbConnector();
                db.BeginTransaction();
                var project = LockProject(db, instanceID);
                if (project is null)
                {
                    db.Rollback();
                    return NotFound("Instance not found.");
                }
                var username = User.Identity?.Name;
                var isAdmin = IsCurrentUserAdmin();
                if (string.IsNullOrWhiteSpace(username) || (!isAdmin && !string.Equals(project.Owner, username, StringComparison.Ordinal)))
                {
                    db.Rollback();
                    return StatusCode(StatusCodes.Status403Forbidden, "Only the project owner or an administrator can transfer ownership.");
                }

                var displayNames = _userService.GetDisplayNames([owner]);
                if (!displayNames.ContainsKey(owner))
                {
                    db.Rollback();
                    return NotFound(new { code = "user_not_found", message = "User does not exist." });
                }
                if (!string.Equals(project.Owner, owner, StringComparison.Ordinal))
                {
                    if (db.ExecuteNonQuery("UPDATE capacityinstance SET Owner=@owner WHERE ID=@instanceID", new { owner, instanceID }) != 1)
                        throw new InvalidOperationException("Failed to update the project owner.");
                    project.Owner = owner;
                }
                db.ExecuteNonQuery("DELETE FROM capacityprojectmember WHERE InstanceID=@instanceID AND Username=@owner", new { instanceID, owner });

                var canManage = isAdmin || string.Equals(owner, username, StringComparison.Ordinal);
                var response = new CapacityInstanceResponse
                {
                    ID = project.ID, Name = project.Name, Owner = project.Owner,
                    OwnerDisplayName = displayNames[owner], CreatedDate = project.CreatedDate,
                    IsActive = project.IsActive, CanManage = canManage, CanDelete = canManage
                };
                db.Commit();
                _logger.LogInformation("Set project owner to {OwnerUsername}.", owner);
                return Ok(response);
            }
            catch (Exception ex)
            {
                db?.Rollback();
                _logger.LogError(ex, "Error updating a Capacity project owner.");
                return StatusCode(500, "Unable to update the project owner. No changes were saved.");
            }
        }

        [HttpPut]
        public IActionResult SetProjectMembers([FromBody] SetProjectMembersRequest request)
        {
            DBConnector? db = null;
            try
            {
                if (request is null || string.IsNullOrWhiteSpace(request.InstanceID) || request.Usernames is null)
                    return BadRequest("Project ID and shared users are required.");
                var instanceID = request.InstanceID.Trim();
                var access = ValidateCapacityInstanceOwnershipOrFail(instanceID, requireManage: true);
                if (access is not null) return access;
                // Validate the entire replacement before writing; a misspelled account cannot partially revoke access.
                var usernames = new HashSet<string>(StringComparer.Ordinal);
                foreach (var input in request.Usernames)
                {
                    if (string.IsNullOrWhiteSpace(input)) return BadRequest("Shared users must be existing usernames or user IDs.");
                    if (!TryNormalizeOwnerForPersistence(input, out var canonical, out _))
                        return BadRequest($"Shared user does not exist: {input.Trim()}");
                    usernames.Add(canonical);
                }
                db = GetCapacityDbConnector();
                db.BeginTransaction();
                var project = LockProject(db, instanceID);
                if (project is null)
                {
                    db.Rollback();
                    return NotFound("Instance not found.");
                }
                var username = User.Identity?.Name;
                if (string.IsNullOrWhiteSpace(username) || (!IsCurrentUserAdmin() && !string.Equals(project.Owner, username, StringComparison.Ordinal)))
                {
                    db.Rollback();
                    return StatusCode(StatusCodes.Status403Forbidden, "Only the project owner or an administrator can change shared users.");
                }
                usernames.Remove(project.Owner);
                var canonicalUsers = usernames.Order(StringComparer.Ordinal).ToList();
                db.ExecuteNonQuery("DELETE FROM capacityprojectmember WHERE InstanceID=@instanceID", new { instanceID });
                foreach (var member in canonicalUsers)
                    if (db.ExecuteNonQuery("INSERT INTO capacityprojectmember(InstanceID,Username) VALUES(@instanceID,@member)", new { instanceID, member }) != 1)
                        throw new InvalidOperationException("Failed to save a project shared user.");
                db.Commit();
                _logger.LogInformation("Replaced project members with {MemberCount} shared accounts.", canonicalUsers.Count);
                return Ok(canonicalUsers);
            }
            catch (Exception ex)
            {
                db?.Rollback();
                _logger.LogError(ex, "Error updating Capacity project shared users.");
                return StatusCode(500, "Unable to update project shared users. No changes were saved.");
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
                CapacityAudit.SetProjectId(HttpContext, instance.ID);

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
                    .Copy(sourceInstanceID, copiedInstance, sourceInstance.Owner, db => RequireProjectAccess(db, sourceInstanceID));
                CapacityAudit.SetProjectId(HttpContext, copiedInstance.ID);
                _solveJobs?.RegisterCopiedJobs(jobs);
                _logger.LogInformation("Copied complete CapacityInstance from {SourceInstanceID} to {TargetInstanceID}.", sourceInstanceID, copiedInstance.ID);
                return Ok(copiedInstance);
            }
            catch (UnauthorizedAccessException)
            {
                return StatusCode(StatusCodes.Status403Forbidden, "Project access changed. Reload before copying.");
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
                var archive = new CapacityProjectArchiveService(db, _snowflakeIdGenerator)
                    .Export(instanceID, source.Owner, transaction => RequireProjectAccess(transaction, instanceID));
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
            catch (UnauthorizedAccessException)
            {
                return StatusCode(StatusCodes.Status403Forbidden, "Project access changed. Reload before exporting.");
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
                CapacityAudit.SetProjectId(HttpContext, project.ID);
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
            DBConnector? dbConnector = null;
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
                if (string.IsNullOrWhiteSpace(username))
                {
                    return Unauthorized("Invalid user context.");
                }

                dbConnector = GetCapacityDbConnector();
                var trimmedName = instance.Name.Trim();
                if (trimmedName.Length > 100) return BadRequest("Project name cannot exceed 100 characters.");
                var normalizedIsActive = NormalizeIsActive(instance.IsActive);
                dbConnector.BeginTransaction();
                var current = LockProject(dbConnector, instance.ID);
                if (current is null)
                {
                    dbConnector.Rollback();
                    return NotFound("Instance not found.");
                }
                if (!CapacityProjectAccess.CanReadWrite(dbConnector, instance.ID, username, isAdmin))
                {
                    dbConnector.Rollback();
                    return StatusCode(StatusCodes.Status403Forbidden, "Project access changed. Reload before editing.");
                }
                var canManage = isAdmin || string.Equals(current.Owner, username, StringComparison.Ordinal);
                // Omitting Owner means retain the current owner, including for shared users and legacy clients.
                var normalizedOwner = current.Owner;
                var ownerInput = instance.Owner?.Trim();
                if (!string.IsNullOrEmpty(ownerInput) && !string.Equals(ownerInput, current.Owner, StringComparison.Ordinal))
                {
                    if (!canManage)
                    {
                        dbConnector.Rollback();
                        return StatusCode(StatusCodes.Status403Forbidden, "Only the project owner or an administrator can transfer ownership.");
                    }
                    if (!TryNormalizeOwnerForPersistence(ownerInput, out normalizedOwner, out var ownerError))
                    {
                        dbConnector.Rollback();
                        return BadRequest(ownerError);
                    }
                }
                var result = dbConnector.ExecuteNonQuery(
                    "UPDATE capacityinstance SET Name = @Name, Owner = @Owner, IsActive = @IsActive WHERE ID = @ID",
                    new { Name = trimmedName, Owner = normalizedOwner, IsActive = normalizedIsActive, ID = instance.ID });

                if (result > 0)
                {
                    // Ownership itself grants access; avoid retaining a redundant member entry after a transfer.
                    if (!string.Equals(current.Owner, normalizedOwner, StringComparison.Ordinal))
                        dbConnector.ExecuteNonQuery("DELETE FROM capacityprojectmember WHERE InstanceID=@ID AND Username=@Owner", new { ID = instance.ID, Owner = normalizedOwner });
                    dbConnector.Commit();
                    _logger.LogInformation("Updated CapacityInstance with ID {InstanceID}.", instance.ID);
                    return Ok("Instance updated successfully.");
                }

                dbConnector.Rollback();
                _logger.LogWarning("Failed to update CapacityInstance with ID {InstanceID}.", instance.ID);
                return Conflict("Instance changed. Reload before editing.");
            }
            catch (Exception ex)
            {
                dbConnector?.Rollback();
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

                var authResult = ValidateCapacityInstanceOwnershipOrFail(id, requireManage: true);
                if (authResult != null)
                {
                    return authResult;
                }

                var username = User.Identity?.Name;
                var isAdmin = IsCurrentUserAdmin();
                dbConnector = GetCapacityDbConnector();
                dbConnector.BeginTransaction();
                var current = LockProject(dbConnector, id);
                if (current is null)
                {
                    dbConnector.Rollback();
                    return NotFound("Instance not found.");
                }
                if (string.IsNullOrWhiteSpace(username) || (!isAdmin && !string.Equals(current.Owner, username, StringComparison.Ordinal)))
                {
                    dbConnector.Rollback();
                    return StatusCode(StatusCodes.Status403Forbidden, "Only the project owner or an administrator can delete the project.");
                }
                // Authorization is rechecked under the project lock before any child data can be removed.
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

        public sealed class SetProjectMembersRequest
        {
            public string InstanceID { get; set; } = string.Empty;
            public List<string> Usernames { get; set; } = [];
        }

        public sealed class AddProjectMemberRequest
        {
            public string InstanceID { get; set; } = string.Empty;
            public string Username { get; set; } = string.Empty;
        }

        public sealed class SetProjectOwnerRequest
        {
            public string InstanceID { get; set; } = string.Empty;
            public string Username { get; set; } = string.Empty;
        }

        public sealed class CapacityInstanceResponse : CapacityInstance
        {
            public string? OwnerDisplayName { get; set; }
            public bool CanManage { get; set; }
            public bool CanDelete { get; set; }
        }

        public sealed class ProjectMemberResponse
        {
            public string Username { get; set; } = string.Empty;
            public string? DisplayName { get; set; }
        }

        private DBConnector GetCapacityDbConnector()
        {
            return DBConnector.GetDBConnector(DBConnector.CapacityDatabaseSectionName);
        }

        private List<ProjectMemberResponse> ReadProjectMemberDetails(DBConnector db, string instanceID)
        {
            var usernames = db.Query<string>(
                "SELECT Username FROM capacityprojectmember WHERE InstanceID=@instanceID ORDER BY Username", new { instanceID }) ?? [];
            var displayNames = _userService.GetDisplayNames(usernames);
            return usernames.Select(username => new ProjectMemberResponse
            {
                Username = username, DisplayName = displayNames.GetValueOrDefault(username)
            }).ToList();
        }

        private CapacityInstance? GetCapacityInstanceById(DBConnector dbConnector, string instanceID)
        {
            return (dbConnector.Query<CapacityInstance>(
                "SELECT * FROM capacityinstance WHERE ID = @instanceID",
                new { instanceID }) ?? new List<CapacityInstance>()).FirstOrDefault();
        }

        private List<CapacityInstanceResponse> WithCapabilities(List<CapacityInstance> instances, string username, bool isAdmin)
        {
            var displayNames = _userService.GetDisplayNames(instances.Select(instance => instance.Owner));
            return instances.Select(instance =>
            {
                var manage = isAdmin || string.Equals(instance.Owner, username, StringComparison.Ordinal);
                return new CapacityInstanceResponse
                {
                    ID = instance.ID, Name = instance.Name, Owner = instance.Owner, CreatedDate = instance.CreatedDate,
                    OwnerDisplayName = displayNames.GetValueOrDefault(instance.Owner),
                    IsActive = instance.IsActive, CanManage = manage, CanDelete = manage
                };
            }).ToList();
        }

        private static string AccessibleInstancesWhere()
        {
            var owner = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName)
                ? "BINARY i.Owner = BINARY @username" : "i.Owner = @username COLLATE BINARY";
            return $"WHERE ({owner} OR EXISTS (SELECT 1 FROM capacityprojectmember m WHERE m.InstanceID=i.ID AND m.Username=@username))";
        }

        private static CapacityInstance? LockProject(DBConnector db, string instanceID)
        {
            var suffix = DBConnector.IsMySql(DBConnector.CapacityDatabaseSectionName) ? " FOR UPDATE" : "";
            return db.Query<CapacityInstance>($"SELECT * FROM capacityinstance WHERE ID=@instanceID{suffix}", new { instanceID })?.SingleOrDefault();
        }

        private void RequireProjectAccess(DBConnector db, string instanceID)
        {
            if (!CapacityProjectAccess.CanReadWrite(db, instanceID, User.Identity?.Name, IsCurrentUserAdmin()))
                throw new UnauthorizedAccessException("Project access changed.");
        }

        private IActionResult? ValidateCapacityInstanceOwnershipOrFail(string instanceID, bool requireManage = false)
        {
            if (string.IsNullOrWhiteSpace(instanceID))
            {
                return BadRequest("Instance ID is required.");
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

            var isAdmin = IsCurrentUserAdmin();
            var allowed = requireManage
                ? CapacityProjectAccess.CanManage(dbConnector, instanceID, username, isAdmin)
                : CapacityProjectAccess.CanReadWrite(dbConnector, instanceID, username, isAdmin);
            if (!allowed)
            {
                _logger.LogWarning(
                    "User {Username} lacks required access to capacity instance {InstanceID}.",
                    username,
                    instanceID);
                return requireManage
                    ? StatusCode(StatusCodes.Status403Forbidden, "Only the project owner or an administrator can manage sharing or delete the project.")
                    : Unauthorized("Project access is not granted to this user.");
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
