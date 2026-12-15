using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
namespace ProjectHub.Core.Pages;

[Authorize]
public sealed class PublicationsModel(CoreStore store) : PageModel
{
    private Guid Owner => AdminSession.OwnerId(User);
    public ProjectShellView? Project { get; private set; }
    public IReadOnlyList<ProjectEntry> Projects { get; private set; } = [];
    public List<PublicationRow> Publications { get; private set; } = [];
    public Guid? ProjectId { get; private set; }
    public string Filter { get; private set; } = "all";
    public string Query { get; private set; } = "";
    public int Number { get; private set; }
    public long TotalCount { get; private set; }
    public long ApprovableDraftCount { get; private set; }
    public async Task<IActionResult> OnGetAsync(Guid? projectId=null,string filter="all",int number=1,string? q=null)
    {
        if(!ModelState.IsValid || number is <1 or >100000 || filter is not ("all" or "draft" or "live" or "rejected" or "withdrawn") || q?.Length>200) return BadRequest();
        if (projectId.HasValue)
        {
            Project=await store.GetProjectShellAsync(Owner,projectId.Value);
            if (Project is null) return NotFound();
        }
        else Projects=await store.ListProjectsAsync(Owner);
        ProjectId=projectId; Filter=filter; Number=number; Query=q?.Trim()??"";
        (Publications,TotalCount,ApprovableDraftCount)=await store.PublicationsAsync(Owner,projectId,filter,AdminUi.Offset(number),Query);
        return Page();
    }
    public async Task<IActionResult> OnPostPolicyAsync([FromForm] Guid projectId,[FromForm] string mode)
    {
        if(!ModelState.IsValid || !AdminUi.ValidApprovalPolicy(Request.Form,projectId,mode)) return BadRequest();
        try
        {
            if(!await store.SetProjectApprovalAsync(Owner,AdminSession.Version(User),projectId,"publication",mode))
                return StatusCode(409,WebText.T("项目已变化，请刷新后核对。","Project changed. Refresh and review."));
            TempData["Notice"]=mode=="auto"
                ? WebText.T("已启用自动公开。内部读写智能体提议且通过敏感拦截的说明将直接对外部智能体可见。","Auto-publish enabled. Content proposed by internal edit agents becomes visible to external agents as soon as it passes sensitive content checks.")
                : WebText.T("公开资料已切换为手动审核。","Public content approval is now manual.");
            return RedirectToPage("/Publications",new {projectId});
        }
        catch(UnauthorizedAccessException) {return Forbid();}
    }

    public async Task<IActionResult> OnPostBatchApproveAsync([FromForm] Guid? projectId,[FromForm] string scope,[FromForm] Guid[]? ids)
    {
        if(!ModelState.IsValid || !AdminUi.ValidApprovalBatch(Request.Form,projectId,scope,ids)) return BadRequest();
        try
        {
            var result=await store.BatchPublishPublicationsAsync(Owner,AdminSession.Version(User),projectId,scope=="all"?null:ids);
            if(result is not {} batch)
                return StatusCode(409,WebText.T("内容已变化，请刷新后核对。","Content changed. Refresh and review."));
            var notice=WebText.T($"已批准公开 {batch.Approved} 条资料。",batch.Approved==1 ? "Approved 1 item for publication." : $"Approved {batch.Approved} items for publication.");
            if(batch.Skipped>0) notice+=WebText.T($"已跳过 {batch.Skipped} 项。",$" Skipped {batch.Skipped}.");
            TempData["Notice"]=notice;
            return RedirectToPage("/Publications",new {projectId});
        }
        catch(UnauthorizedAccessException) {return Forbid();}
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
