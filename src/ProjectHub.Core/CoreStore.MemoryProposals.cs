using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

internal sealed record MemoryProposal(Guid ConnectorId, string Source, KnowledgeInput Candidate, bool Revoked,
    Guid? JobId, string? Error, JsonElement? Current, string? SourceSummary);

public sealed partial class CoreStore
{
    private const string ProposalSchema = """
        ALTER TABLE projecthub.memory_checks
            ADD COLUMN proposal jsonb,
            ADD COLUMN proposal_key bytea,
            ADD COLUMN source_job_id uuid,
            ADD COLUMN source_summary text,
            ADD CHECK ((proposal IS NULL) = (proposal_key IS NULL));
        CREATE UNIQUE INDEX unique_memory_proposal ON projecthub.memory_checks(connector_id,proposal_key)
            WHERE proposal_key IS NOT NULL;
        CREATE INDEX pending_memory_proposals ON projecthub.memory_checks(project_id,started_at,connector_id,request_id)
            WHERE outcome='proposed';
        """;

    internal async Task<JsonElement> ProposeMemoryAsync(ProjectAccess scope, KnowledgeInput input)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var grant = await RequireConnectorAsync(conn, tx, scope, true);
        if (scope.ProjectId != grant.ProjectId || scope.Connector.ConnectorId != grant.ConnectorId)
            throw UnknownResource();
        await LockMemoryRequestAsync(conn, tx, grant.ConnectorId, input.RequestId);
        var receipt = await StoreProposalAsync(conn, tx, grant.ProjectId, grant.ConnectorId, null, null, input);
        await tx.CommitAsync();
        return receipt;
    }

    private async Task<JsonElement> ProposeMemoryFromJobAsync(NpgsqlConnection conn, NpgsqlTransaction tx,
        Guid projectId, Guid connectorId, Guid jobId, KnowledgeInput input)
    {
        await using var gate = Query(conn, tx, """
            SELECT j.fingerprint FROM projecthub.connectors c JOIN projecthub.memory_jobs j
                ON j.project_id=c.project_id AND j.connector_id=c.id AND j.id=$3
            WHERE c.project_id=$1 AND c.id=$2 AND c.access_mode='readWrite' AND c.revoked_at IS NULL
            FOR SHARE OF c
            """, projectId, connectorId, jobId);
        if (input.RequestId != jobId || await gate.ExecuteScalarAsync() is not byte[] sourceKey)
            throw new MemoryApiError(403, "forbidden", "连接器授权已失效。");
        // A model can produce a different paraphrase on every run. Compare its original source instead.
        return await StoreProposalAsync(conn, tx, projectId, connectorId, jobId, sourceKey, input);
    }

    private async Task<JsonElement> StoreProposalAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid project,
        Guid connector, Guid? jobId, byte[]? sourceKey, KnowledgeInput input)
    {
        if (input.RequestId == Guid.Empty || !IsValidName(input.Title, 160) ||
            !ValidText(input.Body, 32000) || !ValidText(input.Evidence, 4000) ||
            input.ItemId == Guid.Empty || input.RelatedTaskId.HasValue ||
            input.BaseVersion is < 0 or long.MaxValue || input.ItemId.HasValue != (input.BaseVersion > 0) ||
            input.Aliases is { Length: > 12 } || input.Aliases?.Any(a => !IsValidName(a, 64)) == true)
            throw InvalidInput();
        if (Activity is { } activity) activity.RequestId = input.RequestId;
        if (input.Aliases is { } aliases)
        {
            var clean = aliases.Select(a => a.Trim().Normalize(NormalizationForm.FormKC))
                .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            if (clean.Any(a => a.Length is < 2 or > 64 || !SearchWord.IsMatch(a.ToLowerInvariant())))
                throw InvalidInput();
            input = input with { Aliases = clean };
        }

        // The source connector, target revision, candidate and evidence identify a proposal across retries.
        // A distinct request ID alone must not bring a rejected item back into the review queue.
        var key = sourceKey ?? SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input with { RequestId = Guid.Empty }));
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { operation = "propose", input }));
        await using var serialize = Query(conn, tx, "SELECT pg_advisory_xact_lock($1)", BitConverter.ToInt64(key));
        await serialize.ExecuteNonQueryAsync();
        await using var prior = Query(conn, tx, """
            SELECT request_id FROM projecthub.memory_checks
            WHERE connector_id=$1 AND proposal_key=$2
            """, connector, key);
        if (await prior.ExecuteScalarAsync() is Guid original)
        {
            if (original != input.RequestId)
            {
                await using var finish = Query(conn, tx, """
                    UPDATE projecthub.memory_checks SET outcome='unchanged',fingerprint=$3,updated_at=clock_timestamp()
                    WHERE connector_id=$1 AND request_id=$2 AND outcome='pending' AND fingerprint IS NULL AND title=$4
                    """, connector, input.RequestId, fingerprint, input.Title.Trim());
                if (await finish.ExecuteNonQueryAsync() == 0)
                {
                    await using var occupied = Query(conn, tx, """
                        SELECT 1 FROM projecthub.memory_checks WHERE connector_id=$1 AND request_id=$2
                            AND fingerprint IS DISTINCT FROM $3
                        """, connector, input.RequestId, fingerprint);
                    if (await occupied.ExecuteScalarAsync() is not null) throw RequestInUse();
                }
            }
            return await ReceiptAsync(conn, tx, connector, original);
        }

        await using var insert = Query(conn, tx, """
            INSERT INTO projecthub.memory_checks AS c
                (project_id,connector_id,request_id,title,outcome,fingerprint,proposal_key,proposal,source_job_id,source_summary)
            VALUES($1,$2,$3,$4,'proposed',$5,$6,$7::jsonb,$8::uuid,
                (SELECT source_summary FROM projecthub.memory_jobs WHERE project_id=$1 AND connector_id=$2 AND id=$8))
            ON CONFLICT(connector_id,request_id) DO UPDATE SET title=excluded.title,outcome='proposed',
                fingerprint=excluded.fingerprint,proposal_key=excluded.proposal_key,proposal=excluded.proposal,
                source_job_id=excluded.source_job_id,source_summary=excluded.source_summary,updated_at=clock_timestamp()
            WHERE c.outcome='pending' AND c.fingerprint IS NULL
            """, project, connector, input.RequestId, input.Title.Trim(), fingerprint, key,
            JsonSerializer.Serialize(input, JsonSerializerOptions.Web), jobId);
        if (await insert.ExecuteNonQueryAsync() != 1) throw RequestInUse();

        await PrepareKnowledgeValidityAsync(conn, tx, project, input.ItemId ?? Guid.NewGuid(), input);
        if (input.AssetRefs is { Length: > 0 } refs)
        {
            if (refs.Length > 32 || refs.Any(r => r is null || r.AssetId == Guid.Empty || r.Version <= 0 ||
                    r.Role is not ("used" or "evidence" or "deliverable")
                    || r.Locator is not null && !IsValidName(r.Locator, 512)) ||
                refs.Count(r => r.Role == "deliverable") > 1 || refs.Distinct().Count() != refs.Length)
                throw InvalidInput();
            await using var assets = Query(conn, tx, """
                SELECT count(*) FROM unnest($2::uuid[], $3::integer[]) r(asset_id,version)
                JOIN projecthub.asset_versions a ON a.project_id=$1 AND a.asset_id=r.asset_id AND a.version=r.version
                """, project, refs.Select(r => r.AssetId).ToArray(), refs.Select(r => r.Version).ToArray());
            if ((long)(await assets.ExecuteScalarAsync())! != refs.Length) throw UnknownResource();
        }
        await AuditAsync(conn, tx, connector, "memory.propose", project, requestId: input.RequestId, connectorId: connector);
        return await ReceiptAsync(conn, tx, connector, input.RequestId);
    }

    internal const int ProposalPageSize = 10;

    internal async Task<List<MemoryProposal>> PendingProposalsAsync(Guid owner, Guid project, int offset)
    {
        await using var cmd = AdminQuery("""
            WITH page AS MATERIALIZED (
                SELECT m.* FROM projecthub.memory_checks m JOIN projecthub.projects p ON p.id=m.project_id
                WHERE p.owner_id=$1 AND p.id=$2 AND m.outcome='proposed'
                ORDER BY m.started_at,m.connector_id,m.request_id LIMIT $4 OFFSET $3
            )
            SELECT c.id,c.name,m.proposal,c.revoked_at IS NOT NULL,m.source_job_id,m.error_code,head.record,m.source_summary
            FROM page m JOIN projecthub.connectors c ON c.project_id=m.project_id AND c.id=m.connector_id
            LEFT JOIN LATERAL (
                SELECT record FROM projecthub.knowledge_records k WHERE k.project_id=m.project_id
                    AND k.item_id=coalesce(m.proposal->>'itemId',m.proposal#>>'{validity,supersedesItemId}')::uuid
                ORDER BY k.version DESC LIMIT 1
            ) head ON true
            ORDER BY m.started_at,m.connector_id,m.request_id
            """, owner, project, offset, ProposalPageSize);
        await using var reader = await cmd.ExecuteReaderAsync();
        var result = new List<MemoryProposal>();
        while (await reader.ReadAsync())
            result.Add(new(reader.GetGuid(0), reader.GetString(1),
                JsonSerializer.Deserialize<KnowledgeInput>(reader.GetString(2), JsonSerializerOptions.Web)!,
                reader.GetBoolean(3), reader.IsDBNull(4) ? null : reader.GetGuid(4),
                reader.IsDBNull(5) ? null : reader.GetString(5),
                reader.IsDBNull(6) ? null : JsonSerializer.Deserialize<JsonElement>(reader.GetString(6)),
                reader.IsDBNull(7) ? null : reader.GetString(7)));
        return result;
    }

    internal async Task<string> ReviewProposalAsync(Guid owner, long sessionVersion, Guid project,
        Guid connector, Guid request, bool approve)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn, tx, owner, sessionVersion);
        await using var select = Query(conn, tx, """
            SELECT m.proposal,m.outcome,c.revoked_at IS NULL AND c.access_mode='readWrite'
            FROM projecthub.memory_checks m JOIN projecthub.projects p ON p.id=m.project_id
            JOIN projecthub.connectors c ON c.id=m.connector_id AND c.project_id=m.project_id
            WHERE p.owner_id=$1 AND p.id=$2 AND c.id=$3 AND m.request_id=$4 AND m.proposal IS NOT NULL
            FOR SHARE OF c FOR UPDATE OF m
            """, owner, project, connector, request);
        KnowledgeInput proposal;
        string outcome;
        bool writable;
        await using (var row = await select.ExecuteReaderAsync())
        {
            if (!await row.ReadAsync()) throw new KeyNotFoundException();
            proposal = JsonSerializer.Deserialize<KnowledgeInput>(row.GetString(0), JsonSerializerOptions.Web)!;
            outcome = row.GetString(1);
            writable = row.GetBoolean(2);
        }
        if (outcome != "proposed") return outcome;

        string? error = null;
        JsonElement? saved = null;
        if (approve && !writable) error = "forbidden";
        else if (approve)
        {
            await tx.SaveAsync("before_approval");
            try
            {
                // SaveKnowledgeAsync locks both version heads and rechecks the proposal's original baseVersion.
                var record = await SaveKnowledgeAsync(conn, tx, project, connector, proposal);
                if (record.GetProperty("validity").GetProperty("status").GetString() == "superseded")
                    throw VersionConflict();
                saved = record;
            }
            catch (MemoryApiError failure)
            {
                await tx.RollbackAsync("before_approval");
                error = failure.Code;
            }
        }

        outcome = error != null ? "proposed" : approve ? "saved" : "rejected";
        await using var update = Query(conn, tx, """
            UPDATE projecthub.memory_checks SET outcome=$3,error_code=$4::text,commit_id=$5::uuid,
                source_summary=CASE WHEN $3='proposed' THEN source_summary END,updated_at=clock_timestamp()
            WHERE connector_id=$1 AND request_id=$2
            """, connector, request, outcome, error, saved?.GetProperty("commitId").GetGuid());
        await update.ExecuteNonQueryAsync();
        if (error is null)
            await AuditAsync(conn, tx, owner, approve ? "memory.confirm" : "memory.reject", project,
                objectId: saved?.GetProperty("itemId").GetGuid(), version: saved?.GetProperty("version").GetInt64(),
                requestId: request, connectorId: connector);
        await tx.CommitAsync();
        return error ?? outcome;
    }
}
