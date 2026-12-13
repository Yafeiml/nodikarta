using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

[Authorize(AuthenticationSchemes=MemberSession.Scheme)]
public sealed class MemberHomeModel(CoreStore store,IConfiguration configuration) : PageModel
{
    public IReadOnlyList<MemberProject> Projects { get; private set; }=[];
    public string Endpoint { get; private set; }="";
    public string? Token { get; private set; }
    public MemberProject? Selected { get; private set; }
    public string? PasswordError { get; private set; }
    public string LauncherFile => $"nodicarta-{RemoteMemory.CoreVersion}.tgz";
    private string LauncherPath => Path.Combine(AppContext.BaseDirectory,"launcher-dist",LauncherFile);
    public bool HasLauncherPackage => System.IO.File.Exists(LauncherPath);
    private Guid Member=>MemberSession.Id(User);
    private long SessionVersion=>MemberSession.Version(User);

    public IActionResult OnGetLauncher() => HasLauncherPackage
        ? PhysicalFile(LauncherPath,"application/gzip",LauncherFile) : NotFound();

    public IActionResult OnGetSkill() => File(NodicartaSkill.Archive(),"application/zip","nodicarta-skill.zip");

    public async Task<IActionResult> OnGetAsync()
    {
        Projects=await store.MemberProjectsAsync(Member,SessionVersion);
        var root=configuration["ProjectHub:PublicUrl"];
        Endpoint=string.IsNullOrWhiteSpace(root)
            ? UriHelper.BuildAbsolute(Request.Scheme,Request.Host,Request.PathBase,"/mcp")
            : new Uri(new Uri(root),"/mcp").AbsoluteUri;
        return Page();
    }

    public async Task<IActionResult> OnPostKeyAsync([FromForm] Guid projectId,[FromForm] long version,
        [FromForm] Guid? keyId,[FromForm] long keyVersion,[FromForm] Guid requestId,[FromForm] string operation)
    {
        var form=await Request.ReadFormAsync();
        if(!ModelState.IsValid || operation is not ("issue" or "rotate" or "revoke") ||
            (operation!="issue")!=keyId.HasValue || keyId.HasValue!=form.ContainsKey("keyId") ||
            form["keyId"].Count>1 || new[]{"projectId","version","keyVersion","requestId","operation"}.Any(k=>form[k].Count!=1))
            return BadRequest();
        var offer=await store.MemberKeyAsync(Member,SessionVersion,version,projectId,keyId,keyVersion,requestId,operation=="revoke");
        if(offer is null)
        {
            Response.StatusCode=409;
            TempData["Notice"]=WebText.T("密钥或授权已变化，请核对后重试。","Key or access changed. Review and retry.");
            return await OnGetAsync();
        }
        if(operation=="revoke")
        {
            TempData["Notice"]=WebText.T("密钥及其目录凭据已撤销。","Key and its folder credentials revoked.");
            return RedirectToPage("/MemberHome");
        }
        var result=await OnGetAsync();
        if(result is not PageResult) return result;
        Selected=Projects.SingleOrDefault(p=>p.ProjectId==projectId && p.KeyId==offer.Id && p.KeyVersion==keyVersion+1);
        if(Selected is null)
        {
            Response.StatusCode=409;
            TempData["Notice"]=WebText.T("签发后密钥已变化，请再次核对。","The issued key changed. Check the current key.");
        }
        else Token=offer.Token;
        return result;
    }

    public async Task<IActionResult> OnPostPasswordAsync()
    {
        var form=await Request.ReadFormAsync();
        var password=form["newPassword"].ToString();
        if(new[]{"currentPassword","newPassword","confirmPassword"}.Any(k=>form[k].Count!=1)) return BadRequest();
        if(!CoreStore.IsValidPassword(password) || password!=form["confirmPassword"].ToString())
            PasswordError=WebText.T("请核对两次新密码输入，长度应为 12 至 128 个字符。","Use matching passwords of 12 to 128 characters.");
        else if(!await store.ChangeMemberPasswordAsync(Member,SessionVersion,form["currentPassword"].ToString(),password))
            PasswordError=WebText.T("请核对当前密码，确保新旧密码不同。","Check your current password and choose a different new password.");
        else
        {
            TempData["Notice"]=WebText.T("密码已修改，请重新登录。","Password changed. Sign in again.");
            return await OnPostLogoutAsync();
        }
        Response.StatusCode=400;
        return await OnGetAsync();
    }

    public async Task<IActionResult> OnPostLogoutAsync()
    {
        await HttpContext.SignOutAsync(MemberSession.Scheme);
        return RedirectToPage("/Login");
    }
}
