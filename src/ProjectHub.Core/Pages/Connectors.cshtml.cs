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
    // Each grant keeps its own history ID after removal or reauthorization.
    // The key ID stays stable for installation, editing and full revocation.
    public sealed record KeyView(Guid Id, string Name, long Version,
        IReadOnlyList<ManagedConnector> Active, IReadOnlyList<ManagedConnector> Visible)
    {
        public bool RequiresProject => Visible.Any(g => g.RequiresProject);
    }
    public IReadOnlyList<KeyView> Keys { get; private set; } = [];
    public KeyView? Editing { get; private set; }
    public KeyView? Configured { get; private set; }
    public IReadOnlyDictionary<Guid, string> Permissions { get; private set; } = new Dictionary<Guid, string>();
    public Guid? ProjectId { get; private set; }
    public Guid RequestId { get; } = Guid.NewGuid();
    public string Name { get; private set; } = "";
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
    public string LauncherFile => $"nodicarta-{RemoteMemory.CoreVersion}.tgz";
    private string LauncherPath => Path.Combine(AppContext.BaseDirectory, "launcher-dist", LauncherFile);
    public bool HasLauncherPackage => System.IO.File.Exists(LauncherPath);
    public IActionResult OnGetLauncher() => HasLauncherPackage
        ? PhysicalFile(LauncherPath, "application/gzip", LauncherFile) : NotFound();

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

    public async Task<IActionResult> OnGetAsync(Guid? projectId = null, Guid? connectorId = null, Guid? receiptId = null,
        Guid? editKey = null)
    {
        if (!ModelState.IsValid || (receiptId.HasValue && !connectorId.HasValue)) return BadRequest();
        Projects = await store.ListProjectsAsync(OwnerId);
        if (projectId.HasValue && !Projects.Any(p => p.ProjectId == projectId)) return NotFound();
        ProjectId = projectId;
        var grants = await store.ListConnectorsAsync(OwnerId, null);
        Keys = grants.GroupBy(g => g.KeyId)
            .Select(group => new KeyView(group.Key, group.First().Name, group.First().KeyVersion,
                group.Where(g => g.RevokedAt is null).ToList(),
                group.Where(g => !projectId.HasValue || g.ProjectId == projectId).ToList()))
            .Where(key => key.Visible.Count > 0)
            .OrderBy(key => key.Visible.All(g => g.RevokedAt.HasValue))
            .ThenByDescending(key => key.Visible.Max(g => g.CreatedAt)).ToList();
        if (editKey.HasValue)
        {
            Editing = Keys.SingleOrDefault(k => k.Id == editKey && k.Active.Count > 0);
            if (Editing is null) return NotFound();
            Permissions = Editing.Active.ToDictionary(g => g.ProjectId, g => g.AccessMode);
        }
        else if ((projectId ?? (Projects.Count == 1 ? Projects[0].ProjectId : (Guid?)null)) is Guid preselect)
            Permissions = new Dictionary<Guid, string> { [preselect] = "readOnly" };
        var root = configuration["ProjectHub:PublicUrl"];
        Endpoint = string.IsNullOrWhiteSpace(root)
            ? UriHelper.BuildAbsolute(Request.Scheme, Request.Host, Request.PathBase, "/mcp")
            : new Uri(new Uri(root), "/mcp").AbsoluteUri;
        PrepareLauncherLogin();
        if (connectorId.HasValue)
        {
            Selected = grants.FirstOrDefault(c => c.Id == connectorId.Value && (!projectId.HasValue || c.ProjectId == projectId));
            if (Selected is null) return NotFound();
            Handoff = await store.GetConnectorHandoffAsync(OwnerId, Selected.ProjectId, Selected.Id);
            SetInstructions(ConfigurationKey(Selected.KeyId), Selected.ProjectId, Selected.AccessMode,
                Selected.RevokedAt is null, Selected.RequiresProject);
            if (receiptId.HasValue)
            {
                RequestedReceipt = await store.GetConnectorReceiptAsync(OwnerId, Selected.ProjectId, Selected.Id, receiptId.Value);
                if (RequestedReceipt is null) return NotFound();
            }
        }
        return Page();
    }

    // Preserve the original single-project POST without allowing a mixed or
    // partial request to drop a project or apply permissions to the wrong ID.
    private IReadOnlyList<ConnectorPermission> ReadPermissions(bool allowLegacy = false)
    {
        var form = Request.Form;
        var legacy = form.ContainsKey("projectId") || form.ContainsKey("accessMode");
        if (legacy && (!allowLegacy || form.ContainsKey("projectIds") || form.ContainsKey("accessModes")))
            throw new ArgumentException();
        var projects = form[legacy ? "projectId" : "projectIds"];
        var modes = form[legacy ? "accessMode" : "accessModes"];
        if (projects.Count is 0 or > 256 || projects.Count != modes.Count || (legacy && projects.Count != 1))
            throw new ArgumentException();
        var permissions = new List<ConnectorPermission>(projects.Count);
        for (var i = 0; i < projects.Count; i++)
        {
            if (!Guid.TryParseExact(projects[i], "D", out var id)) throw new ArgumentException();
            permissions.Add(new(id, modes[i]!));
        }
        return permissions;
    }

    public async Task<IActionResult> OnPostCreateAsync([FromForm] string? name, [FromForm] Guid requestId)
    {
        Name = name?.Trim() ?? "";
        try
        {
            if (!ModelState.IsValid || Request.Form["requestId"].Count != 1) return BadRequest();
            var permissions = ReadPermissions(allowLegacy:true);
            var offer = await store.IssueConnectorAsync(OwnerId, AdminSession.Version(User), Name, permissions, requestId);
            if (offer is null)
            {
                Response.StatusCode = StatusCodes.Status409Conflict;
                Error = WebText.T("请求已处理或项目不可用，请核对连接器列表。", "Request already processed or project unavailable. Check your connectors.");
                return await OnGetAsync();
            }

            var first = permissions[0];
            var page = await OnGetAsync(permissions.Count == 1 ? first.ProjectId : null);
            Configured = Keys.Single(k => k.Id == offer.Id);
            // Only this POST response carries the secret. Never put it in a redirect, cookie or URL.
            Token = offer.Token;
            var key = ConfigurationKey(offer.Id);
            SetInstructions(key, first.ProjectId, first.AccessMode, true, Configured.RequiresProject);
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
            Error = WebText.T("请填写 1 至 120 个字符的名称，选择 1 至 256 个项目并分别设置权限。",
                "Enter a name of 1–120 characters and set access for 1–256 projects.");
            return await OnGetAsync();
        }
        catch (UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
    }

    public async Task<IActionResult> OnPostUpdateAsync([FromForm] Guid keyId, [FromForm] long keyVersion,
        [FromQuery] Guid? projectId = null)
    {
        if (!ModelState.IsValid || keyId == Guid.Empty || keyVersion < 1 || Request.Form["keyId"].Count != 1 ||
            Request.Form["keyVersion"].Count != 1) return BadRequest();
        try
        {
            var permissions = ReadPermissions();
            if (!await store.UpdateConnectorAsync(OwnerId, AdminSession.Version(User), keyId, keyVersion, permissions))
            {
                Response.StatusCode = StatusCodes.Status409Conflict;
                UpdateError = WebText.T("权限已变更或项目不可用。未保存本次修改，请核对最新授权。",
                    "Access changed or a project is unavailable. Nothing was saved. Review the current grants.");
                return await OnGetAsync(projectId);
            }
            TempData["Notice"] = WebText.T("已保存项目权限，请重新连接 MCP。启动器可用 nodicarta projects 刷新项目，权限变更的目录需核对后重新绑定。",
                "Access saved. Reconnect MCP. Use nodicarta projects to refresh the launcher and rebind folders with changed permissions.");
            return RedirectToPage("/Connectors", new { projectId });
        }
        catch (ArgumentException)
        {
            Response.StatusCode = StatusCodes.Status400BadRequest;
            UpdateError = WebText.T("请选择 1 至 256 个不同项目并分别设置权限。",
                "Select 1–256 distinct projects and set their permissions.");
            return await OnGetAsync(projectId);
        }
        catch (UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
    }

    public string? UpdateError { get; private set; }

    private void SetInstructions(string key, Guid projectId, string accessMode, bool active, bool requiresProject)
    {
        ProjectInstructions = ProjectGuidance.For(key, accessMode, requiresProject);
        SkillInstructions = ProjectGuidance.WithSkill(key, accessMode, requiresProject);
        if (!active) return;
        var tokenVariable = key.ToUpperInvariant() + "_TOKEN";
        // Only server-generated identifiers belong in the prompt, never names or credentials.
        if (requiresProject)
        {
            SetupPrompt = WebText.T(
                $"请保留已有配置，按当前客户端的格式接入 Nodicarta 远程 MCP「{key}」（Streamable HTTP，{Endpoint}），通过客户端密钥设置或环境变量 {tokenVariable} 提供 Authorization: Bearer <令牌>，缺少令牌时引导我私下填写，勿在聊天中索取或显示令牌，接入后仅调用 list_projects 列出项目和权限供我核对，后续操作按目标项目显式传 projectId，目标不明确时先询问，无法配置或需重启时请停下并说明。",
                $"Add the Nodicarta MCP server {key} (Streamable HTTP, {Endpoint}), keep other settings, use the client's secret store or {tokenVariable} for Authorization: Bearer <token>, have me enter it privately without asking for it in chat, and only call list_projects to show the projects and permissions for verification. Pass the intended projectId on later calls and ask if ambiguous. Report unsupported setup or an outstanding restart.");
            return;
        }
        SetupPrompt = WebText.T(
            $"请保留已有配置，按当前客户端的格式为本项目接入 Nodicarta 远程 MCP「{key}」（Streamable HTTP，{Endpoint}），通过客户端密钥设置或环境变量 {tokenVariable} 提供 Authorization: Bearer <令牌>，缺少令牌时引导我私下填写，勿在聊天中索取或显示令牌，接入后仅调用 list_projects 核对 projectId={projectId:D} 和 accessMode={accessMode}，无法配置、需要重启或核对不符时请停下并说明。",
            $"Add the Nodicarta remote MCP server {key} (Streamable HTTP, {Endpoint}) for this project using this client's format, preserve existing settings, use the client's secret store or {tokenVariable} for Authorization: Bearer <token>, direct me to enter any missing token privately without requesting or printing it in chat, then call only list_projects to verify projectId={projectId:D} and accessMode={accessMode}, stopping to report any unsupported setup, required restart or mismatch.");
    }

    private static string ConfigurationKey(Guid connector) => "nodicarta_" + AdminUi.Short(connector);

    public async Task<IActionResult> OnPostRevokeAsync([FromForm] Guid connectorId, Guid? projectId = null)
    {
        if (!ModelState.IsValid || connectorId == Guid.Empty || Request.Form["connectorId"].Count != 1) return BadRequest();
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
