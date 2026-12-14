using System.Security.Cryptography;
using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    private const string MemoryCheckSchema = """
        CREATE TABLE projecthub.memory_checks (
            project_id uuid NOT NULL,
            connector_id uuid NOT NULL,
            request_id uuid NOT NULL,
            title varchar(160) NOT NULL,
            outcome text NOT NULL CHECK(outcome IN ('pending','saved','unchanged','blocked','failed','proposed','rejected')),
            fingerprint bytea,
            commit_id uuid REFERENCES projecthub.knowledge_versions(commit_id),
            error_code text,
            started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            FOREIGN KEY(project_id,connector_id) REFERENCES projecthub.connectors(project_id,id),
            PRIMARY KEY(connector_id,request_id)
        );
        CREATE INDEX memory_checks_by_project ON projecthub.memory_checks(project_id,updated_at DESC);
        CREATE TABLE projecthub.connector_requests (
            connector_id uuid NOT NULL,
            project_id uuid NOT NULL,
            operation text NOT NULL,
            request_id uuid NOT NULL,
            fingerprint bytea NOT NULL,
            reply jsonb,
            PRIMARY KEY(connector_id,project_id,operation,request_id),
            FOREIGN KEY(project_id,connector_id) REFERENCES projecthub.connectors(project_id,id)
        );
        """;

    private async Task<Guid> RequireReaderAsync(NpgsqlConnection conn, NpgsqlTransaction tx, ProjectAccess scope)
    {
        var grant = await RequireConnectorAsync(conn, tx, scope, false);
        if (grant.ProjectId != scope.ProjectId || grant.ConnectorId != scope.Connector.ConnectorId)
            throw UnknownResource();
        return grant.ConnectorId;
    }

    private const string CheckReceipt = """
        SELECT jsonb_strip_nulls(jsonb_build_object(
            'requestId',c.request_id,'outcome',c.outcome,'title',c.title,'error',c.error_code,
            'commitId',c.commit_id,'itemId',k.item_id,'version',k.version,'updatedAt',c.updated_at))
        FROM projecthub.memory_checks c LEFT JOIN projecthub.knowledge_versions k ON k.commit_id=c.commit_id
        WHERE c.connector_id=$1 AND c.request_id=$2
        UNION ALL
        SELECT jsonb_strip_nulls(jsonb_build_object(
            'requestId',j.id,'jobId',j.id,'outcome',coalesce(m.outcome,j.status),
            'proposalRequestId',j.proposal_request_id,'updatedAt',coalesce(m.updated_at,j.updated_at),
            'error',m.error_code,'commitId',m.commit_id,'itemId',v.item_id,'version',v.version))
        FROM projecthub.memory_jobs j
        LEFT JOIN projecthub.memory_checks m ON m.connector_id=j.connector_id AND m.request_id=j.proposal_request_id
        LEFT JOIN projecthub.knowledge_versions v ON v.commit_id=m.commit_id
        WHERE j.connector_id=$1 AND j.id=$2 AND NOT EXISTS (
            SELECT 1 FROM projecthub.memory_checks c WHERE c.connector_id=$1 AND c.request_id=$2)
        """;

    // A queued job becomes a proposal on completion. Do not let a direct write take its receipt ID in the meantime.
    private static async Task LockMemoryRequestAsync(NpgsqlConnection conn, NpgsqlTransaction tx,
        Guid connector, Guid request, bool queue = false)
    {
        await using var mutex = Query(conn, tx,
            "SELECT pg_advisory_xact_lock(hashtextextended($1::text || $2::text, 3))", connector, request);
        await mutex.ExecuteNonQueryAsync();
        await using var used = Query(conn, tx, queue
            ? "SELECT 1 FROM projecthub.memory_checks WHERE connector_id=$1 AND request_id=$2 AND source_job_id IS NULL"
            : "SELECT 1 FROM projecthub.memory_jobs WHERE connector_id=$1 AND id=$2", connector, request);
        if (await used.ExecuteScalarAsync() != null) throw RequestInUse();
    }

    private static async Task<JsonElement> ReceiptAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid id, Guid requestId)
    {
        await using var q = Query(conn, tx, CheckReceipt, id, requestId);
        return await RecordAsync(q);
    }

    internal const int MemoryCheckPageSize = 30;

    internal async Task<List<MemoryReview>> GetMemoryChecksAsync(Guid owner, Guid project, int offset)
    {
        await using var cmd = AdminQuery("""
            SELECT c.request_id,c.title,c.outcome,c.error_code,c.updated_at,g.name,k.item_id,k.version
            FROM projecthub.memory_checks c JOIN projecthub.connectors g ON g.id=c.connector_id
            JOIN projecthub.projects p ON p.id=c.project_id
            LEFT JOIN projecthub.knowledge_versions k ON k.commit_id=c.commit_id
            WHERE p.owner_id=$1 AND c.project_id=$2
            ORDER BY c.updated_at DESC,c.request_id DESC,c.connector_id LIMIT $4 OFFSET $3
            """, owner, project, offset, MemoryCheckPageSize);
        await using var rows = await cmd.ExecuteReaderAsync();
        var result = new List<MemoryReview>();
        while (await rows.ReadAsync())
            result.Add(new(rows.GetGuid(0), rows.GetString(1), rows.GetString(2),
                rows.IsDBNull(3) ? null : rows.GetString(3), rows.GetDateTime(4), rows.GetString(5),
                rows.IsDBNull(6) ? null : rows.GetGuid(6), rows.IsDBNull(7) ? null : rows.GetInt64(7)));
        return result;
    }

    internal async Task<JsonElement> ReceiptAsync(ProjectAccess scope, Guid requestId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var grant = await RequireConnectorAsync(conn, tx, scope, false);
        return await ReceiptAsync(conn, tx, grant.ConnectorId, requestId);
    }

    internal async Task<JsonElement> CheckMemoryAsync(ProjectAccess scope, string title, string outcome, Guid requestId)
    {
        if (!IsValidName(title, 160) || requestId == Guid.Empty ||
            outcome is not ("pending" or "unchanged" or "blocked" or "failed")) throw InvalidInput();
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var grant = await RequireConnectorAsync(conn, tx, scope, true);
        if (Activity is { } activity) activity.RequestId = requestId;
        await LockMemoryRequestAsync(conn, tx, grant.ConnectorId, requestId);
        await using var mark = Query(conn, tx, """
            INSERT INTO projecthub.memory_checks AS c(project_id,connector_id,request_id,title,outcome)
            VALUES($1,$2,$3,$4,$5)
            ON CONFLICT(connector_id,request_id) DO UPDATE SET outcome=excluded.outcome,updated_at=clock_timestamp()
            WHERE c.outcome='pending' AND c.fingerprint IS NULL AND c.title=excluded.title AND excluded.outcome<>'pending'
            """, grant.ProjectId, grant.ConnectorId, requestId, title.Trim(), outcome);
        if (await mark.ExecuteNonQueryAsync() > 0)
            await AuditAsync(conn, tx, grant.ConnectorId, "memory.check", grant.ProjectId, requestId: requestId, detail: outcome);
        var receipt = await ReceiptAsync(conn, tx, grant.ConnectorId, requestId);
        if (receipt.GetProperty("title").GetString() != title.Trim()) throw RequestInUse();
        await tx.CommitAsync();
        return receipt;
    }

    private static MemoryApiError RequestInUse() => new(409, "idempotency_conflict", "This request belongs to a different change.");

    internal async Task<JsonElement> CommitMemoryAsync(ProjectAccess scope, KnowledgeInput input)
    {
        if (!IsValidName(input.Title, 160) || input.RequestId == Guid.Empty) throw InvalidInput();
        var fingerprint = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input));
        if (Activity is { } activity) activity.RequestId = input.RequestId;
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var grant = await RequireConnectorAsync(conn, tx, scope, true);
        await LockMemoryRequestAsync(conn, tx, grant.ConnectorId, input.RequestId);
        await using var reserve = Query(conn, tx, """
            INSERT INTO projecthub.memory_checks AS c(project_id,connector_id,request_id,title,outcome,fingerprint)
            VALUES($1,$2,$3,$4,'pending',$5)
            ON CONFLICT(connector_id,request_id) DO UPDATE SET fingerprint=excluded.fingerprint,title=excluded.title
            WHERE (c.fingerprint IS NULL AND c.outcome='pending') OR c.fingerprint=excluded.fingerprint
            RETURNING outcome
            """, grant.ProjectId, grant.ConnectorId, input.RequestId, input.Title.Trim(), fingerprint);
        if (await reserve.ExecuteScalarAsync() is not string status) throw RequestInUse();
        if (status != "pending")
        {
            var replay = await ReceiptAsync(conn, tx, grant.ConnectorId, input.RequestId);
            if (status == "failed")
                throw new MemoryApiError(409, replay.GetProperty("error").GetString()!, "Previous attempt failed. Correct the input and use a new request ID.");
            return replay;
        }

        await tx.SaveAsync("before_commit");
        try
        {
            var result = await SaveKnowledgeAsync(conn, tx, grant.ProjectId, grant.ConnectorId, input);
            await using var finish = Query(conn, tx, """
                UPDATE projecthub.memory_checks SET outcome='saved',commit_id=$3,updated_at=clock_timestamp()
                WHERE connector_id=$1 AND request_id=$2
                """, grant.ConnectorId, input.RequestId, result.GetProperty("commitId").GetGuid());
            await finish.ExecuteNonQueryAsync();
            await AuditAsync(conn, tx, grant.ConnectorId, "knowledge.commit", grant.ProjectId,
                objectId: result.GetProperty("itemId").GetGuid(), version: result.GetProperty("version").GetInt64(),
                requestId: input.RequestId);
        }
        catch (MemoryApiError error)
        {
            await tx.RollbackAsync("before_commit");
            await using var failure = Query(conn, tx, """
                UPDATE projecthub.memory_checks SET outcome='failed',error_code=$3,updated_at=clock_timestamp()
                WHERE connector_id=$1 AND request_id=$2
                """, grant.ConnectorId, input.RequestId, error.Code);
            await failure.ExecuteNonQueryAsync();
            await tx.CommitAsync();
            throw;
        }
        var receipt = await ReceiptAsync(conn, tx, grant.ConnectorId, input.RequestId);
        await tx.CommitAsync();
        return receipt;
    }
}

public sealed record MemoryReview(Guid Id, string Title, string Outcome, string? Error, DateTimeOffset Updated,
    string Source, Guid? ItemId, long? Version);
