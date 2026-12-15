namespace ProjectHub.Core.Pages;

public static class AdminUi
{
    public const int PageSize = 25;
    public static int Offset(int page) => (Math.Clamp(page, 1, 1_000_000) - 1) * PageSize;
    internal static bool ValidApprovalPolicy(IFormCollection form, Guid projectId, string mode) =>
        form["projectId"].Count == 1 && projectId != Guid.Empty && form["mode"].Count == 1 && mode is "manual" or "auto";

    internal static bool ValidApprovalBatch(IFormCollection form, Guid? projectId, string scope, Guid[]? ids)
    {
        // A missing selection must never turn a selected-only request into a global approval.
        if (form["projectId"].Count != (projectId.HasValue ? 1 : 0) || projectId == Guid.Empty ||
            form["scope"].Count != 1 || form["ids"].Count != (ids?.Length ?? 0)) return false;
        return scope switch
        {
            "all" => ids is null or { Length: 0 },
            "selected" => ids is { Length: >= 1 and <= 256 } && !ids.Contains(Guid.Empty) && ids.Distinct().Count() == ids.Length,
            _ => false
        };
    }

    public static string Short(Guid id) => id.ToString("N")[..8];
    public static string ExternalAccessGroup => WebText.T("对外公开（不含内部记忆、附件与接口）", "External (published text only)");
    public static string InternalAccessGroup => WebText.T("内部协作（含记忆、附件与接口清单）", "Internal (memory, assets & APIs)");

    public static string AccessLabel(string audience, string accessMode) => (audience, accessMode) switch
    {
        ("published", _) => WebText.T("公开资料 · 只读", "Public · Read"),
        ("support", _) => WebText.T("公开资料 · 含反馈", "Public · Feedback"),
        ("internal", "readOnly") => WebText.T("内部资料 · 只读", "Internal · Read"),
        ("internal", "readWrite") => WebText.T("内部资料 · 读写", "Internal · Edit"),
        _ => WebText.T("未知权限", "Unknown access")
    };

    public static string AuditDetail(string detail) => detail switch
    {
        "published" or "published.readOnly" => AccessLabel("published", "readOnly"),
        "support" or "support.readOnly" => AccessLabel("support", "readOnly"),
        "readOnly" or "internal.readOnly" => AccessLabel("internal", "readOnly"),
        "readWrite" or "internal.readWrite" => AccessLabel("internal", "readWrite"),
        "removed" => WebText.T("已移除", "Removed"),
        "auto" => WebText.T("自动通过", "Automatic approval"),
        "manual" => WebText.T("手动审核", "Manual review"),
        "none" => WebText.T("无权限", "No access"),
        _ => detail
    };

    public static string With(HttpRequest request, string key, string? value, string? removeKey = null)
    {
        var pairs=request.Query.Where(p=>!p.Key.Equals(key,StringComparison.OrdinalIgnoreCase)
            && !p.Key.Equals(removeKey,StringComparison.OrdinalIgnoreCase))
            .SelectMany(p=>p.Value.Select(v=>KeyValuePair.Create<string,string?>(p.Key,v))).ToList();
        if (value!=null) pairs.Add(KeyValuePair.Create<string,string?>(key,value));
        return request.PathBase + request.Path + QueryString.Create(pairs);
    }
    public static bool IsPreviewableImage(string? contentType) =>
        contentType is "image/png" or "image/jpeg" or "image/webp" or "image/svg+xml";
    public static string Size(long bytes) => bytes switch {
        >= 1048576 => $"{bytes / 1048576d:0.#} MiB", >= 1024 => $"{bytes / 1024d:0.#} KiB", _ => $"{bytes} B" };
    public static string Validity(string? value) => value switch {
        "current" => WebText.T("现行决定", "Current decision"), "historical" => WebText.T("历史依据", "Historical evidence"), "superseded" => WebText.T("已被取代", "Superseded"), "lastObserved" => WebText.T("最后实测", "Last observation"), _ => WebText.T("未分类", "Unclassified") };
    public static string Role(string value) => value switch { "deliverable" => WebText.T("交付件", "Deliverable"), "used" => WebText.T("采用素材", "Adopted asset"), "evidence" => WebText.T("证据", "Evidence"), _ => value };
    public static string Action(string value) => value switch {
        "connector.discover" => WebText.T("发现 MCP 工具","Discover MCP tools"), "memory.request" => WebText.T("记忆请求","Memory request"),
        "connector.lookup" => WebText.T("读取连接器授权","Read connector access"),
        "connector.permission" => WebText.T("修改项目权限","Edit project access"),
        "member.invited" => WebText.T("邀请成员","Invite member"),
        "member.joined" => WebText.T("加入团队","Join team"),
        "member.permission" => WebText.T("修改成员授权","Change member access"),
        "member.removed" => WebText.T("移除成员","Remove member"),
        "member.password" => WebText.T("修改成员密码","Change member password"),
        "member.login" => WebText.T("成员登录","Member sign-in"),
        "feedback.delegate" => WebText.T("委派反馈审核","Assign feedback reviewer"),
        "feedback.undelegate" => WebText.T("撤销反馈审核","Remove feedback reviewer"),
        "feedback.groups" => WebText.T("查看问题聚合","Review related reports"),
        "feedback.followup" => WebText.T("登记回访","Record follow-up"),
        "project.brief" => WebText.T("查看项目说明书","Read project brief"),
        "project.api_approval" => WebText.T("调整接口审批策略","Change API approval policy"),
        "project.publication_approval" => WebText.T("调整公开资料审批策略","Change public content approval policy"),
        "group.created" => WebText.T("创建成员组","Create group"),
        "group.changed" => WebText.T("调整成员组","Update group"),
        "group.removed" => WebText.T("删除成员组","Delete group"),
        "feedback.mine" => WebText.T("查询本人反馈","List own feedback"),
        "feedback.status" => WebText.T("查询反馈进度","Check feedback status"),
        "feedback.confirm" => WebText.T("确认处理结果","Confirm outcome"),
        "feedback.list" => WebText.T("查看反馈列表","List feedback"),
        "feedback.detail" => WebText.T("查看反馈","Read feedback"),
        "feedback.claim" => WebText.T("领取反馈","Claim feedback"),
        "feedback.analysis" => WebText.T("提交分析","Submit analysis"),
        "feedback.publish" => WebText.T("发布答复","Publish response"),
        "feedback.return" => WebText.T("退回反馈","Return feedback"),
        "publication.read" => WebText.T("查询公开资料","Read public content"),
        "publication.propose" => WebText.T("拟写共享稿","Draft shared text"),
        "publication.publish" => WebText.T("发布共享资料","Publish shared text"),
        "publication.withdraw" => WebText.T("撤回共享资料","Withdraw shared text"),
        "publication.reject" => WebText.T("退回共享稿","Reject shared draft"),
        "api.read" => WebText.T("查询接口","Read APIs"),
        "api.propose" => WebText.T("建议接口变更","Propose API change"),
        "api.release" => WebText.T("发布接口定义","Publish API definition"),
        "api.retire" => WebText.T("停用接口","Retire API"),
        "connector.rotated" => WebText.T("轮转密钥","Rotate API key"),
        "connector.created" => WebText.T("添加连接器","Add connector"), "connector.revoked" => WebText.T("撤销连接器","Revoke connector"),
        "memory.check" => WebText.T("记忆检查","Check memory"), "memory.receipt" => WebText.T("查询回执","Read receipt"),
        "memory.propose" => WebText.T("提议修订","Propose revision"), "memory.confirm" => WebText.T("确认候选","Confirm proposal"),
        "memory.reject" => WebText.T("拒绝候选","Reject proposal"),
        "memory.review" => WebText.T("后台整理","Review source"), "memory.overview" => WebText.T("项目知识概览","Memory overview"),
        "knowledge.commit" => WebText.T("提交知识","Submit knowledge"), "asset.publish" => WebText.T("发布附件","Publish attachment"), "feedback.submit" => WebText.T("提交反馈","Submit feedback"),
        "project.created" => WebText.T("创建项目","Create project"), "project.snapshot" => WebText.T("读取项目快照","Read project snapshot"),
        QuoteMatchCounts.Action => WebText.T("核对原文片段","Check source excerpts"),
        "knowledge.search" => WebText.T("检索知识","Search knowledge"), "knowledge.history" => WebText.T("查阅知识历史","Read knowledge history"), "asset.download" => WebText.T("返回附件原件","Download original attachment"),
        "asset.get" => WebText.T("查看附件","View attachment"), "asset.search" => WebText.T("查询附件","Search attachments"), "asset.decisions" => WebText.T("追溯附件引用","Trace attachment references"),
        "knowledge.snapshot" => WebText.T("读取项目知识","Read project knowledge"),
        "owner.created" => WebText.T("创建管理员","Create administrator"), "owner.password_reset" => WebText.T("重置管理员密码","Reset administrator password"),
        "owner.password_changed" => WebText.T("修改管理员密码","Change administrator password"),
        _ => value };
    public static (string Text, string Style) QuoteResult(string result, string? detail)
    {
        if (result == "invalid_argument")
            return (WebText.T("参数无效，未执行核对", "Check skipped due to invalid arguments"), "bad");
        if (result != "success")
            return (WebText.T("核对未完成", "Check incomplete") + " · " + Reason(result), "bad");
        if (QuoteMatchCounts.FromDetail(detail) is not {} count)
            return (WebText.T("核对结果未采集", "Check result unavailable"), "quiet");
        var label = count.Matched == count.Total ? WebText.T("原文全命中", "All excerpts matched")
            : count.Matched == 0 ? WebText.T("原文均未命中", "No excerpts matched")
            : WebText.T("原文部分命中", "Some excerpts matched");
        return ($"{label} · {count.Matched}/{count.Total}", count.Matched == count.Total ? "good" : "quiet");
    }

    public static string Reason(string code) => code switch {
        "forbidden" => WebText.T("权限不足","Permission denied"), "unauthenticated" => WebText.T("身份认证失败","Authentication failed"), "not_found" => WebText.T("资源不可用","Resource unavailable"), "version_conflict" => WebText.T("版本冲突","Version conflict"),
        "invalid_request" or "invalid_input" or "invalid_argument" => WebText.T("请求无效","Invalid request"), "request_conflict" or "idempotency_conflict" => WebText.T("请求冲突","Request conflict"), "rate_limited" => WebText.T("请求过于频繁","Too many requests"),
        "asset_too_large" => WebText.T("附件过大","Attachment too large"),
        "success" => WebText.T("成功","Success"), "invalid_asset_format" => WebText.T("附件格式无效","Invalid attachment format"),
        "unsupported_media_type" => WebText.T("不支持的文件格式","Unsupported media type"),
        "observation_confirmation_required" => WebText.T("实测记录需要确认","Observation requires confirmation"),
        "already_exists" => WebText.T("记录已存在","Already exists"), "service_error" => WebText.T("服务异常","Service error"),
        _ when code.StartsWith("http_",StringComparison.Ordinal) => WebText.T("请求失败","Request failed") + " · HTTP " + code[5..],
        _ => code };
    public static string ClientName(string name) => name switch {
        "Core 后台" => WebText.T("Core 后台","Core console"), "未采集" => WebText.T("未采集","Not collected"),
        "未上报" => WebText.T("未上报","Not reported"), _ => ActivityClientNames.Product(name) };
    public static string Entry(string? code) => code switch { "mcp" => "MCP", "cli" => WebText.T("命令行","Command line"), "gui" => WebText.T("桌面客户端","Desktop client"),
        "background" => WebText.T("后台续传","Background sync"), "admin" => WebText.T("Core 后台","Core console"), _ => WebText.T("未上报","Not reported") };
}

public sealed record PagerView(int Page, int TotalPages, long TotalItems, Func<int, string> PageUrl,
    string AriaLabel, string? Note = null, DateTimeOffset? NoteTime = null)
{
    public static PagerView Create(int page, int pageSize, long totalItems, Func<int, string> pageUrl,
        string ariaLabel, string? note = null, DateTimeOffset? noteTime = null)
    {
        var pages = 1 + Math.Max(0, totalItems - 1) / pageSize;
        return new(page, (int)Math.Min(int.MaxValue, pages), totalItems, pageUrl, ariaLabel, note, noteTime);
    }

    // Keep seven slots including gaps. Expand the window at either edge.
    public IEnumerable<int?> PageNumbers()
    {
        if (TotalPages <= 7) return Enumerable.Range(1, TotalPages).Select(i => (int?)i);
        if (Page <= 4) return [1, 2, 3, 4, 5, null, TotalPages];
        if (Page >= TotalPages - 3)
            return [1, null, TotalPages - 4, TotalPages - 3, TotalPages - 2, TotalPages - 1, TotalPages];
        return [1, null, Page - 1, Page, Page + 1, null, TotalPages];
    }
}

public sealed record ActivityPanel(IReadOnlyList<AdminActivity> Rows, ActivityCoverage Coverage, Guid? ProjectId, Guid? HistoricalSourceId,
    string View, ActivityFilter Clients, ActivityFilter Actions, ActivityFilter Results, string? Since, string? Until, long? Before, int Number, long TotalCount,
    IReadOnlyList<HistoricalSource> FilterHistory, Guid? ConnectorId, IReadOnlyList<ManagedConnector> FilterConnectors);

public sealed record ActivityFilter(string Key, string Label, string All, string[] Options, string[] Selected,
    Func<string,string> Display, StringComparer Comparer);

public sealed record ConnectorReceiptView(Guid ProjectId, ConnectorReceipt Receipt);

public sealed record RecentProject(Guid Id, string Name, long KnowledgeCount);
public sealed record ProjectShellKey(Guid Id, string Name, string Audience, string AccessMode);
public sealed record ProjectShellView(Guid Id, string Name, long KnowledgeCount, long RevisionCount,
    long AssetCount, long AssetVersions, long AssetBytes, long ApiCount, long FeedbackCount, long PublicationCount,
    long PendingProposalCount, long DecisionCount, long ObservationCount, long PendingPublicationCount,
    long PendingApiCount, long FollowUpCount, IReadOnlyList<ProjectShellKey> Keys,
    string ApiApproval = "manual", string PublicationApproval = "manual", SemanticCoverage? SemanticCoverage = null)
{
    public long HistoryCount => KnowledgeCount - DecisionCount - ObservationCount;
    public int ConnectorCount => Keys.Count;
}
