using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
namespace ProjectHub.Core.Pages;

[Authorize]
public sealed class PublicationsModel(CoreStore store) : PageModel
{
    private Guid Owner => AdminSession.OwnerId(User);
    public IReadOnlyList<ProjectEntry> Projects { get; private set; } = [];
    public List<PublicationRow> Publications { get; private set; } = [];
    public Guid? ProjectId { get; private set; }
    public string Filter { get; private set; } = "all";
    public string Query { get; private set; } = "";
    public int Number { get; private set; }
    public async Task<IActionResult> OnGetAsync(Guid? projectId=null,string filter="all",int number=1,string? q=null)
    {
        if(!ModelState.IsValid || number is <1 or >100000 || filter is not ("all" or "draft" or "live" or "rejected" or "withdrawn") || q?.Length>200) return BadRequest();
        Projects=await store.ListProjectsAsync(Owner);
        if(projectId.HasValue && !Projects.Any(p=>p.ProjectId==projectId)) return NotFound();
        ProjectId=projectId; Filter=filter; Number=number; Query=q?.Trim()??"";
        Publications=await store.PublicationsAsync(Owner,projectId,filter,(number-1)*25);
        return Page();
    }
    public async Task<IActionResult> OnPostReviewAsync([FromForm] Guid projectId,[FromForm] Guid id,[FromForm] string decision)
    {
        if(!ModelState.IsValid || id==Guid.Empty || projectId==Guid.Empty ||
            new[]{"id","projectId","decision"}.Any(x=>Request.Form[x].Count!=1)) return BadRequest();
        try
        {
            if(!await store.ReviewPublicationAsync(Owner, AdminSession.Version(User),projectId,id,decision))
                return StatusCode(409,WebText.T("内容已变化，请刷新后核对。","Content changed. Refresh and review."));
            return RedirectToPage("/Publications",new {projectId});
        }
        catch(UnauthorizedAccessException) {return Forbid();}
    }
}
