using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

[Authorize]
public sealed class BriefModel(CoreStore store) : PageModel
{
    public ProjectBrief Brief { get; private set; } = null!;
    public ProjectShellView Project { get; private set; } = null!;

    public async Task<IActionResult> OnGetAsync(Guid projectId)
    {
        if (!ModelState.IsValid || projectId == Guid.Empty) return BadRequest();
        var owner = AdminSession.OwnerId(User);
        var project = await store.GetProjectShellAsync(owner, projectId);
        if (project is null) return NotFound();
        Project = project;
        var brief = await store.GetAdminProjectBriefAsync(owner, projectId);
        if (brief is null) return NotFound();
        Brief = brief;
        return Page();
    }
}
