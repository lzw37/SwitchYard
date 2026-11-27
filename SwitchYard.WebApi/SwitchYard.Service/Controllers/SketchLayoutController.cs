using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using SwitchYard.Service.Services;
using SwitchYard.SketchLayout;

namespace SwitchYard.Service.Controllers;

[ApiController]
[Authorize]
[Route("SketchLayout/schemes")]
[RequestSizeLimit(8 * 1024 * 1024)]
public sealed class SketchLayoutController(UserService users, SketchLayoutStore store) : Controller
{
    private string OwnerId = "";
    private string OwnerName = "";
    private bool Admin;
    public override void OnActionExecuting(ActionExecutingContext context)
    {
        // Always resolve current status and role from hump; do not trust stale role claims.
        var name = User.Identity?.Name;
        var user = string.IsNullOrEmpty(name) ? null : users.GetActiveUserByUsername(name);
        if (user == null) { context.Result = Unauthorized(); return; }
        OwnerId = user.Id; OwnerName = user.Name; Admin = string.Equals(user.Role, "Admin", StringComparison.OrdinalIgnoreCase);
    }
    [HttpGet] public IActionResult List() => Ok(store.List(OwnerId, Admin));
    [HttpGet("{id}")] public IActionResult Get(string id) => store.Get(id, OwnerId, Admin) is { } scheme ? Ok(scheme) : NotFound();
    [HttpPost]
    public IActionResult Create(SketchLayoutScheme document)
    {
        try { var result = store.Create(document, OwnerId, OwnerName); return CreatedAtAction(nameof(Get), new { id = result.Id }, result); }
        catch (ArgumentException e) { return BadRequest(new { message = e.Message }); }
    }
    [HttpPut("{id}")]
    public IActionResult Update(string id, SchemeWriteRequest request)
    {
        // The store checks live sharing under the same lock used by revoke/transfer/delete,
        // and returns exactly the snapshot committed by this editor.
        try { return Respond(store.UpdateAuthorized(id, OwnerId, Admin, request)); }
        catch (ArgumentException e) { return BadRequest(new { message = e.Message }); }
    }
    [HttpDelete("{id}")]
    public IActionResult Delete(string id, [FromQuery] int revision)
        => Respond(store.DeleteAuthorized(id, OwnerId, Admin, revision));

    [HttpGet("{id}/members")]
    public IActionResult GetMembers(string id) => Respond(store.GetMembers(id, OwnerId, Admin));

    [HttpPost("{id}/members")]
    public IActionResult AddMember(string id, SchemeMemberRequest request)
        => request is null ? BadRequest() : Respond(store.AddMember(id, OwnerId, Admin, request.Username));

    [HttpDelete("{id}/members")]
    public IActionResult RemoveMember(string id, [FromQuery] string username)
        => Respond(store.RemoveMember(id, OwnerId, Admin, username));

    [HttpPut("{id}/owner")]
    public IActionResult SetOwner(string id, SchemeOwnerRequest request)
        => request is null ? BadRequest() : Respond(store.SetOwner(id, OwnerId, Admin, request.Username));

    [HttpPost("{id}/analysis")]
    public IActionResult Analyze(string id)
    {
        var scheme = store.Get(id, OwnerId, Admin); if (scheme == null) return NotFound();
        try { return Ok(SketchLayoutAnalyzer.Analyze(scheme.Document)); }
        catch (ArgumentException e) { return BadRequest(new { message = e.Message }); }
    }

    private IActionResult Respond<T>(SketchLayoutStore.MutationResult<T> result)
    {
        if (result.StatusCode == 200) return Ok(result.Value);
        if (result.StatusCode == 204) return NoContent();
        if (result.StatusCode == 404 && result.Code is null) return NotFound();
        return StatusCode(result.StatusCode, new { code = result.Code, message = result.Message });
    }
}
