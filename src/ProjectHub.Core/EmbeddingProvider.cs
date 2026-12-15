using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ProjectHub.Core;

internal sealed class EmbeddingProvider
{
    private static readonly HttpClient Client = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseProxy = false,
        UseCookies = false,
        ConnectCallback = ConnectAsync,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5)
    }) { MaxResponseContentBufferSize = 8 * 1024 * 1024 };

    private const int MaxDimensions = 8192;
    private const int MaxEndpointLength = 8192;
    private readonly string? apiKey;
    private readonly int backoffMs;
    private readonly Lock queryGate = new();
    private long queryGeneration;
    private int queryFailures;
    private DateTimeOffset? backoffUntilUtc;
    private bool probeInFlight;
    internal string Endpoint { get; }
    internal string Model { get; }
    internal int? Dimensions { get; }
    internal double MinSimilarity { get; }
    internal Guid[]? ProjectIds { get; }
    internal bool Includes(Guid projectId) => ProjectIds is null || ProjectIds.Contains(projectId);
    internal bool HasApiKey => !string.IsNullOrEmpty(apiKey);
    internal string? ApiKeyHint => apiKey is { Length: > 8 } ? apiKey[^4..] : null;
    internal string IndexKey { get; }

    private EmbeddingProvider(string endpoint, string model, string? apiKey, int? dimensions,
        double minSimilarity, string revision, Guid[]? projectIds, int backoffMs)
    {
        Endpoint = endpoint;
        Model = model;
        this.apiKey = apiKey;
        Dimensions = dimensions;
        MinSimilarity = minSimilarity;
        ProjectIds = projectIds;
        this.backoffMs = backoffMs;
        // A provider/model change or an explicit index revision invalidates all derived vectors.
        IndexKey = Convert.ToHexString(SHA256.HashData(
            Encoding.UTF8.GetBytes($"1\n{endpoint}\n{model}\n{dimensions}\n{revision}")));
    }

    internal static EmbeddingProvider? FromConfiguration(IConfiguration configuration, out int backoffMs)
    {
        var config = configuration.GetSection("ProjectHub:Embeddings");
        // The retry policy also applies when the owner supplies the endpoint in Settings.
        backoffMs = int.TryParse(config["BackoffMs"], out var ms) ? Math.Clamp(ms, 50, 300_000) : 30_000;
        if (!bool.TryParse(config["Enabled"], out var enabled) || !enabled) return null;
        var scope = config["ProjectIds"]?.Trim();
        Guid[]? projectIds = null;
        if (scope is not (null or "*"))
        {
            var projects = new HashSet<Guid>();
            foreach (var value in scope.Split(',', StringSplitOptions.TrimEntries))
            {
                if (!Guid.TryParse(value, out var project) || project == Guid.Empty) return null;
                projects.Add(project);
            }
            projectIds = projects.ToArray();
        }
        int? dimensions = null;
        if (!string.IsNullOrWhiteSpace(config["Dimensions"]))
        {
            if (!int.TryParse(config["Dimensions"], out var size)) return null;
            dimensions = size;
        }
        if (!double.TryParse(config["MinSimilarity"] ?? "0.6", NumberStyles.Float, CultureInfo.InvariantCulture,
                out var threshold)) return null;
        try
        {
            return Create(config["Endpoint"], config["Model"], config["ApiKey"], dimensions, threshold,
                backoffMs, config["IndexRevision"] ?? "1", projectIds);
        }
        catch (ArgumentException)
        {
            // Invalid environment settings must not prevent Core from serving lexical queries.
            return null;
        }
    }

    public static EmbeddingProvider Create(string? endpoint, string? model, string? apiKey, int? dimensions,
        double minSimilarity, int backoffMs, string revision = "1", Guid[]? projectIds = null)
    {
        var url = NormalizeEndpoint(endpoint);
        if (string.IsNullOrWhiteSpace(model) || model.Any(char.IsControl))
            throw new ArgumentException(WebText.T("请填写有效的模型名称。", "Enter a valid model name."));
        if (apiKey?.Any(c => char.IsControl(c) || c > 126) is true)
            throw new ArgumentException(WebText.T("请检查 API Key 的格式。", "Check the API key format."));
        if (dimensions is < 1 or > MaxDimensions)
            throw new ArgumentException(WebText.T("向量维度须在 1 至 8192 之间。", "Dimensions must be between 1 and 8192."));
        if (!double.IsFinite(minSimilarity) || minSimilarity is < 0 or > 1)
            throw new ArgumentException(WebText.T("最低相似度须在 0 至 1 之间。", "Minimum similarity must be between 0 and 1."));
        return new(url, model.Trim(), apiKey?.Trim(), dimensions, minSimilarity, revision, projectIds, backoffMs);
    }

    internal DateTimeOffset? BackoffUntilUtc
    {
        get
        {
            lock (queryGate)
                return backoffUntilUtc > DateTimeOffset.UtcNow ? backoffUntilUtc : null;
        }
    }

    // Only online queries share the breaker. Never hold the gate across HTTP or database work.
    internal long? TryEnterQuery()
    {
        lock (queryGate)
        {
            if (backoffUntilUtc is { } until)
            {
                if (probeInFlight || until > DateTimeOffset.UtcNow) return null;
                probeInFlight = true;
            }
            return queryGeneration;
        }
    }

    internal enum QueryOutcome { Incomplete, Success, EndpointFailure }

    internal void CompleteQuery(long generation, QueryOutcome outcome)
    {
        lock (queryGate)
        {
            // An earlier in-flight request cannot undo a new cooldown or an explicit reset.
            if (generation != queryGeneration) return;
            probeInFlight = false;
            if (outcome == QueryOutcome.Success)
            {
                queryFailures = 0;
                backoffUntilUtc = null;
            }
            else if (outcome == QueryOutcome.EndpointFailure)
            {
                queryFailures = Math.Min(queryFailures + 1, 5);
                if (queryFailures < 2) return;
                var factor = queryFailures switch { 2 => 1, 3 => 2, 4 => 4, _ => 10 };
                backoffUntilUtc = DateTimeOffset.UtcNow.AddMilliseconds(backoffMs * factor);
                queryGeneration++;
            }
        }
    }

    internal void ResetBackoff()
    {
        lock (queryGate)
        {
            queryGeneration++;
            probeInFlight = false;
            queryFailures = 0;
            backoffUntilUtc = null;
        }
    }

    public static string NormalizeEndpoint(string? endpoint)
    {
        static ArgumentException InvalidEndpoint() => new(WebText.T("请填写不含凭据、查询参数或片段的有效接口地址。",
            "Enter a valid endpoint without credentials, query parameters or a fragment."));

        if (string.IsNullOrWhiteSpace(endpoint) || endpoint.Length > MaxEndpointLength ||
            endpoint.Any(char.IsControl) || endpoint.Contains('\\') ||
            !Uri.TryCreate(endpoint.Trim(), UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https") ||
            uri.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6) ||
            uri.Port == 0 || uri.DnsSafeHost.Contains('%') || uri.Query.Length != 0 || uri.Fragment.Length != 0 ||
            uri.GetComponents(UriComponents.UserInfo | UriComponents.KeepDelimiter, UriFormat.UriEscaped).Length != 0 ||
            uri.AbsoluteUri.Length > MaxEndpointLength || Uri.UnescapeDataString(uri.AbsolutePath).Any(char.IsControl))
            throw InvalidEndpoint();

        // Match the ASCII host used by the HTTP client, including numeric IDN aliases.
        string host;
        try { host = uri.IdnHost.TrimEnd('.'); }
        catch (UriFormatException) { throw InvalidEndpoint(); }
        if (host.Length is 0 or > 253) throw InvalidEndpoint();
        var https = uri.Scheme == "https";
        if (IPAddress.TryParse(host, out var ip) ? !AllowedAddress(ip, https) :
            !https && uri.Host != "host.docker.internal" &&
            !Regex.IsMatch(uri.Host, @"^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$"))
            throw new ArgumentException(WebText.T("接口地址不允许。公网节点请使用 HTTPS，HTTP 仅限本机或私网节点。",
                "Endpoint not allowed. Use HTTPS for public hosts. HTTP is limited to local or private hosts."));
        return uri.AbsoluteUri;
    }

    private static bool AllowedAddress(IPAddress ip, bool https)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.AddressFamily == AddressFamily.InterNetworkV6)
            // Beyond loopback and ULA, accept only global unicast (2000::/3) over TLS.
            return ip.IsIPv6UniqueLocal || (https && (ip.GetAddressBytes()[0] & 0xe0) == 0x20);
        return ip.GetAddressBytes() switch
        {
            [0 or >= 224, ..] or [169, 254, ..] => false,
            [10, ..] or [172, >= 16 and <= 31, ..] or [192, 168, ..] => true,
            _ => https
        };
    }

    private static async ValueTask<Stream> ConnectAsync(SocketsHttpConnectionContext context, CancellationToken ct)
    {
        var target = context.DnsEndPoint;
        var https = context.InitialRequestMessage.RequestUri?.Scheme == "https";
        var addresses = await Dns.GetHostAddressesAsync(target.Host, ct);
        if (addresses.Length == 0 || addresses.Any(ip => !AllowedAddress(ip, https)))
            throw new HttpRequestException("Embedding endpoint resolved to a disallowed address.");

        // Connect only to the checked results. A second lookup could return a different address.
        var socket = new Socket(SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
        try
        {
            await socket.ConnectAsync(addresses, target.Port, ct);
            return new NetworkStream(socket, ownsSocket: true);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    // Limit outbound data to approved text. Never send raw evidence, attachments or access headers.
    private static readonly Regex Credentials = new(
        @"ncm_[a-z0-9]{24}|sk-[a-z0-9_-]{16}|[a-f0-9]{48}|Bearer\s+\S+|-----BEGIN [^-]*PRIVATE KEY|(?:password|passwd|secret|token|api[_ -]?key|密码|密钥|令牌)\s*[:=：]\s*\S+",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);

    internal static bool SafeModelText(string value, string? key) =>
        (string.IsNullOrEmpty(key) || !value.Contains(key, StringComparison.Ordinal)) && !Credentials.IsMatch(value);

    internal bool CanEmbed(string value) => SafeModelText(value, apiKey);

    private sealed record VectorRow(int? Index, float[]? Embedding);
    private sealed record VectorResponse(VectorRow[]? Data);

    internal async Task<(int Dimensions, long LatencyMs)> ProbeAsync(CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        var watch = Stopwatch.StartNew();
        var vectors = await EmbedAsync(["nodicarta-probe"], timeout.Token);
        return (vectors[0].Length, watch.ElapsedMilliseconds);
    }

    internal async Task<float[][]> EmbedAsync(string[] inputs, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, Endpoint);
        if (!string.IsNullOrEmpty(apiKey)) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        request.Content = Dimensions is null
            ? JsonContent.Create(new { model = Model, input = inputs })
            : JsonContent.Create(new { model = Model, input = inputs, dimensions = Dimensions });
        VectorRow[]? rows;
        try
        {
            using var response = await Client.SendAsync(request, ct);
            response.EnsureSuccessStatusCode();
            rows = (await response.Content.ReadFromJsonAsync<VectorResponse>(ct))?.Data;
        }
        catch (HttpRequestException ex)
        {
            // The remote reason phrase and response text are untrusted and may echo credentials.
            throw new HttpRequestException("Embedding request failed.", null, ex.StatusCode);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or ArgumentException or
            NotSupportedException or FormatException or IOException)
        {
            throw new InvalidDataException("Invalid embedding response.");
        }
        if (rows is null || rows.Length != inputs.Length) throw new InvalidDataException();
        var result = new float[inputs.Length][];
        var expectedSize = Dimensions;
        foreach (var row in rows)
        {
            if (row?.Index is not int index || index < 0 || index >= result.Length || result[index] != null ||
                row.Embedding is not { Length: > 0 and <= MaxDimensions } vector)
                throw new InvalidDataException();
            expectedSize ??= vector.Length;
            var norm = Math.Sqrt(vector.Sum(x => (double)x * x));
            if (vector.Length != expectedSize || !double.IsFinite(norm) || norm <= 0) throw new InvalidDataException();
            for (var i = 0; i < vector.Length; i++) vector[i] = (float)(vector[i] / norm);
            result[index] = vector;
        }
        return result;
    }
}
