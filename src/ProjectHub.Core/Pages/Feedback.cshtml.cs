using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

public sealed class FeedbackModel(CoreStore store) : PageModel
{
    public ProjectShellView? Project { get; private set; }
    public int Number { get; private set; }
    public long TotalCount { get; private set; }
    public Guid? GroupId { get; private set; }
    public bool Grouped { get; private set; }
    internal List<CoreStore.FeedbackGroup> Groups { get; private set; }=[];
    public string? Filter { get; private set; }
    public string? Error { get; private set; }
    internal List<CoreStore.TicketRow> Rows { get; private set; }=[];
    internal List<CoreStore.TicketEvent> Events { get; private set; }=[];

    public async Task<IActionResult> OnGetAsync(Guid? projectId,Guid? feedbackId,string? state,int number=1,
        string? view=null,Guid? groupId=null)
    {
        if (!ModelState.IsValid || number is <1 or >1000000 || !CoreStore.IsFeedbackFilter(state)
            || groupId==Guid.Empty || view is not (null or "groups")
            || view=="groups"&&(groupId.HasValue||feedbackId.HasValue||state!=null)) return BadRequest();
        Number=number;
        Filter=state;
        GroupId=groupId;
        Grouped=view=="groups";
        var owner=AdminSession.OwnerId(User);
        if (projectId.HasValue)
        {
            Project=await store.GetProjectShellAsync(owner,projectId.Value);
            if (Project is null) return NotFound();
        }
        try
        {
            if (Grouped)
            {
                (Groups,TotalCount)=await store.AdminFeedbackGroupsAsync(owner,AdminSession.Version(User),projectId,number);
                return Page();
            }
            (Rows,Events,TotalCount)=await store.AdminFeedbackAsync(owner,AdminSession.Version(User),
                projectId,feedbackId,feedbackId.HasValue?null:state,feedbackId.HasValue?1:number,groupId);
            if(feedbackId.HasValue && Rows.Count==0) return NotFound();
            return Page();
        }
        catch(UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
    }

    public async Task<IActionResult> OnPostFollowUpAsync([FromForm] Guid projectId,[FromForm] Guid feedbackId,
        [FromForm] long version)
    {
        if (!ModelState.IsValid || projectId==Guid.Empty || feedbackId==Guid.Empty || version<1 ||
            new[]{"projectId","feedbackId","version"}.Any(key=>Request.Form[key].Count!=1)) return BadRequest();
        try
        {
            await store.MarkFollowUpAsync(AdminSession.OwnerId(User),AdminSession.Version(User),projectId,feedbackId,version);
            TempData["Notice"]=WebText.T("已登记回访，等待用户确认。","Follow-up recorded. Awaiting the reporter’s confirmation.");
            return RedirectToPage("/Feedback",new {projectId,feedbackId});
        }
        catch(MemoryApiError e)
        {
            if(e.Status==404) return NotFound();
            Response.StatusCode=e.Status;
            Error=WebText.T("答复已变化。请核对最新进度。","The reply changed. Review its latest status.");
            return await OnGetAsync(projectId,feedbackId,null);
        }
        catch(UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
    }

    public async Task<IActionResult> OnPostReviewAsync([FromForm] Guid projectId,[FromForm] Guid feedbackId,
        [FromForm] long version,[FromForm] string decision,[FromForm] string? reply)
    {
        if (!ModelState.IsValid || projectId==Guid.Empty || feedbackId==Guid.Empty || version<1 ||
            decision is not ("publish" or "return") ||
            new[]{"projectId","feedbackId","version","decision"}.Any(key=>Request.Form[key].Count!=1) ||
            Request.Form["reply"].Count>1)
            return BadRequest();
        try
        {
            await store.ReviewFeedbackAsync(AdminSession.OwnerId(User),AdminSession.Version(User),
                projectId,feedbackId,version,decision=="publish",reply);
            TempData["Notice"]=decision=="publish"
                ? WebText.T("已批准答复。请通过原渠道回访。","Reply approved. Follow up through the original channel.")
                : WebText.T("已退回重新分析。","Returned for further analysis.");
            return RedirectToPage("/Feedback",new {projectId,feedbackId});
        }
        catch(MemoryApiError e)
        {
            Response.StatusCode=e.Status;
            Error=e.Code switch
            {
                "version_conflict"=>WebText.T("反馈状态已更新，未保存这次操作。请核对最新进度。","This report changed. Nothing was saved. Check its latest status."),
                "internal_analysis"=>WebText.T("请单独撰写对外答复，不要复制整段内部分析。","Write a separate reply without copying the full internal analysis."),
                _=>WebText.T("请填写不含凭据的对外答复，最多 1200 个字符。","Write a reply without credentials, up to 1,200 characters.")
            };
            return await OnGetAsync(projectId,feedbackId,null);
        }
        catch(UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
    }
}
