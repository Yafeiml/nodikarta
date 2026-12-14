using Npgsql;
using System.Text.RegularExpressions;
namespace ProjectHub.Core;

public sealed record PublicationRow(Guid Id, Guid ProjectId, string ProjectName, string Title, string Body,
    string State, string SourceTitle, long SourceVersion, Guid ItemId, bool Current, DateTimeOffset Created, bool Approvable);

public sealed partial class CoreStore
{
    // Only the reviewed projection may leave the internal project. The source
    // reference is for owner review and is never serialized into public results.
    private const string PublicationSchema = """
        CREATE TABLE projecthub.publication_drafts (
            id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projecthub.projects(id),
            item_id uuid NOT NULL, source_version bigint NOT NULL,
            title varchar(160) NOT NULL, body varchar(4000) NOT NULL,
            author_id uuid NOT NULL, request_id uuid NOT NULL,
            state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','live','rejected','withdrawn')),
            created_at timestamptz NOT NULL DEFAULT now(), published_at timestamptz,
            FOREIGN KEY(project_id,item_id,source_version) REFERENCES projecthub.knowledge_versions(project_id,item_id,version),
            UNIQUE(author_id,request_id)
        );
        CREATE UNIQUE INDEX publication_live ON projecthub.publication_drafts(project_id,item_id) WHERE state='live';
        CREATE INDEX publication_queue ON projecthub.publication_drafts(project_id,created_at DESC);
        """;
    private const string CurrentSource = """
        NOT EXISTS (SELECT 1 FROM projecthub.knowledge_versions n WHERE n.project_id=d.project_id AND
            ((n.item_id=d.item_id AND n.version>d.source_version) OR n.supersedes_item_id=d.item_id))
        """;
    private const string PublishableSource = $"""
        {CurrentSource} AND NOT EXISTS (
            SELECT 1 FROM projecthub.publication_drafts newer
            WHERE newer.project_id=d.project_id AND newer.item_id=d.item_id AND newer.published_at IS NOT NULL
              AND lower(btrim(newer.title))=lower(btrim(d.title))
              AND (newer.created_at,newer.id)>(d.created_at,d.id))
        """;
    private const string ApprovablePublication = $"""
        d.state='draft' AND {PublishableSource} AND NOT EXISTS (
            SELECT 1 FROM projecthub.publication_drafts newer
            WHERE newer.project_id=d.project_id AND newer.item_id=d.item_id AND newer.state='draft'
              AND lower(btrim(newer.title))=lower(btrim(d.title))
              AND newer.source_version=d.source_version AND (newer.created_at,newer.id)>(d.created_at,d.id))
        """;
    private const string WithdrawSameTitle = """
        UPDATE projecthub.publication_drafts SET state='withdrawn'
        WHERE project_id=$1 AND item_id=$2 AND state='live' AND lower(btrim(title))=lower(btrim($3))
        """;
    private const string PublishedForProject = $"""
        FROM projecthub.publication_drafts d
        WHERE d.project_id=$1 AND d.state='live' AND {CurrentSource}
        """;
    private sealed record PublishedText(string Title, string Body, DateTime PublishedAt);

    private bool UnsafeSharedText(string text) => SensitiveReviewText(text) || Regex.IsMatch(text,
        @"(?i)nc[filmu]_[a-f0-9]{16}|-----BEGIN .*PRIVATE KEY|\bbearer\s+\S+|\b(?:password|api[_-]?key|secret|access[_-]?token)\s*[:=]|(?:https?://[^\s]+)?/api/|\x60{3}",
        RegexOptions.CultureInvariant,TimeSpan.FromMilliseconds(150));

    internal async Task<object> DraftPublicationAsync(ProjectAccess scope, Guid requestId, Guid commitId, string title, string body)
    {
        if (requestId==Guid.Empty || commitId==Guid.Empty || !IsValidName(title,160) || !ValidText(body,4000) ||
            UnsafeSharedText(title+" "+body)) throw InvalidInput();
        title=title.Trim();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        var grant=await RequireConnectorAsync(conn,tx,scope,true);
        await using var gate=Query(conn,tx,"SELECT publication_approval FROM projecthub.projects WHERE id=$1 FOR UPDATE",scope.ProjectId);
        var automatic=await gate.ExecuteScalarAsync() is "auto";
        // A replay must never withdraw a newer public entry or promote an old manual draft.
        await using var check=Query(conn,tx,"""
            SELECT d.id,d.state,d.title,d.body,k.commit_id FROM projecthub.publication_drafts d
            JOIN projecthub.knowledge_versions k ON (k.project_id,k.item_id,k.version)=(d.project_id,d.item_id,d.source_version)
            WHERE d.project_id=$1 AND d.author_id=$2 AND d.request_id=$3
            """,scope.ProjectId,grant.ConnectorId,requestId);
        await using (var r=await check.ExecuteReaderAsync())
            if(await r.ReadAsync())
            {
                if(r.GetString(2)!=title || r.GetString(3)!=body.Trim() || r.GetGuid(4)!=commitId) throw VersionConflict();
                return new {id=r.GetGuid(0),state=r.GetString(1),requestId};
            }

        var id=Guid.NewGuid();
        Guid item;
        long version;
        // now() is the same transaction timestamp used by the created_at default.
        await using (var source=Query(conn,tx,$"""
            SELECT d.item_id,d.source_version,({PublishableSource}) FROM (
                SELECT project_id,item_id,version AS source_version,now() AS created_at,$3::uuid AS id,$4::text AS title
                FROM projecthub.knowledge_versions WHERE project_id=$1 AND commit_id=$2
            ) d
            """,scope.ProjectId,commitId,id,title))
        await using (var r=await source.ExecuteReaderAsync())
        {
            if(!await r.ReadAsync()) throw UnknownResource();
            item=r.GetGuid(0);
            version=r.GetInt64(1);
            automatic &= r.GetBoolean(2);
        }
        if(automatic)
        {
            await using var withdraw=Query(conn,tx,WithdrawSameTitle,scope.ProjectId,item,title);
            await withdraw.ExecuteNonQueryAsync();
        }
        var state=automatic?"live":"draft";
        await using var cmd=Query(conn,tx,"""
            INSERT INTO projecthub.publication_drafts(id,project_id,item_id,source_version,title,body,author_id,request_id,state,published_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $9='live' THEN clock_timestamp() END)
            """,id,scope.ProjectId,item,version,title,body.Trim(),grant.ConnectorId,requestId,state);
        await cmd.ExecuteNonQueryAsync();
        await AuditAsync(conn,tx,grant.ConnectorId,"publication.propose",scope.ProjectId,id,requestId:requestId,
            detail:automatic?"auto":null,connectorId:grant.ConnectorId);
        await tx.CommitAsync();
        return new { id, state, requestId };
    }

    internal async Task<object> PublicationDefinitionsAsync(ProjectAccess scope,string query,bool history,int offset)
    {
        if(query is null || query.Length>200 || offset is <0 or >100000) throw InvalidInput();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireConnectorAsync(conn,tx,scope,false);
        await using var policy=Query(conn,tx,"SELECT publication_approval FROM projecthub.projects WHERE id=$1",scope.ProjectId);
        var approvalPolicy=await policy.ExecuteScalarAsync() as string ?? throw UnknownResource();
        await using var cmd=Query(conn,tx,$"""
            SELECT d.id,d.item_id,d.source_version,k.commit_id,k.title,d.title,d.body,d.state,
                ({CurrentSource}),({ApprovablePublication}),d.created_at,d.published_at
            FROM projecthub.publication_drafts d
            JOIN projecthub.knowledge_versions k ON (k.project_id,k.item_id,k.version)=(d.project_id,d.item_id,d.source_version)
            WHERE d.project_id=$1 AND ($2 OR (d.state='live' AND {CurrentSource}))
              AND ($3='' OR strpos(lower(d.title || ' ' || d.body || ' ' || k.title),lower($3))>0)
            ORDER BY (d.state='live' AND ({CurrentSource})) DESC, (d.state='live' AND NOT ({CurrentSource})) DESC,
                (d.state='draft') DESC,d.created_at DESC,d.id LIMIT 51 OFFSET $4
            """,scope.ProjectId,history,query.Trim(),offset);
        List<object> rows=[];
        await using var r=await cmd.ExecuteReaderAsync();
        while(await r.ReadAsync())
        {
            var state=r.GetString(7);
            var sourceCurrent=r.GetBoolean(8);
            rows.Add(new {
                id=r.GetGuid(0),itemId=r.GetGuid(1),sourceVersion=r.GetInt64(2),sourceCommitId=r.GetGuid(3),
                sourceTitle=r.GetString(4),title=r.GetString(5),body=r.GetString(6),state,sourceCurrent,
                visibleToPublic=state=="live" && sourceCurrent,needsRefresh=state=="live" && !sourceCurrent,
                approvable=r.GetBoolean(9),createdAt=r.GetDateTime(10),publishedAt=r.IsDBNull(11)?(DateTime?)null:r.GetDateTime(11)
            });
        }
        CaptureMatches(Math.Min(rows.Count,50));
        return new {approvalPolicy,items=rows.Take(50),nextOffset=rows.Count>50?(int?)(offset+50):null};
    }

    internal async Task<object> ReadPublishedAsync(ProjectAccess scope,string? query,bool snapshot)
    {
        if(scope.Connector.Audience is not ("published" or "support") || query?.Length>1500) throw InvalidInput();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireConnectorAsync(conn,tx,scope,false,scope.Connector.Audience);
        var items=await PublishedTextAsync(conn,tx,scope.ProjectId,query?.Trim()??"",snapshot);
        return new { audience="published", items };
    }

    // Both callers validate access in the current transaction. Keep internal
    // knowledge IDs, evidence and source titles out of this projection.
    private static async Task<List<PublishedText>> PublishedTextAsync(NpgsqlConnection conn,NpgsqlTransaction tx,
        Guid project,string query,bool snapshot)
    {
        // Snapshots keep non-matches, and an empty preview shows the latest entries.
        await using var cmd=snapshot || query.Length==0 ? Query(conn,tx,$"""
            SELECT d.title,d.body,d.published_at {PublishedForProject}
            ORDER BY (strpos(lower(d.title || ' ' || d.body),lower($2))>0) DESC,d.published_at DESC,d.id LIMIT 20
            """,project,query) : Query(conn,tx,$"""
            WITH published AS (
                SELECT d.id,d.title,d.body,d.published_at,lower(d.title || ' ' || d.body) AS content
                {PublishedForProject}
            )
            SELECT p.title,p.body,p.published_at FROM published p
            CROSS JOIN LATERAL (
                SELECT count(*) AS hits,bool_or(strpos(lower(p.title),term)>0) AS title_hit
                FROM unnest($3::text[]) AS terms(term) WHERE strpos(p.content,term)>0
            ) score
            WHERE strpos(p.content,lower($2))>0 OR score.hits>0
            ORDER BY (strpos(p.content,lower($2))>0) DESC,score.hits DESC,score.title_hit DESC NULLS LAST,
                p.published_at DESC,p.id LIMIT 20
            """,project,query,PublicationTerms(query));
        var items=new List<PublishedText>();
        await using var r=await cmd.ExecuteReaderAsync();
        while(await r.ReadAsync()) items.Add(new(r.GetString(0),r.GetString(1),r.GetDateTime(2)));
        return items;
    }

    private static string[] PublicationTerms(string query) =>
        Regex.Split(query.ToLowerInvariant(),@"[\s/／,，、;；?？!！:：。|]+")
            .Where(term=>term.Length>0).Distinct(StringComparer.Ordinal).Take(8).ToArray();

    internal async Task<(List<PublicationRow> Rows,long TotalCount,long ApprovableDraftCount)> PublicationsAsync(Guid owner,Guid? project,string filter,int offset)
    {
        await using var cmd=AdminQuery($"""
            WITH scoped AS NOT MATERIALIZED (
                SELECT d.id,d.project_id,p.name,d.title,d.body,d.state,k.title AS source_title,d.source_version,
                    d.item_id,{CurrentSource} AS current_source,d.created_at,({ApprovablePublication}) AS approvable
                FROM projecthub.publication_drafts d JOIN projecthub.projects p ON d.project_id=p.id
                JOIN projecthub.knowledge_versions k ON (k.project_id,k.item_id,k.version)=(d.project_id,d.item_id,d.source_version)
                WHERE p.owner_id=$1 AND ($2::uuid IS NULL OR d.project_id=$2)
            ), matching AS NOT MATERIALIZED (
                SELECT * FROM scoped WHERE $3='all' OR state=$3
            )
            SELECT page.*,counts.total,(SELECT count(*) FROM scoped WHERE approvable) FROM (SELECT count(*) total FROM matching) counts
            LEFT JOIN (SELECT * FROM matching ORDER BY (state='draft') DESC,created_at DESC,id LIMIT $5 OFFSET $4) page ON true
            ORDER BY (page.state='draft') DESC,page.created_at DESC,page.id
            """,owner,project,filter,offset,Pages.AdminUi.PageSize);
        var list=new List<PublicationRow>();
        await using var r=await cmd.ExecuteReaderAsync();
        await r.ReadAsync();
        var total=r.GetInt64(12);
        var approvable=r.GetInt64(13);
        do
        {
            if(!r.IsDBNull(0)) list.Add(new(r.GetGuid(0),r.GetGuid(1),r.GetString(2),r.GetString(3),r.GetString(4),
                r.GetString(5),r.GetString(6),r.GetInt64(7),r.GetGuid(8),r.GetBoolean(9),r.GetDateTime(10),r.GetBoolean(11)));
        } while(await r.ReadAsync());
        return (list,total,approvable);
    }

    internal Task<(int Approved,int Skipped)?> BatchPublishPublicationsAsync(Guid owner,long sessionVersion,Guid? projectId,Guid[]? ids) =>
        BatchApproveAsync(owner,sessionVersion,projectId,ids,"publication.publish","projecthub.publication_drafts d",ApprovablePublication,
            """
            UPDATE projecthub.publication_drafts old SET state='withdrawn' FROM projecthub.publication_drafts next
            WHERE next.id=ANY($1) AND old.project_id=next.project_id AND old.item_id=next.item_id AND old.state='live'
              AND lower(btrim(old.title))=lower(btrim(next.title))
            """,
            "UPDATE projecthub.publication_drafts SET state='live',published_at=clock_timestamp() WHERE id=ANY($1) AND state='draft'");

    internal async Task<bool> ReviewPublicationAsync(Guid owner,long sessionVersion,Guid project,Guid id,string decision)
    {
        if(decision is not ("publish" or "withdraw" or "reject")) return false;
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        await using var gate=Query(conn,tx,"SELECT id FROM projecthub.projects WHERE id=$1 AND owner_id=$2 FOR UPDATE",project,owner);
        if(await gate.ExecuteScalarAsync()==null) return false;
        await using var find=Query(conn,tx,$"""
            SELECT d.item_id,d.title FROM projecthub.publication_drafts d WHERE d.id=$1 AND d.project_id=$2
            AND d.state=$3 AND (NOT $4 OR ({ApprovablePublication}))
            FOR UPDATE
            """,id,project,decision=="withdraw"?"live":"draft",decision=="publish");
        Guid item;
        string title;
        await using (var r=await find.ExecuteReaderAsync())
        {
            if(!await r.ReadAsync()) return false;
            item=r.GetGuid(0);
            title=r.GetString(1);
        }
        if (decision=="publish")
        {
            await using var retire=Query(conn,tx,WithdrawSameTitle,project,item,title);
            await retire.ExecuteNonQueryAsync();
        }
        await using var change=Query(conn,tx,"""
            UPDATE projecthub.publication_drafts SET state=$2,published_at=CASE WHEN $2='live' THEN clock_timestamp() ELSE published_at END
            WHERE id=$1
            """,id,decision switch {"publish"=>"live","reject"=>"rejected",_=>"withdrawn"});
        await change.ExecuteNonQueryAsync();
        await AuditAsync(conn,tx,owner,"publication."+decision,project,id);
        await tx.CommitAsync();
        return true;
    }
}
