using System.Security.Cryptography;
using Npgsql;

namespace ProjectHub.Core;

internal sealed record ConnectorAccess(Guid ConnectorId, Guid ProjectId, string ProjectName, string Name, string AccessMode);
public sealed record ManagedConnector(Guid Id, Guid ProjectId, string ProjectName, string Name, string AccessMode,
    DateTimeOffset CreatedAt, DateTimeOffset? RevokedAt, DateTimeOffset? LastUsedAt);
internal sealed record ConnectorOffer(Guid Id, string Token);

public sealed partial class CoreStore
{
    private const string ConnectorSchema = """
        CREATE TABLE projecthub.connectors (
            id uuid PRIMARY KEY,
            project_id uuid NOT NULL REFERENCES projecthub.projects(id),
            name varchar(120) NOT NULL,
            access_mode text NOT NULL CHECK (access_mode IN ('readOnly','readWrite')),
            request_id uuid NOT NULL UNIQUE,
            token_digest bytea UNIQUE,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            revoked_at timestamptz,
            CHECK ((token_digest IS NULL) = (revoked_at IS NOT NULL)),
            UNIQUE(project_id,id)
        );
        ALTER TABLE projecthub.audit_log ADD COLUMN connector_id uuid REFERENCES projecthub.connectors(id);
        CREATE INDEX activity_by_connector ON projecthub.audit_log(connector_id,occurred_at DESC)
            WHERE connector_id IS NOT NULL;
        """;

    internal async Task<ConnectorOffer?> IssueConnectorAsync(Guid ownerId, long sessionVersion, Guid projectId,
        string name, string accessMode, Guid requestId)
    {
        if (!IsValidName(name, 120) || accessMode is not ("readOnly" or "readWrite") ||
            projectId == Guid.Empty || requestId == Guid.Empty)
            throw new ArgumentException();

        var id = Guid.NewGuid();
        var token = "ncm_" + Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn, tx, ownerId, sessionVersion);
        // A replay of the issue form must neither mint an extra credential nor reveal a previous one.
        await using var issue = Query(conn, tx, """
            INSERT INTO projecthub.connectors(id,project_id,name,access_mode,request_id,token_digest)
            SELECT $1,id,$2,$3,$4,$5 FROM projecthub.projects WHERE owner_id=$6 AND id=$7
            ON CONFLICT(request_id) DO NOTHING
            """, id, name.Trim(), accessMode, requestId, TokenDigest(token), ownerId, projectId);
        if (await issue.ExecuteNonQueryAsync() != 1) return null;
        await AuditAsync(conn, tx, ownerId, "connector.created", projectId,
            objectId: id, requestId: requestId, detail: accessMode);
        await tx.CommitAsync();
        return new(id, token);
    }

    internal async Task<bool> RevokeConnectorAsync(Guid ownerId, long sessionVersion, Guid connectorId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn, tx, ownerId, sessionVersion);
        await using var revoke = Query(conn, tx, """
            UPDATE projecthub.connectors c SET token_digest=NULL,revoked_at=clock_timestamp()
            FROM projecthub.projects p
            WHERE c.id=$1 AND c.project_id=p.id AND p.owner_id=$2 AND c.revoked_at IS NULL
            RETURNING c.project_id
            """, connectorId, ownerId);
        if (await revoke.ExecuteScalarAsync() is not Guid projectId) return false;
        await AuditAsync(conn, tx, ownerId, "connector.revoked", projectId, objectId: connectorId);
        await tx.CommitAsync();
        return true;
    }

    internal async Task<List<ManagedConnector>> ListConnectorsAsync(Guid owner, Guid? projectId = null)
    {
        await using var cmd = AdminQuery("""
            SELECT c.id,c.project_id,p.name,c.name,c.access_mode,c.created_at,c.revoked_at,
                (SELECT max(a.occurred_at) FROM projecthub.audit_log a
                 WHERE a.connector_id=c.id AND a.result='success' AND a.entry='mcp')
            FROM projecthub.connectors c JOIN projecthub.projects p ON p.id=c.project_id
            WHERE p.owner_id=$1 AND ($2::uuid IS NULL OR c.project_id=$2)
            ORDER BY c.revoked_at IS NOT NULL,c.created_at DESC,c.id
            """, owner, projectId);
        await using var reader = await cmd.ExecuteReaderAsync();
        var connectors = new List<ManagedConnector>();
        while (await reader.ReadAsync())
            connectors.Add(new(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3),
                reader.GetString(4), reader.GetDateTime(5), reader.IsDBNull(6) ? null : reader.GetDateTime(6),
                reader.IsDBNull(7) ? null : reader.GetDateTime(7)));
        return connectors;
    }

    internal async Task<ConnectorAccess?> AuthenticateConnectorAsync(string token)
    {
        if (token.Length != 68 || !token.StartsWith("ncm_", StringComparison.Ordinal)) return null;
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        return await ReadConnectorAsync(conn, tx, token);
    }

    private static async Task<ConnectorAccess?> ReadConnectorAsync(NpgsqlConnection conn, NpgsqlTransaction tx, string token)
    {
        await using var cmd = Query(conn, tx, """
            SELECT c.id,c.project_id,p.name,c.name,c.access_mode FROM projecthub.connectors c
            JOIN projecthub.projects p ON p.id=c.project_id
            WHERE c.token_digest=$1 AND c.revoked_at IS NULL FOR SHARE OF c
            """, TokenDigest(token));
        await using var reader = await cmd.ExecuteReaderAsync();
        return await reader.ReadAsync()
            ? new(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3), reader.GetString(4))
            : null;
    }

    // Keep the grant locked until the operation commits, even if the same token passed the HTTP check.
    private static async Task<ConnectorAccess> RequireConnectorAsync(NpgsqlConnection conn, NpgsqlTransaction tx,
        string token, bool write)
    {
        var access = await ReadConnectorAsync(conn, tx, token)
            ?? throw new MemoryApiError(401, "unauthenticated", "连接器凭据无效或已撤销。");
        if (write && access.AccessMode != "readWrite")
            throw new MemoryApiError(403, "forbidden", "此连接器只有该项目的只读权限。");
        return access;
    }
}
