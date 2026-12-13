using Npgsql;

namespace ProjectHub.Core;

public sealed record AccessGroup(Guid Id,string Name,long Version,Dictionary<Guid,ConnectorPermission> Projects,HashSet<Guid> Members);

public sealed partial class CoreStore
{
    private const string GroupsSchema = """
        CREATE TABLE projecthub.access_groups (
            id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES projecthub.owner_account(id),
            name varchar(80) NOT NULL, version bigint NOT NULL DEFAULT 1
        );
        CREATE UNIQUE INDEX access_groups_name ON projecthub.access_groups(owner_id,lower(name));
        CREATE TABLE projecthub.group_projects (
            group_id uuid NOT NULL REFERENCES projecthub.access_groups(id) ON DELETE CASCADE,
            project_id uuid NOT NULL REFERENCES projecthub.projects(id),
            access_mode text NOT NULL CHECK (access_mode IN ('readOnly','readWrite')),
            audience text NOT NULL CHECK (audience='internal' OR (audience='published' AND access_mode='readOnly')),
            PRIMARY KEY(group_id,project_id)
        );
        CREATE TABLE projecthub.group_members (
            group_id uuid NOT NULL REFERENCES projecthub.access_groups(id) ON DELETE CASCADE,
            member_id uuid NOT NULL REFERENCES projecthub.team_members(id),
            PRIMARY KEY(group_id,member_id)
        );
        CREATE INDEX memberships_by_person ON projecthub.group_members(member_id);
        CREATE VIEW projecthub.team_effective_projects AS
            SELECT a.member_id,a.project_id,
                CASE WHEN bool_or(a.access_mode='readWrite') THEN 'readWrite' ELSE 'readOnly' END AS access_mode,
                CASE WHEN bool_or(a.audience='internal') THEN 'internal' ELSE 'published' END AS audience
            FROM (
                SELECT member_id,project_id,access_mode,audience FROM projecthub.team_projects
                UNION ALL
                SELECT m.member_id,p.project_id,p.access_mode,p.audience
                FROM projecthub.group_members m JOIN projecthub.access_groups g ON g.id=m.group_id
                JOIN projecthub.team_members t ON t.id=m.member_id AND t.owner_id=g.owner_id
                JOIN projecthub.group_projects p ON p.group_id=g.id
            ) a JOIN projecthub.team_members u ON a.member_id=u.id AND u.removed_at IS NULL
            JOIN projecthub.projects p ON a.project_id=p.id AND p.owner_id=u.owner_id
            GROUP BY a.member_id,a.project_id;
        """;

    internal async Task<List<AccessGroup>> AccessGroupsAsync(Guid owner)
    {
        await using var cmd=AdminQuery("""
            SELECT g.id,g.name,g.version,p.project_id,p.access_mode,p.audience,
                ARRAY(SELECT member_id FROM projecthub.group_members m WHERE m.group_id=g.id)
            FROM projecthub.access_groups g LEFT JOIN projecthub.group_projects p ON p.group_id=g.id
            WHERE g.owner_id=$1 ORDER BY lower(g.name),g.id,p.project_id
            """,owner);
        var rows=new List<AccessGroup>();
        await using var r=await cmd.ExecuteReaderAsync();
        while(await r.ReadAsync())
        {
            if(rows.Count==0 || rows[^1].Id!=r.GetGuid(0))
                rows.Add(new(r.GetGuid(0),r.GetString(1),r.GetInt64(2),[],r.GetFieldValue<Guid[]>(6).ToHashSet()));
            if(!r.IsDBNull(3)) rows[^1].Projects.Add(r.GetGuid(3),new(r.GetGuid(3),r.GetString(4),r.GetString(5)));
        }
        return rows;
    }

    // Serialize membership changes with direct-grant edits and invitations.
    // Personal key issuance locks the corresponding member row as well.
    private static async Task LockRosterAsync(NpgsqlConnection conn,NpgsqlTransaction tx,Guid owner)
    {
        await using var cmd=Query(conn,tx,"SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,1432))",owner);
        await cmd.ExecuteNonQueryAsync();
    }

    private static async Task<Dictionary<(Guid Member,Guid Project),ConnectorPermission>> EffectiveAsync(
        NpgsqlConnection conn,NpgsqlTransaction tx,Guid[] members)
    {
        var result=new Dictionary<(Guid,Guid),ConnectorPermission>();
        await using var cmd=Query(conn,tx,"""
            SELECT member_id,project_id,access_mode,audience FROM projecthub.team_effective_projects WHERE member_id=ANY($1)
            """,members);
        await using var reader=await cmd.ExecuteReaderAsync();
        while(await reader.ReadAsync())
            result.Add((reader.GetGuid(0),reader.GetGuid(1)),new(reader.GetGuid(1),reader.GetString(2),reader.GetString(3)));
        return result;
    }

    private async Task ReconcileAccessAsync(NpgsqlConnection conn,NpgsqlTransaction tx,Guid owner,Guid[] members,
        Dictionary<(Guid Member,Guid Project),ConnectorPermission> previous,bool removed=false)
    {
        var next=await EffectiveAsync(conn,tx,members);
        foreach(var pair in previous.Keys.Union(next.Keys).Order())
        {
            var current=next.GetValueOrDefault(pair);
            if(previous.GetValueOrDefault(pair)==current) continue;
            var (member,project)=pair;
            if(current is not { Audience:"internal",AccessMode:"readWrite" })
                await ClearDelegationAsync(conn,tx,owner,member,project);
            // Revoke also on expansion. An issued credential never gains more
            // access because a team or an administrator changed its grants.
            await using var revoke=Query(conn,tx,"""
                UPDATE projecthub.connector_keys k SET revoked_at=clock_timestamp(),token_digest=NULL,version=version+1
                WHERE k.owner_id=$1 AND k.member_id=$2 AND k.revoked_at IS NULL AND EXISTS (
                  SELECT 1 FROM projecthub.connectors c WHERE c.key_id=k.id AND c.project_id=$3)
                RETURNING k.id
                """,owner,member,project);
            var keys=new List<Guid>();
            await using(var r=await revoke.ExecuteReaderAsync())
                while(await r.ReadAsync()) keys.Add(r.GetGuid(0));
            foreach(var key in keys)
            {
                await using var close=Query(conn,tx,
                    "UPDATE projecthub.connectors SET revoked_at=clock_timestamp() WHERE key_id=$1 AND revoked_at IS NULL",key);
                await close.ExecuteNonQueryAsync();
                await InvalidateLauncherAccessAsync(conn,tx,key);
                await AuditAsync(conn,tx,owner,"connector.revoked",project,objectId:key);
            }
            await AuditAsync(conn,tx,owner,removed?"member.removed":"member.permission",project,objectId:member,
                detail:current==null?"removed":current.Audience+"."+current.AccessMode);
        }
    }

    internal async Task<bool> SaveGroupAsync(Guid owner,long session,Guid? group,long version,string? name,
        IReadOnlyList<ConnectorPermission> grants,Guid[] members,bool remove)
    {
        if (group==Guid.Empty || (group.HasValue?version<1:version!=0) || remove && !group.HasValue ||
            !remove && (!IsValidName(name,80) || !ValidTeamPermissions(grants)) ||
            members.Length>256 || members.Distinct().Count()!=members.Length || members.Contains(Guid.Empty)) return false;
        var id=group??Guid.NewGuid();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,session);
        await LockRosterAsync(conn,tx,owner);
        if(!remove && !await OwnsAllAsync(conn,tx,owner,grants)) return false;
        if(group.HasValue)
        {
            await using var get=Query(conn,tx,"SELECT id FROM projecthub.access_groups WHERE id=$1 AND owner_id=$2 AND version=$3 FOR UPDATE",id,owner,version);
            if(await get.ExecuteScalarAsync()==null) return false;
        }
        await using var targets=Query(conn,tx,"""
            SELECT id FROM projecthub.team_members WHERE owner_id=$1 AND removed_at IS NULL AND
              (id=ANY($2) OR id IN (SELECT member_id FROM projecthub.group_members WHERE group_id=$3))
            ORDER BY id FOR UPDATE
            """,owner,members,id);
        var all=new HashSet<Guid>();
        await using(var r=await targets.ExecuteReaderAsync())
            while(await r.ReadAsync()) all.Add(r.GetGuid(0));
        if(!all.IsSupersetOf(members)) return false;
        var impacted=all.ToArray();
        var previous=await EffectiveAsync(conn,tx,impacted);
        await using var old=Query(conn,tx,"SELECT project_id FROM projecthub.group_projects WHERE group_id=$1",id);
        var affected=grants.Select(g=>g.ProjectId).ToHashSet();
        await using(var r=await old.ExecuteReaderAsync())
            while(await r.ReadAsync()) affected.Add(r.GetGuid(0));
        if(remove)
        {
            await using var delete=Query(conn,tx,"DELETE FROM projecthub.access_groups WHERE id=$1",id);
            await delete.ExecuteNonQueryAsync();
        }
        else
        {
            await using var duplicate=Query(conn,tx,"SELECT 1 FROM projecthub.access_groups WHERE owner_id=$1 AND id<>$2 AND lower(name)=lower($3)",owner,id,name!.Trim());
            if(await duplicate.ExecuteScalarAsync()!=null) return false;
            await using var change=Query(conn,tx,group.HasValue?
                "UPDATE projecthub.access_groups SET version=version+1,name=$3 WHERE id=$1 AND owner_id=$2":
                "INSERT INTO projecthub.access_groups(id,owner_id,name) VALUES($1,$2,$3)",id,owner,name.Trim());
            await change.ExecuteNonQueryAsync();
            await using var clearMembers=Query(conn,tx,"DELETE FROM projecthub.group_members WHERE group_id=$1",id);
            await clearMembers.ExecuteNonQueryAsync();
            await using var clearGrants=Query(conn,tx,"DELETE FROM projecthub.group_projects WHERE group_id=$1",id);
            await clearGrants.ExecuteNonQueryAsync();
            await using var add=Query(conn,tx,"INSERT INTO projecthub.group_members(group_id,member_id) SELECT $1,unnest($2::uuid[])",id,members);
            await add.ExecuteNonQueryAsync();
            await using var projects=Query(conn,tx,"""
                INSERT INTO projecthub.group_projects(group_id,project_id,access_mode,audience)
                SELECT $1,* FROM unnest($2::uuid[],$3::text[],$4::text[])
                """,id,grants.Select(p=>p.ProjectId).ToArray(),grants.Select(p=>p.AccessMode).ToArray(),grants.Select(p=>p.Audience).ToArray());
            await projects.ExecuteNonQueryAsync();
        }
        await using var bump=Query(conn,tx,"UPDATE projecthub.team_members SET version=version+1 WHERE id=ANY($1)",impacted);
        await bump.ExecuteNonQueryAsync();
        await ReconcileAccessAsync(conn,tx,owner,impacted,previous);
        foreach(var project in affected)
            await AuditAsync(conn,tx,owner,remove?"group.removed":group.HasValue?"group.changed":"group.created",
                project,id,version+1);
        await tx.CommitAsync();
        return true;
    }
}
