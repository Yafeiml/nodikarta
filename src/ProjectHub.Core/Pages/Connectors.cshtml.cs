using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace ProjectHub.Core.Pages;

[Authorize]
public sealed class ConnectorsModel(CoreStore store, IConfiguration configuration) : PageModel
{
    private static readonly JsonSerializerOptions ConfigJson = new() { WriteIndented = true };
    public IReadOnlyList<ProjectEntry> Projects { get; private set; } = [];
    public IReadOnlyList<ManagedConnector> Connectors { get; private set; } = [];
    public Guid? ProjectId { get; private set; }
    public Guid RequestId { get; } = Guid.NewGuid();
    public string Name { get; private set; } = "";
    public string AccessMode { get; private set; } = "readOnly";
    public string? Error { get; private set; }
    public string? Token { get; private set; }
    public string? McpConfig { get; private set; }
    public string? SetupPrompt { get; private set; }
    public string? ProjectInstructions { get; private set; }
    public string? SkillInstructions { get; private set; }
    public ManagedConnector? Selected { get; private set; }
    public ConnectorHandoff? Handoff { get; private set; }
    public ConnectorReceipt? RequestedReceipt { get; private set; }
    public string Endpoint { get; private set; } = "";
    public string? LauncherEndpoint { get; private set; }
    public bool ConfirmLanHttp { get; private set; }

    private void PrepareLauncherLogin()
    {
        // Never paste an arbitrary request host or an unsupported URL into a shell command.
        if (!Uri.TryCreate(Endpoint, UriKind.Absolute, out var uri) || uri.Scheme is not ("https" or "http") ||
            uri.Port == 0 || uri.PathAndQuery != "/mcp" ||
            uri.UserInfo.Length != 0 || uri.Fragment.Length != 0 ||
            uri.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6)) return;
        if (uri.Scheme == Uri.UriSchemeHttp && uri.Host is not ("localhost" or "127.0.0.1" or "[::1]"))
        {
            if (!System.Net.IPAddress.TryParse(uri.Host, out var ip) ||
                ip.GetAddressBytes() is not ([10, _, _, _] or [172, >= 16 and <= 31, _, _] or [192, 168, _, _])) return;
            ConfirmLanHttp = true;
        }
        LauncherEndpoint = uri.AbsoluteUri;
    }

    private Guid OwnerId => AdminSession.OwnerId(User);

    public IActionResult OnGetSkill() => File(NodicartaSkill.Archive(), "application/zip", "nodicarta-skill.zip");

    public async Task<IActionResult> OnGetAsync(Guid? projectId = null, Guid? connectorId = null, Guid? receiptId = null)
    {
        if (!ModelState.IsValid || (receiptId.HasValue && !connectorId.HasValue)) return BadRequest();
        Projects = await store.ListProjectsAsync(OwnerId);
        if (projectId.HasValue && !Projects.Any(p => p.ProjectId == projectId)) return NotFound();
        ProjectId = projectId;
        Connectors = await store.ListConnectorsAsync(OwnerId, projectId);
        var root = configuration["ProjectHub:PublicUrl"];
        Endpoint = string.IsNullOrWhiteSpace(root)
            ? UriHelper.BuildAbsolute(Request.Scheme, Request.Host, Request.PathBase, "/mcp")
            : new Uri(new Uri(root), "/mcp").AbsoluteUri;
        PrepareLauncherLogin();
        if (connectorId.HasValue)
        {
            Selected = Connectors.FirstOrDefault(c => c.Id == connectorId.Value);
            if (Selected is null) return NotFound();
            Handoff = await store.GetConnectorHandoffAsync(OwnerId, Selected.ProjectId, Selected.Id);
            SetInstructions(ConfigurationKey(Selected.Id), Selected.ProjectId, Selected.AccessMode, Selected.RevokedAt is null);
            if (receiptId.HasValue)
            {
                RequestedReceipt = await store.GetConnectorReceiptAsync(OwnerId, Selected.ProjectId, Selected.Id, receiptId.Value);
                if (RequestedReceipt is null) return NotFound();
            }
        }
        return Page();
    }

    public async Task<IActionResult> OnPostCreateAsync([FromForm] string? name, [FromForm] Guid projectId,
        [FromForm] string accessMode, [FromForm] Guid requestId)
    {
        Name = name?.Trim() ?? "";
        AccessMode = accessMode;
        try
        {
            if (!ModelState.IsValid) throw new ArgumentException();
            var offer = await store.IssueConnectorAsync(OwnerId, AdminSession.Version(User), projectId, Name, AccessMode, requestId);
            if (offer is null)
            {
                Response.StatusCode = StatusCodes.Status409Conflict;
                Error = WebText.T("请求已处理或项目不可用，请核对连接器列表。", "Request already processed or project unavailable. Check your connectors.");
                return await OnGetAsync();
            }

            var page = await OnGetAsync(projectId);
            // Only this POST response carries the secret. Never put it in a redirect, cookie or URL.
            Token = offer.Token;
            var key = ConfigurationKey(offer.Id);
            SetInstructions(key, projectId, AccessMode, true);
            McpConfig = JsonSerializer.Serialize(new
            {
                mcpServers = new Dictionary<string, object>
                {
                    [key] = new { type = "http", url = Endpoint, headers = new { Authorization = "Bearer " + Token } }
                }
            }, ConfigJson);
            return page;
        }
        catch (ArgumentException)
        {
            Response.StatusCode = StatusCodes.Status400BadRequest;
            Error = WebText.T("请填写 1 至 120 个字符的名称，选择项目和权限。",
                "Enter a name of 1–120 characters and select a project and access level.");
            return await OnGetAsync();
        }
        catch (UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
    }

    private void SetInstructions(string key, Guid projectId, string accessMode, bool active)
    {
        ProjectInstructions = ProjectGuidance.For(key, accessMode);
        SkillInstructions = ProjectGuidance.WithSkill(key, accessMode);
        if (!active) return;
        var tokenVariable = key.ToUpperInvariant() + "_TOKEN";
        // Only server-generated identifiers belong in the prompt, never names or credentials.
        SetupPrompt = WebText.T(
            $"请保留已有配置，按当前客户端的格式为本项目接入 Nodicarta 远程 MCP「{key}」（Streamable HTTP，{Endpoint}），通过客户端密钥设置或环境变量 {tokenVariable} 提供 Authorization: Bearer <令牌>，缺少令牌时引导我私下填写，勿在聊天中索取或显示令牌，接入后仅调用 list_projects 核对 projectId={projectId:D} 和 accessMode={accessMode}，无法配置、需要重启或核对不符时请停下并说明。",
            $"Add the Nodicarta remote MCP server {key} (Streamable HTTP, {Endpoint}) for this project using this client's format, preserve existing settings, use the client's secret store or {tokenVariable} for Authorization: Bearer <token>, direct me to enter any missing token privately without requesting or printing it in chat, then call only list_projects to verify projectId={projectId:D} and accessMode={accessMode}, stopping to report any unsupported setup, required restart or mismatch.");
    }

    private static string ConfigurationKey(Guid connector) => "nodicarta_" + AdminUi.Short(connector);

    public async Task<IActionResult> OnPostRevokeAsync([FromForm] Guid connectorId, Guid? projectId = null)
    {
        if (!ModelState.IsValid || connectorId == Guid.Empty) return BadRequest();
        try
        {
            var revoked = await store.RevokeConnectorAsync(OwnerId, AdminSession.Version(User), connectorId);
            TempData["Notice"] = revoked
                ? WebText.T("连接器已撤销。", "Connector revoked.")
                : WebText.T("连接器已撤销或不可用。", "Connector already revoked or unavailable.");
            return RedirectToPage("/Connectors", new { projectId });
        }
        catch (UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
    }
}
