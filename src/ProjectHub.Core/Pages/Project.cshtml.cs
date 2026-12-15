using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

[Authorize]
public sealed class ProjectModel(CoreStore store) : PageModel
{
    public ProjectShellView Project { get; private set; } = null!;
    public string Tab { get; private set; } = "knowledge";
    public Guid? Subject { get; private set; }
    public long? Version { get; private set; }
    public JsonElement Detail { get; private set; }
    public IReadOnlyList<AdminReference> References { get; private set; } = [];
    public AdminKnowledgeImpact? Impact { get; private set; }
    public IReadOnlyList<AdminResource> Resources { get; private set; } = [];
    public ActivityPanel? Activity { get; private set; }
    public string Search { get; private set; } = "";
    public int Number { get; private set; }
    public long TotalCount { get; private set; }

    public async Task<IActionResult> OnGetAsync(Guid id, string tab = "knowledge", Guid? objectId = null, long? version = null,
        string? q = null, int number = 1, string view = "all", string? source = null, string[]? client = null,
        string[]? action = null, string[]? result = null, string? since = null, string? until = null, long? before = null)
    {
        if (!ModelState.IsValid || number < 1 || number > 1_000_000 || version <= 0 || q?.Length>512 ||
            (objectId.HasValue && tab is not ("knowledge" or "assets")) || (version.HasValue && !objectId.HasValue) ||
            tab is not ("knowledge" or "assets" or "activity")) return BadRequest();
        var owner = AdminSession.OwnerId(User);
        var project = await store.GetProjectShellAsync(owner, id);
        if (project is null) return NotFound();
        Project = project;
        Tab = tab;
        Number = number;
        Subject = objectId;
        Search = q?.Trim() ?? "";
        if (Tab is "knowledge" or "assets")
        {
            var assets = Tab == "assets";
            if (Subject is Guid resource)
            {
                var details = await store.AdminResourceVersionAsync(owner,id,assets,resource,version);
                if (details is null) return NotFound();
                Detail = details.Value;
                Version = Detail.GetProperty("version").GetInt64();
                References = await store.AdminReferencesAsync(owner,id,assets,resource,Version.Value);
                if (!assets) Impact = await store.AdminKnowledgeImpactAsync(owner, id, resource);
            }
            (Resources, TotalCount) = await store.AdminResourcesAsync(owner,id,assets,Subject,Search,AdminUi.Offset(number),AdminUi.PageSize);
            store.ObserveAdminResource(owner,id,assets,Subject,Version,Resources.Count);
        }
        else if (Tab == "activity")
        {
            Guid? connectorId = null, historicalSourceId = null;
            if (source?.StartsWith("connector:", StringComparison.Ordinal) == true && Guid.TryParse(source[10..], out var connector))
                connectorId = connector;
            else if (Guid.TryParse(source, out var previous))
                historicalSourceId = previous;
            else if (!string.IsNullOrEmpty(source))
                return BadRequest();
            Activity = await ActivityQuery.ReadAsync(store, owner, id, historicalSourceId, view, client, action, result, since, until, before, connectorId, number);
            if (Activity is null) return BadRequest();
        }
        return Page();
    }

    public async Task<IActionResult> OnGetPreviewAsync(Guid id, Guid assetId, int version)
    {
        if (!ModelState.IsValid || version < 1) return BadRequest();
        var file = await store.AdminFileAsync(AdminSession.OwnerId(User), id, assetId, version);
        if (file is null || !AdminUi.IsPreviewableImage(file.Value.ContentType)) return NotFound();
        Response.Headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        Response.Headers["Cache-Control"] = "no-store";
        Response.Headers["Content-Disposition"] = "inline";
        return File(file.Value.Content, file.Value.ContentType);
    }

    public async Task<IActionResult> OnGetDownloadAsync(Guid id, Guid assetId, int version)
    {
        if (!ModelState.IsValid || version < 1) return BadRequest();
        var file = await store.AdminFileAsync(AdminSession.OwnerId(User),id,assetId,version);
        if (file is null) return NotFound();
        store.ObserveAdminResource(AdminSession.OwnerId(User),id,true,assetId,version,null,download:true);
        return File(file.Value.Content,"application/octet-stream",file.Value.Name);
    }
}

internal static class ActivityQuery
{
    public static async Task<ActivityPanel?> ReadAsync(CoreStore store, Guid owner, Guid? project, Guid? historicalSourceId, string view,
        string[]? client, string[]? action, string[]? result, string? since, string? until, long? before, Guid? connector = null, int number = 1)
    {
        if (view is not ("important" or "all" or "reads" or "errors" or "security") || before <= 0 ||
            !Valid(client,64) || !Valid(action,120) || !Valid(result,80)) return null;
        if (!ReadDay(since,out var from) || !ReadDay(until,out var end) || from > end) return null;
        client = Normalize(client).Select(ActivityClientNames.Product).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        action = Normalize(action);
        result = Normalize(result);
        var page = await store.ListActivityAsync(owner,project,historicalSourceId,view,client,action,from,end?.AddDays(1),before,AdminUi.PageSize,result,connector,number);
        var options = await store.ActivityFiltersAsync(owner, project, view == "security" ? "security" : "all");
        var sources = await store.HistoricalSourcesAsync(owner, options.HistoricalSourceIds);
        return new(page.Rows,await store.GetActivityCoverageAsync(),project,historicalSourceId,view,
            new("client",WebText.T("客户端","Client"),WebText.T("全部客户端","All clients"),options.Clients,client,AdminUi.ClientName,StringComparer.OrdinalIgnoreCase),
            new("action",WebText.T("动作","Action"),WebText.T("全部动作","All actions"),options.Actions,action,AdminUi.Action,StringComparer.Ordinal),
            new("result",WebText.T("结果","Result"),WebText.T("全部结果","All results"),options.Results,result,AdminUi.Reason,StringComparer.Ordinal),
            since,until,before,page.Number,page.TotalCount,sources,connector,project.HasValue ? await store.ListConnectorsAsync(owner,project) : []);
    }

    private static bool Valid(string[]? values, int length) =>
        values is null || values.Length <= 128 && values.All(v => v is null || v.Length <= length);

    private static string[] Normalize(string[]? values) =>
        values?.Where(v => !string.IsNullOrWhiteSpace(v)).Select(v => v.Trim()).Distinct().ToArray() ?? [];

    private static bool ReadDay(string? value, out DateTimeOffset? date)
    {
        date = null;
        if (string.IsNullOrEmpty(value)) return true;
        if (!DateOnly.TryParseExact(value,"yyyy-MM-dd",out var parsed) || parsed == DateOnly.MaxValue) return false;
        date = new DateTimeOffset(parsed.ToDateTime(TimeOnly.MinValue,DateTimeKind.Utc));
        return true;
    }
}
