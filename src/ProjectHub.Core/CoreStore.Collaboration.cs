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
        string? view = null)
    {
        var vectors = await PrepareKnowledgeRecallAsync(scope, resource, query);
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireReaderAsync(conn, tx, scope);
        if (query is { Length: > 512 } || query?.Any(char.IsControl) is true || itemId == Guid.Empty || view is not (null or "brief"))
            throw InvalidInput();
        if (resource == "knowledge" && (view == "brief" || !string.IsNullOrWhiteSpace(query)))
            return await FindKnowledgeAsync(conn, tx, scope.ProjectId, query?.Trim() ?? "", view == "brief", vectors);
        if (resource == "history") CaptureObject(itemId);
        await using var rows = resource switch
        {
            "knowledge" => Query(conn, tx, """
                SELECT record FROM (
                    SELECT DISTINCT ON (item_id) record,created_at,item_id
                    FROM projecthub.knowledge_records WHERE project_id=$1 ORDER BY item_id,version DESC
                ) latest
                ORDER BY created_at DESC,item_id
                """, scope.ProjectId),
            "history" => Query(conn, tx, """
                SELECT record FROM projecthub.knowledge_records WHERE project_id=$1 AND item_id=$2 ORDER BY version DESC
                """, scope.ProjectId, itemId),
            _ => throw new ArgumentOutOfRangeException(nameof(resource))
        };
        return await ReadListAsync(rows);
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
