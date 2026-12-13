using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

[Authorize]
public sealed class GroupsModel(CoreStore store) : PageModel
{
    public List<AccessGroup> Groups { get; private set; }=[];
    public List<TeamMember> Members { get; private set; }=[];
    public IReadOnlyList<ProjectEntry> Projects { get; private set; }=[];
    public string? Error { get; private set; }
    public AccessGroup? Editing { get; private set; }
    private Guid Owner=>AdminSession.OwnerId(User);

    public async Task<IActionResult> OnGetAsync(Guid? edit=null)
    {
        if(!ModelState.IsValid) return BadRequest();
        Groups=await store.AccessGroupsAsync(Owner);
        Projects=await store.ListProjectsAsync(Owner);
        Members=await store.TeamAsync(Owner);
        if(edit.HasValue)
        {
            Editing=Groups.SingleOrDefault(g=>g.Id==edit);
            if(Editing==null) return NotFound();
        }
        return Page();
    }

    public async Task<IActionResult> OnPostSaveAsync([FromForm] Guid? id,[FromForm] long version,
        [FromForm] string? name,[FromForm] string operation)
    {
        var form=Request.Form;
        if(!ModelState.IsValid || operation is not ("save" or "delete") ||
            form["id"].Count>1 || id.HasValue!=form.ContainsKey("id") || form["version"].Count!=1 ||
            form["operation"].Count!=1 || form["name"].Count>1) return BadRequest();
        var remove=operation=="delete";
        var grants=new List<ConnectorPermission>();
        var members=new List<Guid>();
        if(!remove)
        {
            foreach(var user in form["members"])
            {
                if(!Guid.TryParseExact(user,"D",out var member)) return BadRequest();
                members.Add(member);
            }
            foreach(var (key,value) in form.Where(x=>x.Key.StartsWith("access_",StringComparison.Ordinal)))
            {
                if(value.Count!=1 || !Guid.TryParseExact(key[7..],"D",out var project)) return BadRequest();
                switch(value.ToString())
                {
                    case "none": break;
                    case "published": grants.Add(new(project,"readOnly","published")); break;
                    case "readOnly": case "readWrite": grants.Add(new(project,value.ToString())); break;
                    default: return BadRequest();
                }
            }
        }
        if(!remove && (members.Count>256 || members.Distinct().Count()!=members.Count ||
            grants.Count is <1 or >256 || !CoreStore.IsValidName(name,80)))
        {
            Response.StatusCode=400;
            Error=WebText.T("请填写分组名称，选择 1 至 256 个项目、最多 256 名成员。",
                "Enter a name and choose 1–256 projects and up to 256 members.");
            return await OnGetAsync();
        }
        if(!remove && id.HasValue)
        {
            var current=(await store.AccessGroupsAsync(Owner)).SingleOrDefault(g=>g.Id==id && g.Version==version);
            if(current!=null && current.Projects.Keys.Any(p=>!form.ContainsKey("access_"+p))) return BadRequest();
        }
        try
        {
            if(!await store.SaveGroupAsync(Owner,AdminSession.Version(User),id,version,name,grants,members.ToArray(),remove))
            {
                Response.StatusCode=409;
                Error=WebText.T("请核对分组名称、成员和项目。至少选择一个项目。分组有变化时，请刷新后重试。",
                    "Check the name, members and access. Select at least one project. Refresh if the group changed.");
                return await OnGetAsync();
            }
            TempData["GroupNotice"]=remove?WebText.T("分组已删除。","Group removed."):WebText.T("已保存分组。","Group saved.");
            return RedirectToPage("/Groups");
        }
        catch(UnauthorizedAccessException) {return Forbid();}
    }
}
