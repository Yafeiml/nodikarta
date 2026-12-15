using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
using static ProjectHub.Core.WebText;

namespace ProjectHub.Core.Pages;

public sealed class SettingsModel(CoreStore store) : PageModel
{
    public EmbeddingSettingsView Settings { get; private set; } = null!;
    public bool SavedEnabled { get; private set; }
    public string? Error { get; private set; }
    private Guid Owner => AdminSession.OwnerId(User);
    private long SessionVersion => AdminSession.Version(User);
    private int ErrorStatus => store.EnvControlled ? StatusCodes.Status403Forbidden : StatusCodes.Status400BadRequest;

    public async Task<IActionResult> OnGetAsync()
    {
        try
        {
            Settings = await store.AdminEmbeddingSettingsAsync(Owner, SessionVersion);
            SavedEnabled = Settings.Enabled;
            return Page();
        }
        catch (UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
    }

    private EmbeddingSettingsInput ValidateForm(EmbeddingSettingsInput input)
    {
        if (!ModelState.IsValid || !Request.HasFormContentType || Request.Form.Any(entry => entry.Value.Count > 1))
            throw new EmbeddingSettingsException(T("请核对向量设置、维度与最低相似度。", "Check the settings, dimensions and minimum similarity."));
        return Request.Form.ContainsKey("minSimilarity") ? input : input with { MinSimilarity = 0.6 };
    }

    public Task<IActionResult> OnPostAsync([FromForm] EmbeddingSettingsInput input) => OnPostSaveAsync(input);
    public Task<IActionResult> OnPostSaveAsync([FromForm] EmbeddingSettingsInput input) =>
        UpdateAsync(() => store.SaveEmbeddingSettingsAsync(Owner, SessionVersion, ValidateForm(input)),
            T("设置已保存。", "Settings saved."), input);
    public Task<IActionResult> OnPostRebuildAsync() =>
        UpdateAsync(() => store.RebuildEmbeddingIndexAsync(Owner, SessionVersion),
            T("已开始重建索引。", "Index rebuild started."));

    private async Task<IActionResult> UpdateAsync(Func<Task> update, string message, EmbeddingSettingsInput? draft = null)
    {
        try
        {
            await update();
            TempData["Notice"] = message;
            return RedirectToPage("/Settings");
        }
        catch (UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return RedirectToPage("/Login");
        }
        catch (EmbeddingSettingsException error)
        {
            Response.StatusCode = ErrorStatus;
            Error = error.Message;
            var page = await OnGetAsync();
            if (draft is not null && !store.EnvControlled && Settings is not null)
            {
                Settings = Settings with
                {
                    Enabled = draft.Enabled,
                    Endpoint = draft.Endpoint,
                    Model = draft.Model,
                    Dimensions = draft.Dimensions,
                    MinSimilarity = Request.Form.ContainsKey("minSimilarity") ? draft.MinSimilarity : Settings.MinSimilarity
                };
            }
            return page;
        }
    }

    public async Task<IActionResult> OnPostTestAsync([FromForm] EmbeddingSettingsInput input, CancellationToken ct)
    {
        JsonResult Failed(string error) => new(new { ok = false, error }) { StatusCode = ErrorStatus };
        try
        {
            var (dimensions, latencyMs) = await store.TestEmbeddingSettingsAsync(Owner, SessionVersion, ValidateForm(input), ct);
            return new JsonResult(new { ok = true, dimensions, latencyMs });
        }
        catch (UnauthorizedAccessException)
        {
            await HttpContext.SignOutAsync();
            return Unauthorized();
        }
        catch (EmbeddingSettingsException error)
        {
            return Failed(error.Message);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return Failed(T("连接超时，请检查节点。", "Connection timed out. Check the endpoint."));
        }
        catch (HttpRequestException error)
        {
            // The remote server controls its response text. Only surface the numeric status.
            return Failed(error.StatusCode is { } code
                ? T($"节点返回 HTTP {(int)code}，请检查接口地址、模型与密钥。", $"HTTP {(int)code}. Check the endpoint, model and key.")
                : T("无法连接节点，请检查接口地址、网络与证书。", "Cannot connect. Check the endpoint, network and certificate."));
        }
        catch (Exception error) when (error is InvalidDataException or JsonException or IOException or NotSupportedException)
        {
            return Failed(T("节点响应无效，请检查模型与向量维度。", "Invalid response. Check the model and vector dimensions."));
        }
    }
}
