using System.Net;

namespace ProjectHub.Core;

// Exists only for one HTTP request. Project/connector identity is filled exclusively by Core's auth checks.
internal sealed class CoreActivityRequest
{
    public string? Action { get; set; }
    public Guid? AdminId { get; set; }
    public Guid? ConnectorId { get; set; }
    public Guid? ProjectId { get; set; }
    public Guid? ObjectId { get; set; }
    public Guid? RequestId { get; set; }
    public long? ObjectVersion { get; set; }
    public int? MatchCount { get; set; }
    public QuoteMatchCounts? QuoteMatches { get; set; }
    public string? AccessMode { get; set; }
    public string? Failure { get; set; }
    public bool IsRead { get; set; }
    public string? Client { get; private init; }
    public string? Entry { get; private init; }
    public string? Trace { get; private init; }
    public IPAddress? Ip { get; private init; }

    internal static CoreActivityRequest FromHttp(HttpContext context)
    {
        var ip = context.Connection.RemoteIpAddress;
        string? Header(string name, int limit)
        {
            var values = context.Request.Headers["X-Nodicarta-" + name];
            if (values.Count != 1 || values[0] is not string value || value.Length > limit ||
                !value.All(c => c is >= ' ' and <= '~')) return null;
            value = value.Trim(' ');
            return value.Length == 0 ? null : value;
        }
        if (context.Request.Path.StartsWithSegments("/mcp"))
        {
            var client = Header("Client", 64);
            return new() { Entry = "mcp", Ip = ip, Trace = context.TraceIdentifier,
                Client = client is "Codex" or "Octop" or "Claude Code" or "Antigravity" ? client : null };
        }
        return new() { Entry = "admin", IsRead = HttpMethods.IsGet(context.Request.Method), Ip = ip, Trace = context.TraceIdentifier };
    }
}

internal readonly record struct QuoteMatchCounts(int Matched, int Total)
{
    internal const string Action = "knowledge.verify_quotes";
    internal bool Valid => Total is >= 1 and <= 12 && Matched >= 0 && Matched <= Total;

    internal string AuditDetail => FormattableString.Invariant($"quotes:{Matched}/{Total}");

    internal static QuoteMatchCounts? FromDetail(string? detail)
    {
        const string prefix = "quotes:";
        if (detail is null || !detail.StartsWith(prefix, StringComparison.Ordinal)) return null;
        var parts = detail[prefix.Length..].Split('/');
        if (parts.Length != 2 || !int.TryParse(parts[0], out var matched) || !int.TryParse(parts[1], out var total)) return null;
        var counts = new QuoteMatchCounts(matched, total);
        return counts.Valid && counts.AuditDetail == detail ? counts : null;
    }
}
