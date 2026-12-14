using System.Net;
using System.Security.Cryptography;
using System.Text;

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
    public string? Client { get; set; }
    public string? ClientVersion { get; set; }
    public bool ClientFromHeader { get; private init; }
    public string? Entry { get; private init; }
    public string? Trace { get; private init; }
    public IPAddress? Ip { get; private init; }

    internal static string? NormalizeClientName(string? value) => Normalize(value, 64, ' ');
    internal static string? NormalizeClientVersion(string? value) => Normalize(value, 48, '!');

    private static string? Normalize(string? value, int limit, char minimum)
    {
        value = value?.Trim(' ');
        return value is { Length: > 0 } && value.Length <= limit &&
            value.All(c => c >= minimum && c <= '~' && c != ',') ? value : null;
    }

    internal static CoreActivityRequest FromHttp(HttpContext context)
    {
        var ip = context.Connection.RemoteIpAddress;
        string? Header(string name)
        {
            var values = context.Request.Headers[name];
            return values.Count == 1 ? values[0] : null;
        }
        if (context.Request.Path.StartsWithSegments("/mcp"))
        {
            var client = NormalizeClientName(Header("X-Nodicarta-Client"));
            return new() { Entry = "mcp", Ip = ip, Trace = context.TraceIdentifier,
                Client = client, ClientFromHeader = client != null,
                ClientVersion = client == null ? null : NormalizeClientVersion(Header("X-Nodicarta-Client-Version")) };
        }
        return new() { Entry = "admin", IsRead = HttpMethods.IsGet(context.Request.Method), Ip = ip, Trace = context.TraceIdentifier };
    }
}

internal readonly record struct McpClient(string Name, string? Version)
{
    private static readonly HashSet<string> GenericProducts = new(StringComparer.OrdinalIgnoreCase)
    {
        "node", "undici", "python-httpx", "python-requests", "python-urllib", "python-urllib3",
        "aiohttp", "httpx", "go-http-client", "curl", "wget", "okhttp", "axios", "got",
        "mozilla", "applewebkit", "chrome", "safari", "firefox", "edg", "edge", "java", "dotnet",
        "postmanruntime", "insomnia", "httpclient", "apache-httpclient", "ruby", "perl", "php", "libwww-perl",
        "python", "urllib3", "requests", "libcurl", ".net", "deno", "bun", "electron", "chromium",
        "gecko", "headlesschrome", "version", "mobile", "crios", "fxios", "edga", "edgios", "opr"
    };

    internal static McpClient? From(string? name, string? version) =>
        CoreActivityRequest.NormalizeClientName(name) is { } valid
            ? new(valid, CoreActivityRequest.NormalizeClientVersion(version)) : null;

    internal static McpClient? FromUserAgent(string userAgent)
    {
        // Use the HTTP product parser so nested/escaped comments are never treated as products.
        using var request = new HttpRequestMessage();
        var products = request.Headers.UserAgent;
        if (!products.TryParseAdd(userAgent)) return null;
        foreach (var item in products)
            if (item.Product is { } product && !GenericProducts.Contains(product.Name) &&
                From(product.Name, product.Version) is { } client) return client;
        return null;
    }
}

// Audit hints only. Neither a transport session nor a source of connector permissions.
internal sealed class McpClientCache
{
    private const int Capacity = 2048;
    private readonly record struct Key(string TokenHash, IPAddress? Ip, string AgentHash);
    private sealed record Observation(Key Key, McpClient Client, DateTimeOffset Seen, DateTimeOffset UniqueAfter);
    private readonly Lock gate = new();
    private readonly LinkedList<Observation> ordered = new();
    private readonly Dictionary<Key, LinkedListNode<Observation>> exact = new();
    private readonly Dictionary<string, Observation> latest = new();

    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    internal McpClient? Resolve(string token, IPAddress? ip, string userAgent, McpClient? reported)
    {
        var key = new Key(Hash(token), ip?.IsIPv4MappedToIPv6 == true ? ip.MapToIPv4() : ip,
            Hash(userAgent.Trim().ToLowerInvariant()));
        lock (gate)
        {
            var now = DateTimeOffset.UtcNow;
            while (ordered.First is { } first && first.Value.Seen <= now.AddHours(-24)) EvictOldest();
            latest.TryGetValue(key.TokenHash, out var previous);
            if (reported is not { } client)
            {
                if (exact.TryGetValue(key, out var hit)) return hit.Value.Client;
                return previous != null && previous.Seen > now.AddHours(-1) && previous.UniqueAfter <= now
                    ? previous.Client : null;
            }

            // Remember the last *different* fingerprint, even when it used this same IP and UA.
            var uniqueAfter = previous == null ? now :
                previous.Client == client ? previous.UniqueAfter : previous.Seen.AddHours(1);
            var entry = new Observation(key, client, now, uniqueAfter);
            if (exact.Remove(key, out var replaced)) ordered.Remove(replaced);
            exact[key] = ordered.AddLast(entry);
            latest[key.TokenHash] = entry;
            if (ordered.Count > Capacity) EvictOldest();
            return client;
        }
    }

    private void EvictOldest()
    {
        var entry = ordered.First!.Value;
        ordered.RemoveFirst();
        exact.Remove(entry.Key);
        if (ReferenceEquals(latest[entry.Key.TokenHash], entry)) latest.Remove(entry.Key.TokenHash);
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
