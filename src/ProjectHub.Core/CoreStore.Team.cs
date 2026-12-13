using Microsoft.AspNetCore.Identity;
using Npgsql;

namespace ProjectHub.Core;

internal sealed record MemberIdentity(Guid Id,string Username,long SessionVersion);
public sealed record TeamMember(Guid Id,string Username,long Version,bool Joined,DateTimeOffset ExpiresAt,
    Dictionary<Guid,ConnectorPermission> Projects)
{
    public Dictionary<Guid,ConnectorPermission> EffectiveProjects { get; }=[];
    public HashSet<Guid> ReviewProjects { get; }=[];
}
public sealed record MemberProject(Guid ProjectId,string Name,string AccessMode,string Audience,long MemberVersion,
    Guid? KeyId,long KeyVersion,bool CanReview);

public sealed partial class CoreStore
{
    private const string TeamSchema = """
        CREATE TABLE projecthub.team_members (
            id uuid PRIMARY KEY,
            owner_id uuid NOT NULL REFERENCES projecthub.owner_account(id),
            username varchar(64) NOT NULL,
            password_hash text,
            invite_digest bytea UNIQUE,
            invite_expires_at timestamptz NOT NULL,
            joined_at timestamptz,
            removed_at timestamptz,
            session_version bigint NOT NULL DEFAULT 1,
            version bigint NOT NULL DEFAULT 1,
            CHECK (CASE WHEN removed_at IS NOT NULL THEN invite_digest IS NULL AND password_hash IS NULL
                WHEN joined_at IS NULL THEN invite_digest IS NOT NULL AND password_hash IS NULL
                ELSE invite_digest IS NULL AND password_hash IS NOT NULL END)
        );
        CREATE UNIQUE INDEX current_team_username ON projecthub.team_members(lower(username)) WHERE removed_at IS NULL;
        CREATE TABLE projecthub.team_projects (
            member_id uuid NOT NULL REFERENCES projecthub.team_members(id),
            project_id uuid NOT NULL REFERENCES projecthub.projects(id),
            access_mode text NOT NULL CHECK (access_mode IN ('readOnly','readWrite')),
            audience text NOT NULL CHECK (audience='internal' OR (audience='published' AND access_mode='readOnly')),
            PRIMARY KEY(member_id,project_id)
        );
        ALTER TABLE projecthub.connector_keys ADD COLUMN member_id uuid REFERENCES projecthub.team_members(id);
        CREATE INDEX keys_by_member ON projecthub.connector_keys(member_id) WHERE member_id IS NOT NULL AND revoked_at IS NULL;
        """;

    // Invitations grant no access until consumed. The token is accepted only on
    // the join form, not by the API key or launcher paths.
    private static bool ValidTeamPermissions(IReadOnlyList<ConnectorPermission> grants) =>
        grants.Count is > 0 and <= 256 && grants.Select(g=>g.ProjectId).Distinct().Count()==grants.Count &&
        grants.All(g=>g.ProjectId!=Guid.Empty && (g.Audience,g.AccessMode) is
            ("internal","readOnly") or ("internal","readWrite") or ("published","readOnly"));

    internal async Task<List<TeamMember>> TeamAsync(Guid owner)
    {
        await using var cmd=AdminQuery("""
            SELECT m.id,m.username,m.version,m.joined_at,m.invite_expires_at,g.project_id,g.access_mode,g.audience,
                   d.access_mode,d.audience,r.member_id IS NOT NULL
            FROM projecthub.team_members m
            LEFT JOIN projecthub.team_effective_projects g ON g.member_id=m.id
            LEFT JOIN projecthub.team_projects d ON d.member_id=m.id AND d.project_id=g.project_id
            LEFT JOIN projecthub.active_feedback_reviewers r ON r.member_id=m.id AND r.project_id=g.project_id
            WHERE m.owner_id=$1 AND m.removed_at IS NULL ORDER BY lower(m.username),m.id,g.project_id
            """,owner);
        var rows=new List<TeamMember>();
        await using var r=await cmd.ExecuteReaderAsync();
        while(await r.ReadAsync())
        {
            if(rows.Count==0 || rows[^1].Id!=r.GetGuid(0))
                rows.Add(new(r.GetGuid(0),r.GetString(1),r.GetInt64(2),!r.IsDBNull(3),r.GetDateTime(4),[]));
            if(!r.IsDBNull(5)) rows[^1].EffectiveProjects.Add(r.GetGuid(5),new(r.GetGuid(5),r.GetString(6),r.GetString(7)));
            if(!r.IsDBNull(8)) rows[^1].Projects.Add(r.GetGuid(5),new(r.GetGuid(5),r.GetString(8),r.GetString(9)));
            if(r.GetBoolean(10)) rows[^1].ReviewProjects.Add(r.GetGuid(5));
        }
        return rows;
    }

    internal async Task<string?> InviteMemberAsync(Guid owner,long sessionVersion,string name,
        IReadOnlyList<ConnectorPermission> grants,Guid? groupId=null,long groupVersion=0)
    {
        if(!IsValidUsername(name)||!(grants.Count==0&&groupId.HasValue||ValidTeamPermissions(grants))) return null;
        var member=Guid.NewGuid();
        var token=NewSecret("nci_");
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        await LockRosterAsync(conn,tx,owner);
        if(grants.Count>0 && !await OwnsAllAsync(conn,tx,owner,grants)) return null;
        if(groupId.HasValue)
        {
            await using var selected=Query(conn,tx,"""
                UPDATE projecthub.access_groups SET version=version+1
                WHERE id=$1 AND owner_id=$2 AND version=$3 AND (SELECT count(*) FROM projecthub.group_members WHERE group_id=$1)<256
                RETURNING id
                """,groupId.Value,owner,groupVersion);
            if(await selected.ExecuteScalarAsync()==null) return null;
        }
        await using var insert=Query(conn,tx,"""
            INSERT INTO projecthub.team_members(id,owner_id,username,invite_digest,invite_expires_at)
            SELECT $1,$2,$3,$4,clock_timestamp()+interval '24 hours'
            WHERE NOT EXISTS(SELECT 1 FROM projecthub.owner_account WHERE lower(username)=lower($3))
            ON CONFLICT DO NOTHING
            """,member,owner,name.Trim(),TokenDigest(token));
        if(await insert.ExecuteNonQueryAsync()!=1) return null;
        foreach(var grant in grants) await AddMemberProjectAsync(conn,tx,member,grant);
        if(groupId.HasValue)
        {
            await using var add=Query(conn,tx,"INSERT INTO projecthub.group_members(group_id,member_id) VALUES($1,$2)",groupId.Value,member);
            await add.ExecuteNonQueryAsync();
        }
        foreach(var grant in (await EffectiveAsync(conn,tx,[member])).Values)
        {
            await AuditAsync(conn,tx,owner,"member.invited",grant.ProjectId,objectId:member);
        }
        await tx.CommitAsync();
        return token;
    }

    private static async Task AddMemberProjectAsync(NpgsqlConnection conn,NpgsqlTransaction tx,Guid member,ConnectorPermission grant)
    {
        await using var cmd=Query(conn,tx,"""
            INSERT INTO projecthub.team_projects(member_id,project_id,access_mode,audience)
            VALUES($1,$2,$3,$4)
            """,member,grant.ProjectId,grant.AccessMode,grant.Audience);
        await cmd.ExecuteNonQueryAsync();
    }

    // The member row serializes grant changes, acceptance and key issuance.
    // Revoke only credentials for changed projects, preserving unrelated bindings.
    internal async Task<bool> UpdateMemberAsync(Guid owner,long sessionVersion,Guid member,long version,
        IReadOnlyList<ConnectorPermission>? grants)
    {
        if(member==Guid.Empty || version<1 || grants is { Count: >0 } && !ValidTeamPermissions(grants)) return false;
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        await LockRosterAsync(conn,tx,owner);
        if(grants is { Count: >0 } && !await OwnsAllAsync(conn,tx,owner,grants)) return false;
        var previous=await EffectiveAsync(conn,tx,[member]);
        await using var update=Query(conn,tx,"""
            UPDATE projecthub.team_members SET version=version+1,
                removed_at=CASE WHEN $4 THEN clock_timestamp() ELSE NULL END,
                invite_digest=CASE WHEN $4 THEN NULL ELSE invite_digest END,
                password_hash=CASE WHEN $4 THEN NULL ELSE password_hash END,
                session_version=session_version+CASE WHEN $4 THEN 1 ELSE 0 END
            WHERE id=$1 AND owner_id=$2 AND version=$3 AND removed_at IS NULL
            """,member,owner,version,grants==null);
        if(await update.ExecuteNonQueryAsync()!=1) return false;
        await using var clear=Query(conn,tx,"DELETE FROM projecthub.team_projects WHERE member_id=$1",member);
        await clear.ExecuteNonQueryAsync();
        if(grants==null)
        {
            await using var leave=Query(conn,tx,"""
                WITH prior AS (DELETE FROM projecthub.group_members WHERE member_id=$1 RETURNING group_id)
                UPDATE projecthub.access_groups SET version=version+1 WHERE id IN (SELECT group_id FROM prior)
                """,member);
            await leave.ExecuteNonQueryAsync();
        }
        else
        {
            foreach(var grant in grants) await AddMemberProjectAsync(conn,tx,member,grant);
            if(grants.Count==0 && (await EffectiveAsync(conn,tx,[member])).Count==0) return false;
        }
        await ReconcileAccessAsync(conn,tx,owner,[member],previous,grants==null);
        await tx.CommitAsync();
        return true;
    }

    internal async Task<bool> JoinTeamAsync(string username,string code,string password)
    {
        if(!ValidToken(code,"nci_") || !IsValidUsername(username) || !IsValidPassword(password)) return false;
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await using var join=Query(conn,tx,"""
            UPDATE projecthub.team_members SET joined_at=clock_timestamp(),invite_digest=NULL,
                password_hash=$3,version=version+1
            WHERE username=$1 AND invite_digest=$2 AND invite_expires_at>clock_timestamp()
              AND joined_at IS NULL AND removed_at IS NULL
            RETURNING id
            """,username,TokenDigest(code),Hasher.HashPassword(username,password));
        if(await join.ExecuteScalarAsync() is not Guid member) return false;
        await AuditAsync(conn,tx,member,"member.joined");
        await tx.CommitAsync();
        return true;
    }

    internal async Task<MemberIdentity?> LoginMemberAsync(string username,string password)
    {
        if(!IsValidUsername(username) || !IsValidPassword(password)) return null;
        MemberIdentity? member=null;
        var hash=DummyHash;
        await using(var cmd=AdminQuery("""
            SELECT id,username,session_version,password_hash FROM projecthub.team_members
            WHERE username=$1 AND removed_at IS NULL AND joined_at IS NOT NULL
            """,username))
        await using(var r=await cmd.ExecuteReaderAsync())
            if(await r.ReadAsync())
            {
                member=new(r.GetGuid(0),r.GetString(1),r.GetInt64(2));
                hash=r.GetString(3);
            }
        if(Hasher.VerifyHashedPassword(username,hash,password)==PasswordVerificationResult.Failed || member==null)
            return null;
        await using var login=AdminQuery("""
            INSERT INTO projecthub.audit_log(actor_id,action)
            SELECT id,'member.login' FROM projecthub.team_members WHERE id=$1 AND session_version=$2
                AND joined_at IS NOT NULL AND removed_at IS NULL
            """,member.Id,member.SessionVersion);
        return await login.ExecuteNonQueryAsync()==1 ? member : null;
    }

    internal async Task<bool> MemberSessionValidAsync(Guid member,long sessionVersion)
    {
        await using var cmd=AdminQuery("""
            SELECT id FROM projecthub.team_members WHERE id=$1 AND session_version=$2
              AND joined_at IS NOT NULL AND removed_at IS NULL
            """,member,sessionVersion);
        return await cmd.ExecuteScalarAsync() is Guid;
    }

    internal async Task<bool> ChangeMemberPasswordAsync(Guid member,long sessionVersion,string current,string replacement)
    {
        if(!IsValidPassword(current)||!IsValidPassword(replacement)||current==replacement) return false;
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await using var check=Query(conn,tx,"""
            SELECT password_hash FROM projecthub.team_members WHERE id=$1 AND session_version=$2
              AND joined_at IS NOT NULL AND removed_at IS NULL FOR UPDATE
            """,member,sessionVersion);
        if(await check.ExecuteScalarAsync() is not string hash ||
           Hasher.VerifyHashedPassword("",hash,current)==PasswordVerificationResult.Failed) return false;
        await using var update=Query(conn,tx,"""
            UPDATE projecthub.team_members SET password_hash=$2,session_version=session_version+1 WHERE id=$1
            """,member,Hasher.HashPassword("",replacement));
        await update.ExecuteNonQueryAsync();
        await AuditAsync(conn,tx,member,"member.password");
        await tx.CommitAsync();
        return true;
    }

    internal async Task<List<MemberProject>> MemberProjectsAsync(Guid member,long sessionVersion)
    {
        await using var cmd=AdminQuery("""
            SELECT p.id,p.name,g.access_mode,g.audience,m.version,k.id,k.version,r.member_id IS NOT NULL
            FROM projecthub.team_members m
            JOIN projecthub.team_effective_projects g ON g.member_id=m.id
            JOIN projecthub.projects p ON p.id=g.project_id AND p.owner_id=m.owner_id
            LEFT JOIN projecthub.active_feedback_reviewers r ON r.member_id=m.id AND r.project_id=p.id
            LEFT JOIN (
                SELECT k.id,k.version,k.member_id,c.project_id FROM projecthub.connector_keys k
                JOIN projecthub.connectors c ON c.key_id=k.id AND c.revoked_at IS NULL
                WHERE k.revoked_at IS NULL AND k.member_id=$1
            ) k ON k.project_id=g.project_id AND k.member_id=m.id
            WHERE m.id=$1 AND m.session_version=$2 AND m.removed_at IS NULL AND m.joined_at IS NOT NULL
            ORDER BY p.name,p.id
            """,member,sessionVersion);
        var rows=new List<MemberProject>();
        await using var r=await cmd.ExecuteReaderAsync();
        while(await r.ReadAsync())
            rows.Add(new(r.GetGuid(0),r.GetString(1),r.GetString(2),r.GetString(3),r.GetInt64(4),
                r.IsDBNull(5)?null:r.GetGuid(5),r.IsDBNull(6)?0:r.GetInt64(6),r.GetBoolean(7)));
        return rows;
    }

    // No caller-supplied owner, member, access mode or data scope. A member key
    // is personal and single-project. A stale form cannot resurrect a removed key.
    internal async Task<ConnectorOffer?> MemberKeyAsync(Guid member,long sessionVersion,long version,
        Guid project,Guid? existing,long keyVersion,Guid requestId,bool revoke)
    {
        if(project==Guid.Empty || version<1 || requestId==Guid.Empty || (!existing.HasValue && (revoke||keyVersion!=0)))
            return null;
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        Guid owner;
        string name;
        ConnectorPermission permission;
        await using(var user=Query(conn,tx,"""
            SELECT m.owner_id,m.username,g.access_mode,g.audience FROM projecthub.team_members m
            JOIN projecthub.team_effective_projects g ON g.member_id=m.id
            JOIN projecthub.projects p ON p.id=g.project_id AND p.owner_id=m.owner_id
            WHERE m.id=$1 AND m.session_version=$2 AND m.version=$3 AND g.project_id=$4
              AND m.removed_at IS NULL AND m.joined_at IS NOT NULL FOR UPDATE OF m
            """,member,sessionVersion,version,project))
        await using(var r=await user.ExecuteReaderAsync())
        {
            if(!await r.ReadAsync()) return null;
            owner=r.GetGuid(0);
            name=r.GetString(1);
            permission=new(project,r.GetString(2),r.GetString(3));
        }
        var token=revoke?"":NewSecret("ncm_");
        var id=existing??Guid.NewGuid();
        if(existing.HasValue)
        {
            await using var change=Query(conn,tx,"""
                UPDATE projecthub.connector_keys k SET token_digest=$1::bytea,version=version+1,
                    revoked_at=CASE WHEN $1 IS NULL THEN clock_timestamp() ELSE NULL END
                WHERE k.member_id=$2 AND k.id=$3 AND k.version=$4 AND k.revoked_at IS NULL AND EXISTS(
                    SELECT 1 FROM projecthub.connectors c WHERE c.key_id=k.id AND c.project_id=$5
                      AND c.access_mode=$6 AND c.audience=$7 AND c.revoked_at IS NULL)
                """,revoke?null:TokenDigest(token),member,id,keyVersion,project,permission.AccessMode,permission.Audience);
            if(await change.ExecuteNonQueryAsync()!=1) return null;
            if(revoke)
            {
                await using var close=Query(conn,tx,"""
                    UPDATE projecthub.connectors SET revoked_at=clock_timestamp() WHERE key_id=$1 AND revoked_at IS NULL
                    """,id);
                await close.ExecuteNonQueryAsync();
            }
            await InvalidateLauncherAccessAsync(conn,tx,id);
            await AuditAsync(conn,tx,member,revoke?"connector.revoked":"connector.rotated",project,
                objectId:id,version:keyVersion+1,requestId:requestId);
        }
        else
        {
            await using var insert=Query(conn,tx,"""
                INSERT INTO projecthub.connector_keys(id,owner_id,member_id,request_id,token_digest)
                SELECT $1,$2,$3,$4,$5 WHERE NOT EXISTS(
                    SELECT 1 FROM projecthub.connector_keys k JOIN projecthub.connectors c ON c.key_id=k.id
                    WHERE k.member_id=$3 AND c.project_id=$6 AND k.revoked_at IS NULL)
                ON CONFLICT DO NOTHING
                """,id,owner,member,requestId,TokenDigest(token),project);
            if(await insert.ExecuteNonQueryAsync()!=1) return null;
            await AddGrantAsync(conn,tx,member,id,id,name,permission,requestId);
        }
        await tx.CommitAsync();
        return new(id,token);
    }
}
