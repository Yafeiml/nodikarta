using System.Security.Cryptography;
using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    private static MemoryApiError UnknownResource() => new(404, "not_found", "找不到指定资源。");
    private static MemoryApiError InvalidInput() => new(400, "invalid_argument", "请核对正文、标识和版本。");
    private static MemoryApiError VersionConflict() => new(409, "version_conflict", "当前版本或任务状态已变化。");

    private static bool ValidText(string? value, int maxLength) =>
        !string.IsNullOrWhiteSpace(value) && value.Length <= maxLength &&
        !value.Any(c => char.IsControl(c) && c is not ('\t' or '\n' or '\r'));

    private static NpgsqlCommand Query(NpgsqlConnection conn, NpgsqlTransaction tx, string sql, params object?[] args)
    {
        var cmd = new NpgsqlCommand(sql, conn, tx);
        foreach (var argument in args)
            cmd.Parameters.Add(new NpgsqlParameter { Value = argument ?? DBNull.Value });
        return cmd;
    }

    private static async Task<JsonElement> RecordAsync(NpgsqlCommand command)
    {
        var json = await command.ExecuteScalarAsync() as string ?? throw UnknownResource();
        return JsonSerializer.Deserialize<JsonElement>(json);
    }

    internal async Task<object> ListCollaborationAsync(ProjectAccess scope, string resource, string? query = null, Guid? itemId = null,
        string? view = null, long? version = null, string[]? verifyQuotes = null)
    {
        var vectors = await PrepareKnowledgeRecallAsync(scope, resource, query);
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireReaderAsync(conn, tx, scope);
        if (query is { Length: > 512 } || query?.Any(char.IsControl) is true || itemId == Guid.Empty || view is not (null or "brief"))
            throw InvalidInput();
        if (resource == "knowledge" && (view == "brief" || !string.IsNullOrWhiteSpace(query)))
            return await FindKnowledgeAsync(conn, tx, scope.ProjectId, query?.Trim() ?? "", view == "brief", vectors);
        if (resource == "history")
        {
            if (version is <= 0 || (verifyQuotes != null && version is null))
                throw InvalidHistoryCheck();
            if (verifyQuotes != null) ValidateFragments(verifyQuotes);
            CaptureObject(itemId, version);
        }
        await using var rows = resource switch
        {
            "knowledge" => Query(conn, tx, """
                SELECT record FROM (
                    SELECT DISTINCT ON (item_id) record,created_at,item_id
                    FROM projecthub.knowledge_records WHERE project_id=$1 ORDER BY item_id,version DESC
                ) latest
                ORDER BY created_at DESC,item_id
                """, scope.ProjectId),
            "history" => Query(conn, tx, RevisionByProject +
                " AND v.item_id=$2 AND ($3::bigint IS NULL OR v.version=$3) ORDER BY v.version DESC",
                scope.ProjectId, itemId, version),
            _ => throw new ArgumentOutOfRangeException(nameof(resource))
        };
        if (resource != "history" || version is null) return await ReadListAsync(rows);
        return await ReadRevisionAsync(rows, verifyQuotes);
    }

    private const string RevisionByProject = $"""
        SELECT v.record || jsonb_build_object('isCurrent', {ActiveRevision})
        FROM projecthub.knowledge_records v WHERE v.project_id=$1
        """;

    internal static MemoryApiError InvalidHistoryCheck() => new(400, "invalid_argument",
        "Use the item's positive integer version and verifyQuotes as an array of 1-12 strings. " +
        "For plain text, call verify_knowledge_quotes with the revision's commitId and quotes, one excerpt per line.");

    private static void ValidateFragments(string[] quotes)
    {
        if (quotes.Length is < 1 or > 12 || quotes.Any(q => !ValidText(q, 128)))
            throw new MemoryApiError(400, "invalid_argument",
                "Supply 1-12 nonblank excerpts, each at most 128 characters. In verify_knowledge_quotes separate them with line breaks.");
    }

    // A commit identifies one immutable revision, even after a newer decision arrives.
    // The connector's project remains part of the lookup and is checked in the same transaction.
    internal async Task<object> VerifyKnowledgeQuotesAsync(ProjectAccess scope, Guid commitId, string text)
    {
        if (commitId == Guid.Empty || text is null || text.Length > 12 * (128 + 2))
            throw new MemoryApiError(400, "invalid_argument",
                "Copy commitId from the selected revision and provide 1-12 lines of plain text, up to 128 characters each.");
        var lines = text.Replace("\r\n", "\n", StringComparison.Ordinal);
        if (lines.Contains('\r')) throw new MemoryApiError(400, "invalid_argument", "Use LF or CRLF between excerpts.");
        if (lines.EndsWith('\n')) lines = lines[..^1];
        var quotes = lines.Split('\n');
        ValidateFragments(quotes);

        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireReaderAsync(conn, tx, scope);
        await using var row = Query(conn, tx, RevisionByProject + " AND v.commit_id=$2", scope.ProjectId, commitId);
        return await ReadRevisionAsync(row, quotes);
    }

    private async Task<object> ReadRevisionAsync(NpgsqlCommand row, string[]? quotes)
    {
        var record = await RecordAsync(row);
        CaptureObject(record.GetProperty("itemId").GetGuid(), record.GetProperty("version").GetInt64());
        CaptureMatches(1);
        return new { quoteCheck = quotes == null ? null : CheckSourceFragments(record, quotes),
            items = new[] { record }, nextCursor = (string?)null };
    }

    // Compare against the selected record only. A literal occurrence cannot establish that a statement
    // is approved, accurate, or current. Exclude IDs, search aliases and metadata for other revisions.
    private object CheckSourceFragments(JsonElement record, string[] quotes)
    {
        var fields = new Dictionary<string, string>();
        foreach (var key in new[] { "title", "body", "evidence" })
            if (record.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String)
                fields[key] = value.GetString()!;
        if (record.TryGetProperty("handoff", out var handoff) && handoff.ValueKind == JsonValueKind.Object)
            foreach (var key in new[] { "nextStep", "pendingApproval" })
                if (handoff.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String)
                    fields["handoff." + key] = value.GetString()!;

        var checks = quotes.Select((quote, index) =>
        {
            var foundIn = fields.Where(pair => pair.Value.Contains(quote, StringComparison.Ordinal))
                .Select(pair => pair.Key).ToArray();
            var field = foundIn.FirstOrDefault();
            return new { index, foundIn, matchedText = field == null ? null : quote,
                context = field == null ? null : SourceContext(fields[field], quote) };
        }).ToArray();
        // Keep zero-based index for API clients. Line numbers start at 1 for users entering plain text.
        var missingLines = checks.Where(c => c.foundIn.Length == 0).Select(c => c.index + 1).ToArray();
        CaptureQuoteMatches(checks.Length - missingLines.Length, checks.Length);
        return new { allFound = missingLines.Length == 0, missingLines,
            guidance = missingLines.Length == 0
                ? "Copy matchedText exactly. Quote the stated reason without adding inferred events. Check scope, negation, approval and isCurrent."
                : "Do not use unmatched lines. Copy the corrected phrase from the record and verify it once with the same commitId. If unconfirmed, say which detail is uncertain.",
            checks,
            meaning = "Literal text only. A match does not authenticate a source or establish its reliability. " +
                "missingLines starts at 1. Context shows the first occurrence in foundIn[0]. Check the complete statement." };
    }

    private static string SourceContext(string source, string quote)
    {
        // Include nearby conditions such as "not yet approved". Never split a surrogate pair.
        var at = source.IndexOf(quote, StringComparison.Ordinal);
        var start = Math.Max(0, at - 32);
        var end = Math.Min(source.Length, at + quote.Length + 32);
        if (start > 0 && char.IsLowSurrogate(source[start])) start--;
        if (end < source.Length && char.IsLowSurrogate(source[end])) end++;
        return source[start..end];
    }

    private async Task<object> ReadListAsync(NpgsqlCommand rows)
    {
        var items = new List<JsonElement>();
        await using var reader = await rows.ExecuteReaderAsync();
        while (await reader.ReadAsync())
            items.Add(JsonSerializer.Deserialize<JsonElement>(reader.GetString(0)));
        CaptureMatches(items.Count);
        return new { items, nextCursor = (string?)null };
    }

    // Reserve the key in the same transaction as its mutation, so crashes and concurrent retries have one outcome.
    private async Task<JsonElement> StoreAssetAsync(ProjectAccess scope, Guid requestId, object input,
        Func<NpgsqlConnection, NpgsqlTransaction, Guid, Task<JsonElement>> mutate)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        const string operation = "asset.publish";
        var grant = await RequireConnectorAsync(conn, tx, scope.Token, true);
        if (grant.ProjectId != scope.ProjectId || grant.ConnectorId != scope.Connector.ConnectorId)
            throw UnknownResource();
        var principal = grant.ConnectorId;
        if (requestId == Guid.Empty)
            throw InvalidInput();
        if (Activity is { } request) request.RequestId = requestId;
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { BindingId = Guid.Empty, input }));
        await using var reserve = Query(conn, tx, """
            INSERT INTO projecthub.connector_requests(connector_id,project_id,operation,request_id,fingerprint)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING
            """, principal, scope.ProjectId, operation, requestId, fingerprint);
        if (await reserve.ExecuteNonQueryAsync() == 0)
        {
            await using var prior = Query(conn, tx, """
                SELECT reply FROM projecthub.connector_requests WHERE connector_id=$1 AND project_id=$2
                    AND operation=$3 AND request_id=$4 AND fingerprint=$5
                """, principal, scope.ProjectId, operation, requestId, fingerprint);
            var json = await prior.ExecuteScalarAsync() as string;
            if (json is null)
                throw new MemoryApiError(409, "idempotency_conflict", "请求标识已用于其他内容。");
            return JsonSerializer.Deserialize<JsonElement>(json);
        }
        var result = await mutate(conn, tx, principal);
        await using var save = Query(conn, tx, """
            UPDATE projecthub.connector_requests SET reply=$5::jsonb
            WHERE connector_id=$1 AND project_id=$2 AND operation=$3 AND request_id=$4
            """, principal, scope.ProjectId, operation, requestId, result.GetRawText());
        await save.ExecuteNonQueryAsync();
        await AuditAsync(conn, tx, principal, operation, scope.ProjectId, connectorId: principal,
            objectId: result.GetProperty("assetId").GetGuid(),
            version: result.TryGetProperty("version", out var version) ? version.GetInt64() : null, requestId: requestId);
        await tx.CommitAsync();
        return result;
    }

    private static async Task<JsonElement> SaveKnowledgeAsync(NpgsqlConnection conn, NpgsqlTransaction tx,
        Guid projectId, Guid connector, KnowledgeInput input)
    {
        if (!IsValidName(input.Title, 160) || !ValidText(input.Body, 32000) || !ValidText(input.Evidence, 4000) ||
            input.ItemId == Guid.Empty || input.RelatedTaskId.HasValue || input.BaseVersion is < 0 or long.MaxValue ||
            (input.BaseVersion != 0 && input.ItemId is null))
            throw InvalidInput();
        var item = input.ItemId ?? Guid.NewGuid();
        var (validity, predecessor, predecessorVersion) = await PrepareKnowledgeValidityAsync(conn, tx, projectId, item, input);
        await using var insert = Query(conn, tx, """
            INSERT INTO projecthub.knowledge_versions(item_id,version,project_id,connector_id,title,body,evidence,
                validity,supersedes_item_id,supersedes_version,handoff)
            SELECT $1,$2+1::bigint,$3,$4,$5,$6,$7,jsonb_strip_nulls($8::jsonb),$9::uuid,$10::bigint,
                coalesce(jsonb_strip_nulls($11::jsonb), (SELECT handoff FROM projecthub.knowledge_versions
                    WHERE project_id=$3 AND item_id=$1 AND version=$2))
            WHERE $2=0 OR EXISTS (
                SELECT 1 FROM projecthub.knowledge_versions WHERE project_id=$3 AND item_id=$1 AND version=$2)
            ON CONFLICT (project_id,item_id,version) DO NOTHING RETURNING commit_id
            """, item, input.BaseVersion, projectId, connector, input.Title.Trim(), input.Body, input.Evidence,
            validity is null ? null : JsonSerializer.Serialize(validity, JsonSerializerOptions.Web), predecessor, predecessorVersion,
            input.Handoff is null ? null : JsonSerializer.Serialize(input.Handoff, JsonSerializerOptions.Web));
        if (await insert.ExecuteScalarAsync() is not Guid commit)
            throw VersionConflict();
        await SaveKnowledgeAssetRefsAsync(conn, tx, projectId, item, input.BaseVersion, input.AssetRefs);
        await SaveKnowledgeAliasesAsync(conn, tx, projectId, item, input.BaseVersion, input.Aliases);
        await using var saved = Query(conn, tx, "SELECT record FROM projecthub.knowledge_records WHERE commit_id=$1", commit);
        return await RecordAsync(saved);
    }
}
