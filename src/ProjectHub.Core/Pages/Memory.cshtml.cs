using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

public sealed class MemoryModel(CoreStore store) : PageModel
{
    public AdminProject Project { get; private set; } = null!;
    public List<MemoryReview> Checks { get; private set; } = [];
    internal List<MemoryProposal> Proposals { get; private set; } = [];
    public int Number { get; private set; }
    public int ReviewPage { get; private set; }
    public Guid? OpenAfter { get; private set; }
    public JsonElement Overview { get; private set; }
    public string? Error { get; private set; }

    public async Task<IActionResult> OnGetAsync(Guid projectId, int number = 1, int reviewPage = 1, Guid? openAfter = null)
    {
        if (!ModelState.IsValid || number is < 1 or > 1000000 || reviewPage is < 1 or > 1000000) return BadRequest();
        var owner = AdminSession.OwnerId(User);
        var project = (await store.AdminProjectsAsync(owner, "", 0, 1, projectId)).FirstOrDefault();
        if (project is null) return NotFound();
        Project = project;
        Number = number;
        ReviewPage = reviewPage;
        OpenAfter = openAfter;
        try
        {
            Overview = await store.GetAdminOverviewAsync(owner, projectId, openAfter);
        }
        catch (MemoryApiError error) when (error.Status == 404)
        {
            return NotFound();
        }
        Proposals = await store.PendingProposalsAsync(owner, projectId, (reviewPage - 1) * 10);
        Checks = await store.GetMemoryChecksAsync(owner, projectId, (number - 1) * 30);
        return Page();
    }

    public async Task<IActionResult> OnPostReviewAsync([FromForm] Guid projectId, [FromForm] Guid connectorId,
        [FromForm] Guid requestId, [FromForm] string decision, [FromForm] int reviewPage = 1)
    {
        if (!ModelState.IsValid || projectId == Guid.Empty || connectorId == Guid.Empty || requestId == Guid.Empty ||
            decision is not ("approve" or "reject") || reviewPage is < 1 or > 1000000)
            return BadRequest();
        try
        {
            var status = await store.ReviewProposalAsync(AdminSession.OwnerId(User), AdminSession.Version(User),
                projectId, connectorId, requestId, decision == "approve");
            if (status is "saved" or "rejected")
            {
                TempData["Notice"] = status == "saved"
                    ? WebText.T("已确认并保存项目知识。", "Approved and saved to project knowledge.")
                    : WebText.T("已拒绝这项提议。", "Proposal rejected.");
                return RedirectToPage("/Memory", new { projectId, reviewPage });
            }
            Error = status switch
            {
                "version_conflict" => WebText.T("原条目已更新，提议仍待复核。请核对最新版本和依据。",
                    "The original entry changed. Review the latest version and evidence before proceeding."),
                "forbidden" => WebText.T("提交方已失去写入权限，无法批准这项提议。",
                    "The originating connector no longer has write access. Approval is blocked."),
                _ => WebText.T("提议暂时无法保存，请核对版本和依据。", "Could not save this proposal. Check the version and evidence.")
            };
            Response.StatusCode = StatusCodes.Status409Conflict;
            return await OnGetAsync(projectId, reviewPage: reviewPage);
        }
        catch (UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
        catch (KeyNotFoundException)
        {
            return NotFound();
        }
    }
}
