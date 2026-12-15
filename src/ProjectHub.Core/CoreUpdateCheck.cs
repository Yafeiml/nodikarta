using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ProjectHub.Core;

internal sealed record AvailableUpdate(string Version, string Url);

internal sealed class CoreUpdateCheck(IConfiguration configuration, ILogger<CoreUpdateCheck> logger) : BackgroundService
{
    internal const string RepositoryUrl = "https://github.com/Yafeiml/nodikarta";
    internal const string DefaultFeedUrl = "https://api.github.com/repos/Yafeiml/nodikarta/releases/latest";

    private volatile AvailableUpdate? available;
    internal AvailableUpdate? Available => available;

    private sealed record Release(string? TagName, bool Draft, bool Prerelease);
    private static readonly JsonSerializerOptions FeedJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        AllowDuplicateProperties = false
    };

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var settings = configuration.GetSection("ProjectHub:UpdateCheck");
        if (settings["Enabled"] is { } value && (!bool.TryParse(value, out var enabled) || !enabled)) return;
        if (!Uri.TryCreate(settings["FeedUrl"] ?? DefaultFeedUrl, UriKind.Absolute, out var feed) ||
            !(feed.Scheme == "https" || (feed.Scheme == "http" && feed.IsLoopback)) ||
            feed.UserInfo.Length != 0 || feed.Fragment.Length != 0 ||
            !Version.TryParse(RemoteMemory.CoreVersion, out var current))
        {
            logger.LogDebug("Skipping Core update check due to invalid configuration or version.");
            return;
        }

        var interval = TimeSpan.FromMinutes(int.TryParse(settings["IntervalMinutes"], out var minutes)
            ? Math.Clamp(minutes, 1, 1440) : 360);
        using var client = new HttpClient(new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            ActivityHeadersPropagator = null
        })
        {
            Timeout = TimeSpan.FromSeconds(5),
            MaxResponseContentBufferSize = 256 * 1024
        };
        client.DefaultRequestHeaders.UserAgent.ParseAdd($"Nodicarta-Core/{current}");
        client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                available = await CheckAsync(client, feed, current, stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                available = null;
                logger.LogDebug("Core update check failed ({Type}).", ex.GetType().Name);
            }
            await Task.Delay(interval, stoppingToken);
        }
    }

    private static async Task<AvailableUpdate?> CheckAsync(HttpClient client, Uri feed, Version current, CancellationToken ct)
    {
        using var response = await client.GetAsync(feed, ct);
        if (response.StatusCode != HttpStatusCode.OK) return null;
        var release = JsonSerializer.Deserialize<Release>(await response.Content.ReadAsByteArrayAsync(ct), FeedJson);
        if (release is not { Draft: false, Prerelease: false, TagName: { } tag } ||
            !Regex.IsMatch(tag, @"\Av?[0-9]+\.[0-9]+\.[0-9]+\z") ||
            !Version.TryParse(tag.AsSpan(tag[0] == 'v' ? 1 : 0), out var next) || next <= current)
            return null;

        // Only the parsed numeric version crosses the feed boundary. Never follow a release-provided URL.
        return new(next.ToString(), $"{RepositoryUrl}/releases/tag/v{next}");
    }
}
