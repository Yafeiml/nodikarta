using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

[AllowAnonymous]
public sealed class MemberJoinModel(CoreStore store) : PageModel
{
    public string? Error { get; private set; }
    public string Username { get; private set; }="";

    public async Task<IActionResult> OnPostAsync()
    {
        var form=await Request.ReadFormAsync();
        Username=form["username"].ToString().Trim();
        var password=form["password"].ToString();
        if(!CoreStore.IsValidPassword(password) || form["password"].Count!=1)
            Error=WebText.T("密码长度应为 12 至 128 个字符。","Use a password of 12 to 128 characters.");
        else if(form["confirmPassword"].Count!=1 || password!=form["confirmPassword"].ToString())
            Error=WebText.T("两次输入的密码不一致。","The passwords do not match.");
        else if(form["username"].Count!=1 || form["code"].Count!=1 ||
            !await store.JoinTeamAsync(Username,form["code"].ToString().Trim(),password))
            Error=WebText.T("账号或邀请码不正确，或邀请已失效。","Username or code incorrect, or the invitation is no longer valid.");
        else
        {
            TempData["Notice"]=WebText.T("账号已激活，请登录。","Account activated. Sign in to continue.");
            return RedirectToPage("/Login");
        }
        Response.StatusCode=400;
        return Page();
    }
}
