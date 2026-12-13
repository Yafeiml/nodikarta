using System.ComponentModel;
using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Unicode;
using Microsoft.AspNetCore.Http.Features;
using ModelContextProtocol;
using ModelContextProtocol.AspNetCore;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace ProjectHub.Core;

internal static class RemoteMemory
{
    internal static readonly string CoreVersion = typeof(RemoteMemory).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0]
        ?? typeof(RemoteMemory).Assembly.GetName().Version!.ToString(3);

    public static void AddRemoteMemory(this IServiceCollection services)
    {
        services.AddScoped(provider => provider.GetRequiredService<IHttpContextAccessor>().HttpContext!
            .Features.Get<ProjectAccess>() ?? throw new InvalidOperationException("Connector required"));
        services.AddScoped(provider => provider.GetRequiredService<IHttpContextAccessor>().HttpContext!
            .Features.Get<ConnectorSession>() ?? throw new InvalidOperationException("Connector required"));
        services.AddMcpServer(options =>
        {
            options.ServerInfo = new() { Name = "nodicarta", Title = "Nodicarta Core",
                Version = CoreVersion };
            options.ServerInstructions = ProjectGuidance.ServerInstructions;
        })
        .WithHttpTransport(options => options.SessionMode = HttpServerSessionMode.Stateless)
        // Some hosts give the model content[].text as-is, without another JSON
        // decode. Keep names readable there and retain the default HTML escapes.
        .WithTools<MemoryTools>(new JsonSerializerOptions(McpJsonUtilities.DefaultOptions)
        {
            Encoder = JavaScriptEncoder.Create(UnicodeRanges.All)
        })
        .WithRequestFilters(filters =>
        {
            filters.AddListToolsFilter(next => async (request, ct) =>
            {
                var activity = request.Services!.GetRequiredService<IHttpContextAccessor>().HttpContext!
                    .Features.Get<CoreActivityRequest>()!;
                activity.Action = "connector.discover";
                activity.IsRead = true;
                var response = await next(request, ct);
                var session = request.Services!.GetRequiredService<ConnectorSession>();
                var store = request.Services!.GetRequiredService<CoreStore>();
                var writers = session.Grants.Where(g => g.AccessMode == "readWrite").ToList();
                if (!writers.Any(g => store.ReviewEnabled(g.ProjectId)))
                    response.Tools = response.Tools.Where(t => t.Name != "queue_memory_review").ToList();
                if (writers.Count==0)
                    response.Tools = response.Tools.Where(t => t.Annotations?.ReadOnlyHint == true).ToList();
                if (session.RequiresProject)
                    response.Tools = response.Tools.Select(WithProjectSelector).ToList();
                activity.MatchCount = response.Tools.Count;
                return response;
            });
            filters.AddCallToolFilter(next => async (request, ct) =>
            {
                var activity = request.Services!.GetRequiredService<IHttpContextAccessor>().HttpContext!
                    .Features.Get<CoreActivityRequest>()!;
                activity.Action = request.Params?.Name switch
                {
                    "get_project_snapshot" => "knowledge.snapshot",
                    "get_memory_overview" => "memory.overview",
                    "get_knowledge_history" => "knowledge.history",
                    "verify_knowledge_quotes" => QuoteMatchCounts.Action,
                    "search_project_knowledge" => "knowledge.search",
                    "list_assets" => "asset.search",
                    "get_asset" => "asset.get",
                    "get_asset_decisions" => "asset.decisions",
                    "download_asset" => "asset.download",
                    "publish_asset" => "asset.publish",
                    "submit_knowledge_commit" => "knowledge.commit",
                    "propose_knowledge_change" => "memory.propose",
                    "queue_memory_review" => "memory.review",
                    "check_project_memory" => "memory.check",
                    "get_memory_receipt" => "memory.receipt",
                    _ => "connector.lookup"
                };
                activity.IsRead = activity.Action is not ("knowledge.commit" or "memory.check" or "asset.publish" or "memory.propose" or "memory.review");
                try
                {
                    var http = request.Services!.GetRequiredService<IHttpContextAccessor>().HttpContext!;
                    var session = request.Services!.GetRequiredService<ConnectorSession>();
                    if (request.Params is { Name: not "list_projects" } tool)
                    {
                        var grant = SelectProject(session,tool.Arguments);
                        SetActivity(activity,grant);
                        http.Features.Set(new ProjectAccess(session.Token,grant));
                        if (!activity.IsRead && grant.AccessMode != "readWrite")
                            throw new MemoryApiError(403,"forbidden","This project is read-only.");
                    }
                    else if (request.Params?.Arguments?.Count>0) throw InvalidProject();
                    if (request.Params is { Name: "get_knowledge_history", Arguments: { } args })
                    {
                        if (args.TryGetValue("verifyQuotes", out var excerpts) && excerpts.ValueKind != JsonValueKind.Null)
                            activity.Action = QuoteMatchCounts.Action;
                        NormalizeHistoryArguments(args);
                    }
                    if (request.Params is { Name: "verify_knowledge_quotes" } call)
                        ValidateQuoteArguments(call.Arguments);
                    var response = await next(request, ct);
                    if (response.IsError == true) activity.Failure ??= "invalid_argument";
                    return response;
                }
                catch (MemoryApiError error)
                {
                    activity.Failure = error.Code;
                    return new CallToolResult { IsError = true,
                        Content = [new TextContentBlock { Text = error.Code + " " + error.Message }] };
                }
                catch (Exception ex)
                {
                    // The MCP transport can serialize a binding exception as an HTTP 200 error frame.
                    activity.Failure ??= ex is ArgumentException or JsonException or McpException
                        ? "invalid_argument" : "service_error";
                    throw;
                }
            });
        });
    }

    // Tool descriptors are cached by the MCP SDK. Clone before decorating a
    // response, so a multi-project request never changes a single-project schema.
    private static Tool WithProjectSelector(Tool tool)
    {
        if(tool.Name=="list_projects") return tool;
        var json=JsonSerializer.SerializeToNode(tool,McpJsonUtilities.DefaultOptions)!.AsObject();
        var schema=json["inputSchema"]!.AsObject();
        var properties=schema["properties"]?.AsObject();
        if(properties==null) schema["properties"]=properties=new JsonObject();
        properties["projectId"]=new JsonObject
        {
            ["type"]="string", ["format"]="uuid",
            ["description"]="Required. Use the exact projectId from list_projects for the intended project. Ask if unclear."
        };
        var required=schema["required"]?.AsArray();
        if(required==null) schema["required"]=required=new JsonArray();
        required.Add("projectId");
        return json.Deserialize<Tool>(McpJsonUtilities.DefaultOptions)!;
    }

    private static MemoryApiError InvalidProject() =>
        new(400,"invalid_argument","Use list_projects and pass one exact projectId to each project tool.");

    private static ConnectorAccess SelectProject(ConnectorSession session,IDictionary<string,JsonElement>? args)
    {
        if(args!=null && args.TryGetValue("projectId",out var value))
        {
            if(value.ValueKind!=JsonValueKind.String || !value.TryGetGuid(out var id) || id==Guid.Empty)
                throw InvalidProject();
            var grant=session.Grants.SingleOrDefault(g=>g.ProjectId==id)
                ?? throw new MemoryApiError(403,"forbidden","Project not authorized.");
            args.Remove("projectId");
            return grant;
        }
        if(session.RequiresProject || session.Grants.Count!=1) throw InvalidProject();
        return session.Grants[0];
    }

    private static void SetActivity(CoreActivityRequest activity,ConnectorAccess grant)
    {
        activity.ConnectorId=grant.ConnectorId;
        activity.ProjectId=grant.ProjectId;
        activity.AccessMode=grant.AccessMode;
    }

    private static void ValidateQuoteArguments(IDictionary<string, JsonElement>? args)
    {
        // Do not silently ignore a conflicting itemId or version. This tool takes one revision key.
        if (args is not { Count: 2 } ||
            !args.TryGetValue("commitId", out var id) || id.ValueKind != JsonValueKind.String ||
            id.GetString() is not { Length: 36 } text || !Guid.TryParseExact(text, "D", out var commitId) ||
            commitId == Guid.Empty || !args.TryGetValue("quotes", out var quotes) ||
            quotes.ValueKind != JsonValueKind.String)
            throw new MemoryApiError(400, "invalid_argument",
                "Pass just commitId (copy the revision UUID from the snapshot or history) and quotes (one plain text string, one excerpt per line).");
    }

    // Some clients render v2 in the answer and pass it back verbatim, or serialize
    // a JSON array twice. Keep the advertised schema typed and reject ambiguous forms.
    private static void NormalizeHistoryArguments(IDictionary<string, JsonElement> args)
    {
        if (!args.TryGetValue("itemId", out var item) || item.ValueKind != JsonValueKind.String ||
            !item.TryGetGuid(out var itemId) || itemId == Guid.Empty)
            throw new MemoryApiError(400, "invalid_argument", "Copy itemId from the snapshot or search result.");
        var pinned = args.TryGetValue("version", out var version) && version.ValueKind != JsonValueKind.Null;
        if (pinned && version.ValueKind == JsonValueKind.String)
        {
            var text = version.GetString()!.AsSpan().Trim();
            if (text.Length > 0 && text[0] is 'V' or 'v') text = text[1..];
            if (text.Length is 0 or > 19 || text.ContainsAnyExceptInRange('0', '9') ||
                !long.TryParse(text, out var number) || number <= 0)
                throw CoreStore.InvalidHistoryCheck();
            args["version"] = JsonSerializer.SerializeToElement(number);
        }
        else if (pinned && (version.ValueKind != JsonValueKind.Number || !version.TryGetInt64(out var revision) || revision <= 0))
            throw CoreStore.InvalidHistoryCheck();
        if (!args.TryGetValue("verifyQuotes", out var input) || input.ValueKind == JsonValueKind.Null) return;
        if (!pinned) throw CoreStore.InvalidHistoryCheck();
        if (input.ValueKind == JsonValueKind.Array)
        {
            if (input.GetArrayLength() is < 1 or > 12 || input.EnumerateArray().Any(x => x.ValueKind != JsonValueKind.String))
                throw CoreStore.InvalidHistoryCheck();
            return;
        }
        if (input.ValueKind != JsonValueKind.String) throw CoreStore.InvalidHistoryCheck();
        var encoded = input.GetString()!;
        if (encoded.Length <= 10240)
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<JsonElement>(encoded);
                if (parsed.ValueKind == JsonValueKind.Array && parsed.GetArrayLength() is >= 1 and <= 12 &&
                    parsed.EnumerateArray().All(x => x.ValueKind == JsonValueKind.String))
                {
                    args["verifyQuotes"] = parsed;
                    return;
                }
            }
            catch (JsonException) { }
        }
        throw CoreStore.InvalidHistoryCheck();
    }

    public static void MapRemoteMemory(this WebApplication app)
    {
        app.UseWhen(ctx => ctx.Request.Path.StartsWithSegments("/mcp"), branch => branch.Use(async (context, next) =>
        {
            var headers = context.Request.Headers;
            if (headers.ContainsKey("Origin"))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }
            if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size)
                size.MaxRequestBodySize = 12 * 1024 * 1024;
            if (headers.Authorization.Count!=1 || !AuthenticationHeaderValue.TryParse(headers.Authorization, out var authorization)
                || !authorization.Scheme.Equals("Bearer", StringComparison.OrdinalIgnoreCase)
                || authorization.Parameter is not string token
                || await context.RequestServices.GetRequiredService<CoreStore>().AuthenticateConnectorAsync(token) is not { } session)
            {
                context.Response.Headers.WWWAuthenticate = "Bearer";
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }
            if(headers.TryGetValue("X-Nodicarta-Project",out var selected))
            {
                if(selected.Count!=1 || !Guid.TryParseExact(selected[0],"D",out var id)
                    || session.Grants.SingleOrDefault(g=>g.ProjectId==id) is not { } grant)
                {
                    context.Response.StatusCode=StatusCodes.Status403Forbidden;
                    return;
                }
                session=new(token,[grant],false);
            }
            context.Features.Set(session);
            if(session.Grants.Count==1) SetActivity(context.Features.Get<CoreActivityRequest>()!,session.Grants[0]);
            await next();
        }));
        app.MapMcp("/mcp");
    }
}

internal sealed class MemoryTools
{
    [McpServerTool(Name = "list_projects", ReadOnly = true), Description("List authorized projects, exact project IDs and per-project permissions. Never assume the first entry is intended.")]
    public static object Projects(ConnectorSession session) => session.Projects();

    [McpServerTool(Name = "get_project_snapshot", ReadOnly = true),
     Description("Start here for project questions and before saving a project decision. Pass the original task. Check truncated entries and their evidence in history.")]
    public static Task<object> Snapshot(CoreStore store, ProjectAccess scope, string task = "") =>
        store.ListCollaborationAsync(scope, "knowledge", task, view: "brief");

    [McpServerTool(Name = "get_memory_overview", ReadOnly = true),
     Description("Browse open handoffs, topics, scopes and possible inconsistencies in the authorized project. Follow openNextCursor until null to see all open handoffs. Check the source revisions before drawing conclusions.")]
    public static Task<JsonElement> Overview(CoreStore store, ProjectAccess scope,
        [Description("Leave empty for the latest 30 open items. Pass the previous result's openNextCursor for older open items.")] Guid? openAfter = null) =>
        store.GetOverviewAsync(scope, openAfter);

    [McpServerTool(Name = "queue_memory_review", Destructive = false, Idempotent = true),
     Description("When authorized for background review, send a short change summary and a source reference to the configured model for a draft. Never send secrets or full chats. Owner approval is required.")]
    public static Task<JsonElement> Queue(CoreStore store, ProjectAccess scope, Guid requestId,
        string summary, string evidence, Guid? itemId = null, long baseVersion = 0) =>
        store.QueueReviewAsync(scope, requestId, summary, evidence, itemId, baseVersion);

    [McpServerTool(Name = "search_project_knowledge", ReadOnly = true),
     Description("Search shared decisions, reasons and evidence using the original question or project terms. Weak matches require verification.")]
    public static Task<object> Search(CoreStore store, ProjectAccess scope, string query) =>
        store.ListCollaborationAsync(scope, "knowledge", query, view: "brief");

    [McpServerTool(Name = "get_knowledge_history", ReadOnly = true),
     Description("Read revisions and evidence by itemId. Check validity and scope. For exact phrases prefer verify_knowledge_quotes with the selected commitId. Omit verifyQuotes for ordinary reads.")]
    public static Task<object> History(CoreStore store, ProjectAccess scope, Guid itemId,
        [Description("Omit for all revisions. Specify a positive version to return just that revision.")] long? version = null,
        [Description("Optional, requires version. Supply 1-12 exact excerpts with units and negations, up to 128 characters each. Matches substrings in title, body, evidence and handoff only. Read quoteCheck.checks in input order.")] string[]? verifyQuotes = null) =>
        store.ListCollaborationAsync(scope, "history", itemId: itemId, version: version, verifyQuotes: verifyQuotes);

    [McpServerTool(Name = "verify_knowledge_quotes", ReadOnly = true),
     Description("Verify names, places, quantities and codes against ONE exact revision before answering. Returns the full revision and quoteCheck. Copy matchedText literally. Check conditions and negations in context. Use the source record to correct any misses.")]
    public static Task<object> VerifyKnowledgeQuotes(CoreStore store, ProjectAccess scope,
        [Description("Copy the revision's commitId from the snapshot, search or history.")] Guid commitId,
        [Description("One plain text string. Put each exact phrase on a separate line. 1-12 lines, up to 128 characters each. No bullets or JSON array.")] string quotes) =>
        store.VerifyKnowledgeQuotesAsync(scope, commitId, quotes);

    [McpServerTool(Name = "list_assets", ReadOnly = true), Description("Find project assets by name, purpose or tags.")]
    public static Task<object> Assets(CoreStore store, ProjectAccess scope, string? query = null, Guid? after = null, int limit = 20) =>
        store.ListAssetsAsync(scope, query, after, limit);

    [McpServerTool(Name = "get_asset", ReadOnly = true), Description("Inspect a pinned original or the most recently published version.")]
    public static Task<JsonElement> Asset(CoreStore store, ProjectAccess scope, Guid assetId, int? version = null) =>
        store.GetAssetAsync(scope, assetId, version);

    [McpServerTool(Name = "get_asset_decisions", ReadOnly = true),
     Description("Read why a specific deliverable used its pinned assets, including historical decisions.")]
    public static Task<object> Decisions(CoreStore store, ProjectAccess scope, Guid assetId, int version) =>
        store.GetAssetDecisionsAsync(scope, assetId, version);

    [McpServerTool(Name = "download_asset", ReadOnly = true),
     Description("Retrieve a fixed original in base64 chunks. Continue from nextOffset until null and verify against get_asset SHA-256.")]
    public static async Task<object> Download(CoreStore store, ProjectAccess scope, Guid assetId, int version,
        int offset = 0, int length = 24576)
    {
        if (offset < 0 || length is < 1 or > 65536) throw new McpException("Invalid offset or length.");
        var file = await store.DownloadAssetAsync(scope, assetId, version);
        if (offset >= file.Content.Length) throw new McpException("Offset exceeds original size.");
        var count = Math.Min(file.Content.Length - offset, length);
        return new { assetId, version, file.FileName, file.ContentType, size = file.Content.Length, offset,
            contentBase64 = Convert.ToBase64String(file.Content, offset, count),
            nextOffset = offset + count < file.Content.Length ? offset + count : (int?)null };
    }

    [McpServerTool(Name = "publish_asset", Destructive = false, Idempotent = true),
     Description("Publish an explicitly shared PNG/JPEG/WebP/SVG/PDF original up to 8 MiB. On retry use the same request UUID and identical bytes.")]
    public static async Task<JsonElement> Publish(CoreStore store, ProjectAccess scope, Guid requestId, string name,
        string purpose, string fileName, string contentBase64, string[]? tags = null, Guid? assetId = null, int baseVersion = 0)
    {
        byte[] content;
        try { content = Convert.FromBase64String(contentBase64); }
        catch (FormatException) { throw new McpException("Invalid base64."); }
        return await store.PublishAssetAsync(scope, new AssetInput(requestId, name, purpose, fileName,
            content, tags, assetId, baseVersion));
    }

    [McpServerTool(Name = "get_memory_receipt", ReadOnly = true),
     Description("Verify this connector's check, proposal, commit or review job using its requestId or jobId. Only saved means it reached project knowledge.")]
    public static Task<JsonElement> Receipt(CoreStore store, ProjectAccess scope, Guid requestId) =>
        store.ReceiptAsync(scope, requestId);

    [McpServerTool(Name = "check_project_memory", Destructive = false),
     Description("For a meaningful handoff that needs review, open a pending check and reuse its requestId to commit. Report unchanged, blocked or failed when the check cannot result in new knowledge. Skip ordinary reads and private work.")]
    public static Task<JsonElement> Check(CoreStore store, ProjectAccess scope, string title,
        string outcome = "pending", Guid? requestId = null) =>
        store.CheckMemoryAsync(scope, title, outcome, requestId ?? Guid.NewGuid());

    [McpServerTool(Name = "propose_knowledge_change", Destructive = false, Idempotent = true),
     Description("Submit an evidenced but unconfirmed change for owner review. Existing knowledge remains effective pending approval. Use the same UUID to retry.")]
    public static Task<JsonElement> Propose(CoreStore store, ProjectAccess scope, Guid requestId,
        string title, string body, string evidence, Guid? itemId = null, long baseVersion = 0,
        string[]? aliases = null, KnowledgeValidity? validity = null, KnowledgeAssetRef[]? assetRefs = null,
        KnowledgeHandoff? handoff = null) =>
        store.ProposeMemoryAsync(scope, new KnowledgeInput(requestId, title, body, evidence, itemId,
            baseVersion, AssetRefs: assetRefs, Validity: validity, Aliases: aliases, Handoff: handoff));

    [McpServerTool(Name = "submit_knowledge_commit", Destructive = false, Idempotent = true),
     Description("When the user makes a real project decision, save it before replying without waiting for an explicit reminder. Store the reason, boundaries and source. Revise the same topic using itemId and baseVersion. Supply aliases in the user's everyday language. Omit requestId for automatic retry protection.")]
    public static Task<JsonElement> Commit(CoreStore store, ProjectAccess scope, string title, string body, string evidence,
        Guid? itemId = null, long baseVersion = 0,
        [Description("Up to 12 alternative project phrases of 2-64 characters each.")] string[]? aliases = null,
        [Description("For a revision of a decision, omit validity to inherit its scope. A new approved rule requires kind=decision and scope. Facts use fact. Measurements use observation with subject and observedAt.")] KnowledgeValidity? validity = null,
        [Description("Pin real assets by assetId and positive version. Use role 'used' for source material, 'deliverable' for the one output, or 'evidence' for a supporting file. Omit to inherit on revision.")] KnowledgeAssetRef[]? assetRefs = null, string? requestId = null,
        [Description("Use state=open with nextStep or pendingApproval. A revision inherits the existing handoff when omitted. Set state=resolved or withdrawn without other fields to close it.")] KnowledgeHandoff? handoff = null)
    {
        var input = new KnowledgeInput(Guid.Empty, title, body, evidence, itemId, baseVersion,
            AssetRefs: assetRefs, Validity: validity, Aliases: aliases, Handoff: handoff);
        // Keep identical retries stable even if the caller lost the response or used a non-UUID request key.
        if (!Guid.TryParse(requestId, out var id))
        {
            var key = string.IsNullOrWhiteSpace(requestId) ? JsonSerializer.SerializeToUtf8Bytes(input)
                : Encoding.UTF8.GetBytes(requestId);
            id = new Guid(SHA256.HashData(key).AsSpan(0, 16));
        }
        return store.CommitMemoryAsync(scope, input with { RequestId = id });
    }
}
