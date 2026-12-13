using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

[Authorize]
public sealed class AccessPreviewModel(CoreStore store) : PageModel
{
    public Guid? KeyId { get; private set; }
    public Guid? MemberId { get; private set; }
    public string Keyword { get; private set; }="";
    public AccessPreview Preview { get; private set; }=null!;

    public Task<IActionResult> OnGetAsync([FromQuery] Guid? keyId,[FromQuery] Guid? memberId,[FromQuery] Guid? projectId) =>
        LoadAsync(keyId,memberId,projectId,null);

    // Search terms are never part of the URL or copied into return links.
    public Task<IActionResult> OnPostAsync([FromQuery] Guid? keyId,[FromQuery] Guid? memberId,
        [FromQuery] Guid? projectId,[FromForm] string? keyword) =>
        LoadAsync(keyId,memberId,projectId,keyword);

    private async Task<IActionResult> LoadAsync(Guid? keyId,Guid? memberId,Guid? projectId,string? keyword)
    {
        if (!ModelState.IsValid || keyId.HasValue==memberId.HasValue || keyId==Guid.Empty ||
            memberId==Guid.Empty || projectId==Guid.Empty ||
            Request.Query.Any(p=>p.Value.Count!=1 || p.Key is not ("keyId" or "memberId" or "projectId")) ||
            (HttpMethods.IsPost(Request.Method) && (!projectId.HasValue || Request.Form["keyword"].Count!=1)) ||
            keyword?.Length>512 || keyword?.Any(char.IsControl)==true)
            return BadRequest();
        var query=keyword?.Trim()??"";
        var result=await store.PreviewAccessAsync(AdminSession.OwnerId(User),AdminSession.Version(User),
            keyId,memberId,projectId,query);
        if(result is null) return NotFound();
        KeyId=keyId;
        MemberId=memberId;
        Keyword=query;
        Preview=result;
        return Page();
    }
}
