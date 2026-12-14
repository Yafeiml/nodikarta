using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

[Authorize(AuthenticationSchemes=MemberSession.Scheme)]
public sealed class MemberFeedbackModel(CoreStore store) : PageModel
{
    internal CoreStore.ReviewAssignment Assignment { get; private set; }=null!;
    internal List<CoreStore.ReviewItem> Items { get; private set; }=[];
    public Guid ProjectId { get; private set; }
    public bool Detail { get; private set; }
    public bool FollowUp { get; private set; }
    public int Number { get; private set; }
    public long TotalCount { get; private set; }
    private Guid Member=>MemberSession.Id(User);
    private long Session=>MemberSession.Version(User);

    public async Task<IActionResult> OnGetAsync(Guid projectId,Guid? feedbackId=null,string? view=null,int number=1)
    {
        if(!ModelState.IsValid || projectId==Guid.Empty || feedbackId==Guid.Empty ||
            number is <1 or >1000000 || view is not (null or "followup") ||
            Request.Query.Any(p=>p.Value.Count!=1 || p.Key is not ("projectId" or "feedbackId" or "view" or "number")))
            return BadRequest();
        ProjectId=projectId;
        Detail=feedbackId.HasValue;
        Number=number;
        FollowUp=view=="followup";
        try
        {
            (Assignment,Items,TotalCount)=await store.ReviewQueueAsync(Member,Session,projectId,feedbackId,FollowUp,Detail?1:number);
            return Page();
        }
        catch(MemoryApiError error) when(error.Status==404) {return NotFound();}
    }

    public async Task<IActionResult> OnPostAsync([FromForm] Guid projectId,[FromForm] Guid feedbackId,
        [FromForm] Guid delegationId,[FromForm] long version,[FromForm] string action,[FromForm] string? reply)
    {
        var form=Request.Form;
        if(!ModelState.IsValid || projectId==Guid.Empty || feedbackId==Guid.Empty || delegationId==Guid.Empty ||
            action is not ("return" or "publish" or "followup") || version<1 || form["reply"].Count>1 ||
            new[]{"projectId","feedbackId","delegationId","version","action"}.Any(k=>form[k].Count!=1))
            return BadRequest();
        try
        {
            await store.ProcessDelegatedFeedbackAsync(Member,Session,projectId,delegationId,feedbackId,version,action,reply);
            TempData["Notice"]=action switch
            {
                "publish"=>WebText.T("已发布答复，请安排回访。","Reply published. Arrange a follow-up."),
                "return"=>WebText.T("已退回重新分析。","Returned for further analysis."),
                _=>WebText.T("已登记回访，等待用户确认。","Contact recorded. Awaiting confirmation.")
            };
            return RedirectToPage("/MemberFeedback",new { projectId,view=action=="followup"?"followup":null });
        }
        catch(MemoryApiError e)
        {
            if(e.Status==404) return NotFound();
            Response.StatusCode=e.Status;
            TempData["Notice"]=e.Code switch
            {
                "version_conflict"=>WebText.T("进度或审核权限已变化，未保存本次操作。","The status or review permission changed. Nothing was saved."),
                "internal_analysis"=>WebText.T("请单独撰写答复，不能照抄内部分析。","Write a separate reply without copying the internal analysis."),
                _=>WebText.T("请填写不含敏感信息的答复，最多 1200 个字符。","Enter a redacted reply of up to 1,200 characters.")
            };
            return await OnGetAsync(projectId,e.Status==400?feedbackId:null,action=="followup"?"followup":null);
        }
    }
}
