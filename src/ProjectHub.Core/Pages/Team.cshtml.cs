using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

public sealed class TeamModel(CoreStore store) : PageModel
{
    public IReadOnlyList<TeamMember> Members { get; private set; } = [];
    public IReadOnlyList<ProjectEntry> Projects { get; private set; } = [];
    public List<AccessGroup> Groups { get; private set; }=[];
    public TeamMember? Editing { get; private set; }
    public string Username { get; private set; } = "";
    public string? Invitation { get; private set; }
    public string? Error { get; private set; }
    public Dictionary<Guid,string> Grants { get; private set; } = [];
    private Guid Owner => AdminSession.OwnerId(User);

    public async Task<IActionResult> OnGetAsync(Guid? edit = null)
    {
        Projects=await store.ListProjectsAsync(Owner);
        Members=await store.TeamAsync(Owner);
        Groups=await store.AccessGroupsAsync(Owner);
        if(edit is Guid id)
        {
            Editing=Members.SingleOrDefault(m=>m.Id==id);
            if(Editing is null) return NotFound();
            Grants=Editing.Projects.ToDictionary(pair=>pair.Key,pair=>
                pair.Value.Audience=="published" ? "published" : pair.Value.AccessMode);
        }
        return Page();
    }

    private IActionResult Stale()
    {
        TempData["Notice"]=WebText.T("成员状态或项目权限已变化，未应用本次操作。请重新核对。","Member or project access changed. Review before retrying.");
        return RedirectToPage("/Team");
    }

    public async Task<IActionResult> OnPostSaveAsync([FromForm] Guid? memberId, [FromForm] long version)
    {
        var form=await Request.ReadFormAsync();
        if(!ModelState.IsValid || form["memberId"].Count>1 || form["version"].Count>1 ||
            memberId.HasValue!=form.ContainsKey("memberId")) return BadRequest();
        var result=await OnGetAsync(memberId);
        if(result is not PageResult) return result;
        if(Editing is not null && version!=Editing.Version) return Stale();
        var values=new List<ConnectorPermission>();
        Grants.Clear();
        foreach(var (key,value) in form.Where(x=>x.Key.StartsWith("access_",StringComparison.Ordinal)))
        {
            if(!Guid.TryParseExact(key[7..],"D",out var project) || value.Count!=1 ||
                !Projects.Any(p=>p.ProjectId==project) || !Grants.TryAdd(project,value.ToString())) return BadRequest();
            switch(value.ToString())
            {
                case "none": break;
                case "readOnly": case "readWrite": values.Add(new(project,value.ToString())); break;
                case "published": values.Add(new(project,"readOnly","published")); break;
                default: return BadRequest();
            }
        }
        Username=form["username"].ToString().Trim();
        if(form["group"].Count>1 || memberId.HasValue && form.ContainsKey("group")) return BadRequest();
        var group=form["group"].ToString();
        var selected=Groups.SingleOrDefault(g=>$"{g.Id}:{g.Version}"==group);
        if(group.Length>0 && selected==null) return Stale();
        var inherits=selected!=null || Editing!=null && Groups.Any(g=>g.Members.Contains(Editing.Id));
        if(values.Count>256 || values.Count==0 && !inherits)
            Error=WebText.T("请选择 1 至 256 个项目。","Choose 1 to 256 projects.");
        else if(Editing is not null && Editing.Projects.Keys.Any(id=>!Grants.ContainsKey(id)))
            return BadRequest();
        else if(Editing is null && (form["username"].Count!=1 || !CoreStore.IsValidUsername(Username)))
            Error=WebText.T("请输入 1 至 64 个字符的成员账号。","Enter a username of 1–64 characters.");
        else try
        {
            var session=AdminSession.Version(User);
            if(memberId is Guid id)
            {
                if(!await store.UpdateMemberAsync(Owner,session,id,version,values)) return Stale();
                TempData["Notice"]=WebText.T("已保存项目权限。","Project permissions saved.");
                return RedirectToPage("/Team");
            }
            Invitation=await store.InviteMemberAsync(Owner,session,Username,values,selected?.Id,selected?.Version??0);
            if(Invitation is not null) return await OnGetAsync();
            Error=WebText.T("账号已占用或授权已变化，请重新核对。","Username unavailable or access changed. Review and try again.");
        }
        catch(UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
        Response.StatusCode=400;
        return Page();
    }

    public async Task<IActionResult> OnPostDelegateAsync([FromForm] Guid memberId,[FromForm] Guid projectId,
        [FromForm] long version,[FromForm] string operation)
    {
        if(!ModelState.IsValid || memberId==Guid.Empty || projectId==Guid.Empty || version<1 ||
            operation is not ("grant" or "revoke") ||
            new[]{"memberId","projectId","version","operation"}.Any(k=>Request.Form[k].Count!=1)) return BadRequest();
        try
        {
            if(!await store.DelegateFeedbackAsync(Owner,AdminSession.Version(User),memberId,version,projectId,operation=="grant"))
            {
                Response.StatusCode=409;
                TempData["Notice"]=WebText.T("成员、授权或委派已变化，请重新核对。",
                    "Membership, permissions or assignment changed. Review before retrying.");
                return await OnGetAsync();
            }
        }
        catch(UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
        TempData["Notice"]=operation=="grant"?WebText.T("已委派反馈审核。","Feedback review assigned."):
            WebText.T("已取消反馈审核委派。","Feedback review assignment removed.");
        return RedirectToPage("/Team");
    }

    public async Task<IActionResult> OnPostRemoveAsync([FromForm] Guid memberId,[FromForm] long version)
    {
        if(!ModelState.IsValid || Request.Form["memberId"].Count!=1 || Request.Form["version"].Count!=1)
            return BadRequest();
        try
        {
            if(!await store.UpdateMemberAsync(Owner,AdminSession.Version(User),memberId,version,null)) return Stale();
        }
        catch(UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
        TempData["Notice"]=WebText.T("已移除成员及其全部授权。","Member and associated access removed.");
        return RedirectToPage("/Team");
    }
}
