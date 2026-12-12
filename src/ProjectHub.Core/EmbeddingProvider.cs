using System.Globalization;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace ProjectHub.Core;

internal sealed class EmbeddingProvider(Uri endpoint, string model, Guid[] projects, string? apiKey,
    int? dimensions, string revision, double minSimilarity)
{
    private static readonly HttpClient Client = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5)
    }) { MaxResponseContentBufferSize = 8 * 1024 * 1024 };

    private const int MaxDimensions = 8192;
    internal double MinSimilarity => minSimilarity;
    internal Guid[] ProjectIds => projects;
    // A provider/model change or an explicit index revision invalidates all derived vectors.
    internal string IndexKey { get; } = Convert.ToHexString(SHA256.HashData(
        Encoding.UTF8.GetBytes($"1\n{endpoint.AbsoluteUri}\n{model}\n{dimensions}\n{revision}")));

    internal static EmbeddingProvider? FromConfiguration(IConfiguration configuration)
    {
        var config = configuration.GetSection("ProjectHub:Embeddings");
        if (!bool.TryParse(config["Enabled"], out var enabled) || !enabled) return null;
        var model = config["Model"]?.Trim();
        var scope = config["ProjectIds"]?.Trim();
        if (string.IsNullOrEmpty(model) || string.IsNullOrEmpty(scope) ||
            !Uri.TryCreate(config["Endpoint"], UriKind.Absolute, out var endpoint) ||
            !(endpoint.Scheme == "https" || (endpoint.IsLoopback && endpoint.Scheme == "http")) ||
            endpoint.UserInfo.Length > 0 || endpoint.Fragment.Length > 0 || endpoint.Query.Length > 0)
            return null;
        var projects = new HashSet<Guid>();
        foreach (var value in scope.Split(',', StringSplitOptions.TrimEntries))
        {
            if (!Guid.TryParse(value, out var project) || project == Guid.Empty) return null;
            projects.Add(project);
        }
        int? dimensions = null;
        if (!string.IsNullOrWhiteSpace(config["Dimensions"]))
        {
            if (!int.TryParse(config["Dimensions"], out var size) || size is < 1 or > MaxDimensions) return null;
            dimensions = size;
        }
        if (!double.TryParse(config["MinSimilarity"] ?? "0.6", NumberStyles.Float, CultureInfo.InvariantCulture,
                out var threshold) || !double.IsFinite(threshold) || threshold is < 0 or > 1)
            return null;
        var key = config["ApiKey"]?.Trim();
        if (key?.Any(char.IsControl) is true || model.Any(char.IsControl)) return null;
        return new(endpoint, model, projects.ToArray(), key, dimensions, config["IndexRevision"] ?? "1", threshold);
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

    internal async Task<float[][]> EmbedAsync(string[] inputs, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint);
        if (!string.IsNullOrEmpty(apiKey)) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        request.Content = dimensions is null
            ? JsonContent.Create(new { model, input = inputs })
            : JsonContent.Create(new { model, input = inputs, dimensions });
        using var response = await Client.SendAsync(request, ct);
        response.EnsureSuccessStatusCode();
        var rows = (await response.Content.ReadFromJsonAsync<VectorResponse>(ct))?.Data;
        if (rows is null || rows.Length != inputs.Length) throw new InvalidDataException();
        var result = new float[inputs.Length][];
        var expectedSize = dimensions;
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
