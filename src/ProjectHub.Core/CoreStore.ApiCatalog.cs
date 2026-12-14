using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Npgsql;

namespace ProjectHub.Core;

public sealed record ApiRow(Guid Id, Guid ProjectId,string ProjectName,string Method,string Route,string Purpose,
    string Parameters,string Returns,string Release,string State,long Version,DateTimeOffset Created,
    [property: JsonIgnore] bool Approvable = false);

public sealed partial class CoreStore
{
    private const string ApiCatalogSchema = """
        CREATE TABLE projecthub.api_revisions (
            id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projecthub.projects(id),
            method text NOT NULL, route varchar(300) NOT NULL, purpose varchar(500) NOT NULL,
            parameters varchar(1000) NOT NULL, returns varchar(1000) NOT NULL, release varchar(80) NOT NULL,
            author_id uuid NOT NULL, request_id uuid NOT NULL,
            state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','live','retired')),
            version bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE(project_id,method,route,version), UNIQUE(author_id,request_id)
        );
        CREATE UNIQUE INDEX api_live ON projecthub.api_revisions(project_id,method,route) WHERE state='live';
        CREATE INDEX api_queue ON projecthub.api_revisions(project_id,created_at DESC);
        """;

    private static bool ApiFieldList(string fields) => fields.Length<=1000 && (fields.Length==0 ||
        fields.Split(',').All(f=>Regex.IsMatch(f.Trim(),@"\A[A-Za-z_][a-zA-Z0-9_.-]{0,79}\??:(string|integer|number|boolean|object|array|uuid|date|datetime)\z")));

    internal async Task<object> SuggestApiAsync(ProjectAccess scope,Guid requestId,string method,string route,
        string purpose,string release,string parameters,string returns,long baseVersion)
    {
        if (requestId==Guid.Empty || baseVersion<0 || baseVersion==long.MaxValue ||
            method is not ("GET" or "POST" or "PATCH" or "PUT" or "DELETE" or "HEAD" or "OPTIONS") ||
            !IsValidName(route,300) || !Regex.IsMatch(route,@"\A/(?!/)[a-zA-Z0-9_./{}:-]*\z") || route.Contains("..") ||
            !IsValidName(purpose,500) || !IsValidName(release,80) || !Regex.IsMatch(release,@"\A[\p{L}\d_.+-]+\z") ||
            parameters==null || returns==null || !ApiFieldList(parameters) || !ApiFieldList(returns) ||
            UnsafeSharedText(purpose+" "+release) || SensitiveReviewText(route+" "+parameters+" "+returns) || Regex.IsMatch(route+" "+parameters+" "+returns,@"(?i)nc[filmu]_[a-f0-9]{16}"))
            throw InvalidInput();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        var grant=await RequireConnectorAsync(conn,tx,scope,true);
        await using var gate=Query(conn,tx,"SELECT api_approval FROM projecthub.projects WHERE id=$1 FOR UPDATE",scope.ProjectId);
        var automatic=await gate.ExecuteScalarAsync() is "auto";
        await using var replay=Query(conn,tx,"""
            SELECT id,state,(project_id,method,route,purpose,parameters,returns,release,version)=($3,$4,$5,$6,$7,$8,$9,$10)
            FROM projecthub.api_revisions WHERE author_id=$1 AND request_id=$2
            """,grant.ConnectorId,requestId,scope.ProjectId,method,route,purpose,parameters,returns,release,baseVersion+1);
        await using (var r=await replay.ExecuteReaderAsync())
            if(await r.ReadAsync())
            {
                if(!r.GetBoolean(2)) throw VersionConflict();
                return new {id=r.GetGuid(0),state=r.GetString(1),version=baseVersion+1,requestId};
            }
        await using var last=Query(conn,tx,"SELECT coalesce(max(version),0) FROM projecthub.api_revisions WHERE project_id=$1 AND method=$2 AND route=$3",scope.ProjectId,method,route);
        if((long)(await last.ExecuteScalarAsync())! != baseVersion) throw VersionConflict();
        if(automatic)
        {
            await using var retire=Query(conn,tx,"""
                UPDATE projecthub.api_revisions SET state='retired'
                WHERE project_id=$1 AND method=$2 AND route=$3 AND state='live'
                """,scope.ProjectId,method,route);
            await retire.ExecuteNonQueryAsync();
        }
        var id=Guid.NewGuid();
        var state=automatic?"live":"draft";
        await using var insert=Query(conn,tx,"""
            INSERT INTO projecthub.api_revisions(id,project_id,method,route,purpose,parameters,returns,release,author_id,request_id,version,state)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
            """,id,scope.ProjectId,method,route,purpose,parameters,returns,release,grant.ConnectorId,requestId,baseVersion+1,state);
        await insert.ExecuteNonQueryAsync();
        await AuditAsync(conn,tx,grant.ConnectorId,"api.propose",scope.ProjectId,id,baseVersion+1,requestId,
            detail:automatic?"auto":null,connectorId:grant.ConnectorId);
        await tx.CommitAsync();
        return new {id,state,version=baseVersion+1,requestId};
    }

    // As with single releases, a newer live or retired revision also blocks rollback.
    private const string ApprovableApi = """
        a.state='draft' AND NOT EXISTS (SELECT 1 FROM projecthub.api_revisions newer
            WHERE newer.project_id=a.project_id AND newer.method=a.method AND newer.route=a.route AND newer.version>a.version)
        """;
    private const string ApiColumns="a.id,a.project_id,p.name,a.method,a.route,a.purpose,a.parameters,a.returns,a.release,a.state,a.version,a.created_at";
    private static ApiRow ReadApi(NpgsqlDataReader r) => new(r.GetGuid(0),r.GetGuid(1),r.GetString(2),r.GetString(3),
        r.GetString(4),r.GetString(5),r.GetString(6),r.GetString(7),r.GetString(8),r.GetString(9),r.GetInt64(10),r.GetDateTime(11));
    internal async Task<(List<ApiRow> Rows,long TotalCount,long ApprovableDraftCount)> AdminApisAsync(Guid owner, Guid? project,string query,string filter,int offset)
    {
        await using var cmd=AdminQuery($"""
            WITH scoped AS NOT MATERIALIZED (
                SELECT {ApiColumns},({ApprovableApi}) AS approvable
                FROM projecthub.api_revisions a JOIN projecthub.projects p ON p.id=a.project_id
                WHERE p.owner_id=$1 AND ($2::uuid IS NULL OR a.project_id=$2)
            ), matching AS NOT MATERIALIZED (
                SELECT * FROM scoped WHERE strpos(lower(method||' '||route||' '||purpose),lower($3))>0 AND ($4='all' OR state=$4)
            )
            SELECT page.*,counts.total,(SELECT count(*) FROM scoped WHERE approvable) FROM (SELECT count(*) total FROM matching) counts
            LEFT JOIN (SELECT * FROM matching ORDER BY (state='draft') DESC,created_at DESC,id LIMIT $6 OFFSET $5) page ON true
            ORDER BY (page.state='draft') DESC,page.created_at DESC,page.id
            """,owner,project,query,filter,offset,Pages.AdminUi.PageSize);
        var rows=new List<ApiRow>();
        await using var r=await cmd.ExecuteReaderAsync();
        await r.ReadAsync();
        var total=r.GetInt64(13);
        var approvable=r.GetInt64(14);
        do { if(!r.IsDBNull(0)) rows.Add(ReadApi(r) with { Approvable=r.GetBoolean(12) }); } while(await r.ReadAsync());
        return (rows,total,approvable);
    }
    internal async Task<object> ApiDefinitionsAsync(ProjectAccess scope,string query,Guid? apiId,bool history,int offset)
    {
        if(query is null || query.Length>200 || offset is <0 or >100000 || apiId==Guid.Empty) throw InvalidInput();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireConnectorAsync(conn,tx,scope,false);
        await using var cmd=Query(conn,tx,$"""
            SELECT {ApiColumns} FROM projecthub.api_revisions a JOIN projecthub.projects p ON p.id=a.project_id
            WHERE a.project_id=$1 AND ($2 OR a.state='live') AND ($3::uuid IS NULL OR a.id=$3)
              AND strpos(lower(a.method||' '||a.route||' '||a.purpose),lower($4))>0
            ORDER BY a.method,a.route,a.version DESC LIMIT 51 OFFSET $5
            """,scope.ProjectId,history,apiId,query.Trim(),offset);
        var rows=new List<ApiRow>();
        await using var r=await cmd.ExecuteReaderAsync();
        while(await r.ReadAsync()) rows.Add(ReadApi(r));
        if(apiId!=null && rows.Count==0) throw UnknownResource();
        return new {items=rows.Take(50), nextOffset=rows.Count>50?(int?)(offset+50):null};
    }

    internal Task<(int Approved,int Skipped)?> BatchReleaseApisAsync(Guid owner,long sessionVersion,Guid? projectId,Guid[]? ids) =>
        BatchApproveAsync(owner,sessionVersion,projectId,ids,"api.release","projecthub.api_revisions a",ApprovableApi,
            """
            UPDATE projecthub.api_revisions old SET state='retired' FROM projecthub.api_revisions next
            WHERE next.id=ANY($1) AND old.project_id=next.project_id AND old.method=next.method
                AND old.route=next.route AND old.state='live'
            """,
            "UPDATE projecthub.api_revisions SET state='live' WHERE id=ANY($1) AND state='draft'");

    internal async Task<bool> ReviewApiAsync(Guid owner,long session,Guid project,Guid id,string decision)
    {
        if(decision is not ("release" or "retire" or "discard")) return false;
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,session);
        await using var gate=Query(conn,tx,"SELECT id FROM projecthub.projects WHERE id=$1 AND owner_id=$2 FOR UPDATE",project,owner);
        if(await gate.ExecuteScalarAsync()==null) return false;
        if(decision=="release")
        {
            await using var retire=Query(conn,tx,"""
                UPDATE projecthub.api_revisions a SET state='retired' FROM projecthub.api_revisions b
                WHERE b.id=$1 AND b.project_id=$2 AND b.state='draft' AND a.project_id=b.project_id
                    AND a.method=b.method AND a.route=b.route AND a.state='live' AND a.version<b.version
                """,id,project);
            await retire.ExecuteNonQueryAsync();
        }
        await using var update=Query(conn,tx,"""
            UPDATE projecthub.api_revisions a SET state=$3 WHERE a.id=$1 AND a.project_id=$2 AND a.state=$4
             AND ($3!='live' OR NOT EXISTS(SELECT 1 FROM projecthub.api_revisions b
               WHERE b.project_id=a.project_id AND b.method=a.method AND b.route=a.route AND b.version>a.version))
            """,id,project,decision=="release"?"live":"retired",decision=="retire"?"live":"draft");
        if(await update.ExecuteNonQueryAsync()!=1) return false;
        await AuditAsync(conn,tx,owner,decision=="release"?"api.release":"api.retire",project,id);
        await tx.CommitAsync();
        return true;
    }
}
