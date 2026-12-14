using System.Security.Cryptography;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;

namespace ProjectHub.Core;

internal sealed record ConnectorAccess(Guid ConnectorId, Guid ProjectId, string ProjectName, string Name, string AccessMode, string Audience="internal")
{
    public object ProjectInfo() => Audience=="internal"
        ? new { ProjectId, name=ProjectName, AccessMode }
        : new { ProjectId, name=ProjectName, AccessMode, Audience };
}
public sealed record ManagedConnector(Guid Id, Guid ProjectId, string ProjectName, string Name, string AccessMode,
    DateTimeOffset CreatedAt, DateTimeOffset? RevokedAt, DateTimeOffset? LastUsedAt, Guid KeyId, long KeyVersion, bool RequiresProject, string Audience="internal", Guid? MemberId=null);
public sealed record ConnectorPermission(Guid ProjectId, string AccessMode, string Audience="internal");
internal sealed record ConnectorOffer(Guid Id, string Token);
internal enum ConnectorSecretStatus { Available, Unavailable, Legacy, DecryptionFailed }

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


    // The old connector id remains the source of every historical record. One
    // key now owns independent grants; removing and re-adding creates a new one.
    private const string ProjectKeysSchema = """
        CREATE TABLE projecthub.connector_keys (
            id uuid PRIMARY KEY,
            owner_id uuid NOT NULL REFERENCES projecthub.owner_account(id),
            request_id uuid NOT NULL UNIQUE,
            token_digest bytea UNIQUE,
            version bigint NOT NULL DEFAULT 1,
            requires_project boolean NOT NULL DEFAULT false,
            revoked_at timestamptz,
            CHECK ((token_digest IS NULL) = (revoked_at IS NOT NULL))
        );
        INSERT INTO projecthub.connector_keys(id,owner_id,request_id,token_digest,revoked_at)
            SELECT c.id,p.owner_id,c.request_id,c.token_digest,c.revoked_at
            FROM projecthub.connectors c JOIN projecthub.projects p ON p.id=c.project_id;
        ALTER TABLE projecthub.connectors ADD COLUMN key_id uuid REFERENCES projecthub.connector_keys(id);
        UPDATE projecthub.connectors SET key_id=id;
        ALTER TABLE projecthub.connectors ALTER COLUMN key_id SET NOT NULL, DROP COLUMN token_digest;
        CREATE UNIQUE INDEX active_project_grant ON projecthub.connectors(key_id,project_id) WHERE revoked_at IS NULL;
        CREATE TABLE projecthub.launcher_logins (
            id uuid PRIMARY KEY, key_id uuid NOT NULL REFERENCES projecthub.connector_keys(id),
            token_digest bytea NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        CREATE INDEX launcher_key ON projecthub.launcher_logins(key_id);
        CREATE TABLE projecthub.launcher_bindings (
            login_id uuid NOT NULL REFERENCES projecthub.launcher_logins(id) ON DELETE CASCADE,
            binding_id uuid NOT NULL, connector_id uuid NOT NULL REFERENCES projecthub.connectors(id),
            token_digest bytea NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY(login_id,binding_id)
        );
        CREATE INDEX launcher_grant ON projecthub.launcher_bindings(connector_id);
        """;

    private static void ValidatePermissions(IReadOnlyList<ConnectorPermission> permissions)
    {
        if (permissions.Count is 0 or > 256 ||
            permissions.Any(p => p.ProjectId == Guid.Empty || p.AccessMode is not ("readOnly" or "readWrite") ||
                p.Audience is not ("internal" or "published" or "support") ||
                p.Audience!="internal" && p.AccessMode!="readOnly") ||
            permissions.Select(p => p.ProjectId).Distinct().Count() != permissions.Count)
            throw new ArgumentException();
    }

    private static async Task<bool> OwnsAllAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid owner,
        IReadOnlyList<ConnectorPermission> permissions)
    {
        await using var count = Query(conn, tx, """
            SELECT count(*) FROM projecthub.projects WHERE owner_id=$1 AND id=ANY($2)
            """, owner, permissions.Select(p => p.ProjectId).ToArray());
        return (long)(await count.ExecuteScalarAsync())! == permissions.Count;
    }

    private async Task AddGrantAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid owner, Guid key,
        Guid grant, string name, ConnectorPermission permission, Guid requestId)
    {
        await using var create = Query(conn, tx, """
            INSERT INTO projecthub.connectors(id,key_id,project_id,name,access_mode,request_id,audience)
            VALUES ($1,$2,$3,$4,$5,$6,$7)
            """, grant,key,permission.ProjectId,name,permission.AccessMode,requestId,permission.Audience);
        await create.ExecuteNonQueryAsync();
        await AuditAsync(conn, tx, owner, "connector.created", permission.ProjectId,
            objectId:grant,requestId:requestId,detail:permission.Audience=="internal"?permission.AccessMode:permission.Audience);
    }

    internal async Task<ConnectorOffer?> IssueConnectorAsync(Guid ownerId, long sessionVersion,
        string name, IReadOnlyList<ConnectorPermission> permissions, Guid requestId)
    {
        if (!IsValidName(name,120) || requestId == Guid.Empty) throw new ArgumentException();
        ValidatePermissions(permissions);
        var key = Guid.NewGuid();
        var token = NewSecret("ncm_");
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,ownerId,sessionVersion);
        if (!await OwnsAllAsync(conn,tx,ownerId,permissions)) return null;
        await using var create = Query(conn, tx, """
            INSERT INTO projecthub.connector_keys(id,owner_id,request_id,token_digest,requires_project,protected_token)
            VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(request_id) DO NOTHING
            """, key,ownerId,requestId,TokenDigest(token),permissions.Count>1,ConnectorProtector.Protect(token));
        if (await create.ExecuteNonQueryAsync()!=1) return null;
        for (var i=0;i<permissions.Count;i++)
            await AddGrantAsync(conn,tx,ownerId,key,i==0?key:Guid.NewGuid(),name.Trim(),permissions[i],
                i==0?requestId:Guid.NewGuid());
        await tx.CommitAsync();
        return new(key,token);
    }

    internal async Task<ConnectorOffer?> RotateConnectorAsync(Guid ownerId, long sessionVersion,
        Guid keyId, long keyVersion)
    {
        if (keyId == Guid.Empty || keyVersion < 1) throw new ArgumentException();
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn, tx, ownerId, sessionVersion);

        // Lock the same row used by permission edits and launcher provisioning.
        // Retrying an already accepted form cannot rotate a second time.
        var token = NewSecret("ncm_");
        await using var rotate = Query(conn, tx, """
            UPDATE projecthub.connector_keys SET token_digest=$1,protected_token=$5,version=version+1
            WHERE id=$2 AND owner_id=$3 AND version=$4 AND revoked_at IS NULL AND member_id IS NULL
            RETURNING version
            """, TokenDigest(token), keyId, ownerId, keyVersion, ConnectorProtector.Protect(token));
        if (await rotate.ExecuteScalarAsync() is not long nextVersion) return null;
        var grants = await ActiveGrantsAsync(conn, tx, keyId);
        if (grants.Count == 0) return null;

        await InvalidateLauncherAccessAsync(conn, tx, keyId);
        var requestId = Guid.NewGuid();
        foreach (var grant in grants)
            await AuditAsync(conn, tx, ownerId, "connector.rotated", grant.ProjectId,
                objectId: grant.ConnectorId, version: nextVersion, requestId: requestId);
        await tx.CommitAsync();
        return new(keyId, token);
    }

    internal async Task<(ConnectorSecretStatus Status, string? Token)> RevealConnectorSecretAsync(
        Guid ownerId, long sessionVersion, Guid keyId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn, tx, ownerId, sessionVersion);
        await using var find = Query(conn, tx, """
            SELECT protected_token,token_digest FROM projecthub.connector_keys k
            WHERE k.id=$1 AND k.owner_id=$2 AND k.revoked_at IS NULL AND k.member_id IS NULL
              AND EXISTS (SELECT 1 FROM projecthub.connectors c WHERE c.key_id=k.id AND c.revoked_at IS NULL)
            FOR SHARE OF k
            """, keyId, ownerId);
        await using var row = await find.ExecuteReaderAsync();
        if (!await row.ReadAsync()) return (ConnectorSecretStatus.Unavailable, null);
        if (row.IsDBNull(0) || string.IsNullOrEmpty(row.GetString(0))) return (ConnectorSecretStatus.Legacy, null);
        try
        {
            var token = ConnectorProtector.Unprotect(row.GetString(0));
            // A valid ciphertext for another key or an earlier rotation is not this key's secret.
            if (!CryptographicOperations.FixedTimeEquals(TokenDigest(token), row.GetFieldValue<byte[]>(1)))
                return (ConnectorSecretStatus.DecryptionFailed, null);
            return (ConnectorSecretStatus.Available, token);
        }
        catch (CryptographicException)
        {
            return (ConnectorSecretStatus.DecryptionFailed, null);
        }
    }

    private static async Task InvalidateLauncherAccessAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid keyId)
    {
        // launcher_bindings is deleted by ON DELETE CASCADE. Keep the grants
        // themselves: they own project history, audit references and receipts.
        await using var clear = Query(conn, tx, "DELETE FROM projecthub.launcher_logins WHERE key_id=$1", keyId);
        await clear.ExecuteNonQueryAsync();
    }

    internal Task<bool> RevokeConnectorAsync(Guid ownerId, long sessionVersion, Guid connectorId) =>
        ChangeGrantsAsync(ownerId,sessionVersion,connectorId,null,null);

    internal Task<bool> UpdateConnectorAsync(Guid ownerId, long sessionVersion, Guid keyId, long keyVersion,
        IReadOnlyList<ConnectorPermission> permissions)
    {
        ValidatePermissions(permissions);
        return ChangeGrantsAsync(ownerId,sessionVersion,keyId,keyVersion,permissions);
    }

    private async Task<bool> ChangeGrantsAsync(Guid owner, long sessionVersion, Guid key, long? version,
        IReadOnlyList<ConnectorPermission>? permissions)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        if (permissions!=null && !await OwnsAllAsync(conn,tx,owner,permissions)) return false;
        await using var update = Query(conn, tx, """
            UPDATE projecthub.connector_keys SET version=version+1,
                token_digest=CASE WHEN $4 THEN NULL ELSE token_digest END,
                protected_token=CASE WHEN $4 THEN NULL ELSE protected_token END,
                revoked_at=CASE WHEN $4 THEN clock_timestamp() ELSE NULL END,
                requires_project=requires_project OR $5
            WHERE id=$1 AND owner_id=$2 AND revoked_at IS NULL AND ($3::bigint IS NULL OR version=$3) AND ($4 OR member_id IS NULL)
            """, key,owner,version,permissions==null,permissions?.Count>1);
        if(await update.ExecuteNonQueryAsync()!=1) return false;
        var grants=await ActiveGrantsAsync(conn,tx,key);
        if(grants.Count==0) return false;
        var next=permissions?.ToDictionary(p=>p.ProjectId) ?? [];
        foreach(var g in grants)
        {
            next.Remove(g.ProjectId,out var wanted);
            // Internal read, published content and support all have readOnly
            // access to knowledge. Compare both fields before retaining a binding.
            if(wanted!=null && wanted.AccessMode==g.AccessMode && wanted.Audience==g.Audience) continue;
            await using var edit=Query(conn,tx,"""
                UPDATE projecthub.connectors SET access_mode=coalesce($2::text,access_mode),
                    audience=coalesce($3::text,audience),
                    revoked_at=CASE WHEN $2 IS NULL THEN clock_timestamp() ELSE NULL END WHERE id=$1
                """,g.ConnectorId,wanted?.AccessMode,wanted?.Audience);
            await edit.ExecuteNonQueryAsync();
            // Changing rights never broadens an existing local directory credential.
            await using var invalidate=Query(conn,tx,"DELETE FROM projecthub.launcher_bindings WHERE connector_id=$1",g.ConnectorId);
            await invalidate.ExecuteNonQueryAsync();
            await AuditAsync(conn,tx,owner,wanted==null?"connector.revoked":"connector.permission",
                g.ProjectId,objectId:g.ConnectorId,detail:wanted?.Audience=="internal"?wanted.AccessMode:wanted?.Audience);
        }
        if (permissions==null)
        {
            await InvalidateLauncherAccessAsync(conn,tx,key);
        }
        else if(next.Count>0)
        {
            // A stale session must not silently start operating on another project.
            await using var mark=Query(conn,tx,"UPDATE projecthub.connector_keys SET requires_project=true WHERE id=$1",key);
            await mark.ExecuteNonQueryAsync();
            foreach(var p in next.Values) await AddGrantAsync(conn,tx,owner,key,Guid.NewGuid(),grants[0].Name,p,Guid.NewGuid());
        }
        await tx.CommitAsync();
        return true;
    }

    internal async Task<List<ManagedConnector>> ListConnectorsAsync(Guid owner, Guid? projectId = null)
    {
        await using var cmd = AdminQuery("""
            SELECT c.id,c.project_id,p.name,c.name,c.access_mode,c.created_at,c.revoked_at,
                (SELECT max(a.occurred_at) FROM projecthub.audit_log a
                 WHERE a.connector_id=c.id AND a.result='success' AND a.entry='mcp'),c.key_id,k.version,k.requires_project,c.audience,k.member_id
            FROM projecthub.connectors c JOIN projecthub.connector_keys k ON k.id=c.key_id JOIN projecthub.projects p ON p.id=c.project_id
            WHERE p.owner_id=$1 AND ($2::uuid IS NULL OR c.project_id=$2)
            ORDER BY c.revoked_at IS NOT NULL,c.created_at DESC,c.id
            """, owner, projectId);
        await using var reader = await cmd.ExecuteReaderAsync();
        var connectors = new List<ManagedConnector>();
        while (await reader.ReadAsync())
            connectors.Add(new(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetString(3),
                reader.GetString(4), reader.GetDateTime(5), reader.IsDBNull(6) ? null : reader.GetDateTime(6),
                reader.IsDBNull(7) ? null : reader.GetDateTime(7),reader.GetGuid(8),reader.GetInt64(9),reader.GetBoolean(10),reader.GetString(11),reader.IsDBNull(12)?null:reader.GetGuid(12)));
        return connectors;
    }

    private static string NewSecret(string prefix) => prefix+Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    private static bool ValidToken(string token,string prefix) =>
        token.Length==68 && token.StartsWith(prefix,StringComparison.Ordinal) && token.AsSpan(4).IndexOfAnyExcept("0123456789abcdefABCDEF")<0;

    private static async Task<List<ConnectorAccess>> ActiveGrantsAsync(NpgsqlConnection conn, NpgsqlTransaction tx,
        Guid key, Guid? grant=null)
    {
        await using var cmd=Query(conn,tx,"""
            SELECT c.id,c.project_id,p.name,c.name,c.access_mode,c.audience FROM projecthub.connectors c
            JOIN projecthub.projects p ON p.id=c.project_id
            JOIN projecthub.connector_keys k ON k.id=c.key_id AND k.owner_id=p.owner_id
            WHERE c.key_id=$1 AND c.revoked_at IS NULL AND ($2::uuid IS NULL OR c.id=$2)
            ORDER BY c.created_at,c.id FOR SHARE OF c
            """,key,grant);
        var grants=new List<ConnectorAccess>();
        await using var reader=await cmd.ExecuteReaderAsync();
        while(await reader.ReadAsync())
            grants.Add(new(reader.GetGuid(0),reader.GetGuid(1),reader.GetString(2),reader.GetString(3),reader.GetString(4),reader.GetString(5)));
        return grants;
    }

    private static async Task<(Guid Id,bool Explicit)?> KeyAsync(NpgsqlConnection conn,NpgsqlTransaction tx,string token)
    {
        if(!ValidToken(token,"ncm_")) return null;
        await using var find=Query(conn,tx,"""
            SELECT id,requires_project FROM projecthub.connector_keys
            WHERE token_digest=$1 AND revoked_at IS NULL FOR SHARE
            """,TokenDigest(token));
        await using var row=await find.ExecuteReaderAsync();
        return await row.ReadAsync() ? (row.GetGuid(0),row.GetBoolean(1)) : null;
    }

    internal async Task<ConnectorSession?> AuthenticateConnectorAsync(string token)
    {
        if(!ValidToken(token,"ncm_")) return null;
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        return await SessionAsync(conn,tx,token);
    }

    private static async Task<ConnectorSession?> SessionAsync(NpgsqlConnection conn,NpgsqlTransaction tx,string token,
        Guid? expectedGrant=null)
    {
        var key=await KeyAsync(conn,tx,token);
        if(key!=null)
        {
            var grants=await ActiveGrantsAsync(conn,tx,key.Value.Id,expectedGrant);
            return grants.Count==0 ? null : new(token,grants,key.Value.Explicit);
        }
        // Lock the key before its sessions/bindings, in the same order as a
        // permission edit. A child token can never be used to mint another.
        await using var lockKey=Query(conn,tx,"""
            SELECT k.id FROM projecthub.launcher_bindings b
            JOIN projecthub.launcher_logins l ON l.id=b.login_id
            JOIN projecthub.connector_keys k ON k.id=l.key_id
            WHERE b.token_digest=$1 AND k.revoked_at IS NULL FOR SHARE OF k
            """,TokenDigest(token));
        if(await lockKey.ExecuteScalarAsync() is not Guid keyId) return null;
        await using var bind=Query(conn,tx,"""
            SELECT b.connector_id FROM projecthub.launcher_logins l
            JOIN projecthub.launcher_bindings b ON b.login_id=l.id
            WHERE l.key_id=$1 AND b.token_digest=$2 FOR SHARE OF l,b
            """,keyId,TokenDigest(token));
        if(await bind.ExecuteScalarAsync() is not Guid id || expectedGrant.HasValue && id!=expectedGrant) return null;
        var grant=await ActiveGrantsAsync(conn,tx,keyId,id);
        return grant.Count==1 ? new(token,grant,false) : null;
    }

    private static async Task<ConnectorAccess> RequireConnectorAsync(NpgsqlConnection conn,NpgsqlTransaction tx,
        ProjectAccess scope,bool write,string audience="internal")
    {
        var session=await SessionAsync(conn,tx,scope.Token,scope.Connector.ConnectorId);
        var access=session?.Grants.SingleOrDefault();
        if (access==null || access.ProjectId!=scope.ProjectId)
            throw new MemoryApiError(401,"unauthenticated","连接器凭据无效或已撤销。");
        if (access.Audience!=audience || scope.Connector.Audience!=audience)
            throw new MemoryApiError(403,"forbidden","Not authorized for this resource.");
        if (write && (access.AccessMode!="readWrite" || scope.Connector.AccessMode!="readWrite"))
            throw new MemoryApiError(403,"forbidden","此连接器只有该项目的只读权限。");
        return access;
    }
}
