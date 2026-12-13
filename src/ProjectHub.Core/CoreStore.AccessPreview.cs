using System.Data;
using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

public sealed record PreviewGrant(Guid ProjectId,string ProjectName,string Name,string AccessMode,string Audience,bool ReviewsFeedback);
public sealed record PreviewHit(string Title,string Text,DateTimeOffset At,long? Revision=null,bool IsCurrent=true,
    bool Truncated=false,string? Evidence=null);
public sealed record AccessPreview(PreviewGrant Grant,List<PreviewGrant> Projects,IReadOnlyList<string> Tools,
    long Entries,long Assets,long ReleasedApis,List<PreviewHit> Items,bool More);

public sealed partial class CoreStore
{
    // Resolve a principal from DB metadata on every request. A single read-only
    // snapshot covers the grant, counts and query; no API key is minted or read.
    internal async Task<AccessPreview?> PreviewAccessAsync(Guid owner,long sessionVersion,Guid? keyId,
        Guid? memberId,Guid? projectId,string keyword)
    {
        if (keyId.HasValue==memberId.HasValue || keyword.Length>512 || keyword.Any(char.IsControl)) return null;
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        await using (var readOnly=Query(conn,tx,"SET TRANSACTION READ ONLY")) await readOnly.ExecuteNonQueryAsync();
        var grants=new List<PreviewGrant>();
        var sql=keyId.HasValue ? """
            SELECT p.id,p.name,g.name,g.access_mode,g.audience,false
              FROM projecthub.connector_keys k
              JOIN projecthub.owner_account a ON a.id=k.owner_id
              JOIN projecthub.connectors g ON g.key_id=k.id
              JOIN projecthub.projects p ON p.id=g.project_id AND p.owner_id=k.owner_id
             WHERE k.owner_id=$1 AND a.session_version=$2 AND k.id=$3
               AND k.revoked_at IS NULL AND g.revoked_at IS NULL
               AND (k.member_id IS NULL OR EXISTS (
                    SELECT 1 FROM projecthub.team_members m
                    JOIN projecthub.team_effective_projects e ON e.member_id=m.id
                    WHERE m.id=k.member_id AND m.owner_id=k.owner_id
                    AND m.joined_at IS NOT NULL AND m.removed_at IS NULL AND e.project_id=p.id
                    AND e.audience=g.audience AND e.access_mode=g.access_mode))
             ORDER BY p.name,p.id
            """ : """
            SELECT p.id,p.name,m.username,e.access_mode,e.audience,
                   EXISTS(SELECT 1 FROM projecthub.active_feedback_reviewers f
                       WHERE f.owner_id=$1 AND f.member_id=m.id AND f.project_id=e.project_id)
              FROM projecthub.team_members m
              JOIN projecthub.owner_account a ON a.id=m.owner_id
              JOIN projecthub.team_effective_projects e ON e.member_id=m.id
              JOIN projecthub.projects p ON p.id=e.project_id AND p.owner_id=m.owner_id
             WHERE m.owner_id=$1 AND a.session_version=$2 AND m.id=$3
               AND m.joined_at IS NOT NULL AND m.removed_at IS NULL
             ORDER BY p.name,p.id
            """;
        await using (var scope=Query(conn,tx,sql,owner,sessionVersion,keyId??memberId))
        await using (var reader=await scope.ExecuteReaderAsync())
            while (await reader.ReadAsync())
                grants.Add(new(reader.GetGuid(0),reader.GetString(1),reader.GetString(2),reader.GetString(3),reader.GetString(4),reader.GetBoolean(5)));

        var grant=projectId.HasValue?grants.SingleOrDefault(g=>g.ProjectId==projectId):grants.FirstOrDefault();
        if (grant==null || grant.Audience is not ("internal" or "published" or "support")) return null;
        var project=grant.ProjectId;
        var tools=RemoteMemory.PreviewTools(grant.Audience,grant.AccessMode,ReviewEnabled(project));
        if (grant.Audience!="internal")
        {
            await using var count=Query(conn,tx,$"SELECT count(*) {PublishedForProject}",project);
            var entries=(long)(await count.ExecuteScalarAsync())!;
            var rows=await PublishedTextAsync(conn,tx,project,keyword,false);
            var items=rows.Select(r=>new PreviewHit(r.Title,r.Body,r.PublishedAt)).ToList();
            return new(grant,grants,tools,entries,0,0,items,false);
        }

        await using var totals=Query(conn,tx,$"""
            SELECT (SELECT count(*) FROM projecthub.knowledge_versions v WHERE v.project_id=$1 AND {ActiveRevision}),
                (SELECT count(DISTINCT asset_id) FROM projecthub.asset_versions WHERE project_id=$1),
                (SELECT count(*) FROM projecthub.api_revisions WHERE project_id=$1 AND state='live')
            """,project);
        long knowledge,assets,apis;
        await using(var reader=await totals.ExecuteReaderAsync())
        {
            await reader.ReadAsync();
            knowledge=reader.GetInt64(0); assets=reader.GetInt64(1); apis=reader.GetInt64(2);
        }

        // Use the MCP lexical ranker. A preview query must never call an external embedding provider.
        var result=JsonSerializer.SerializeToElement(await FindKnowledgeAsync(conn,tx,project,keyword,true,new([],"preview")));
        var hits=result.GetProperty("items").EnumerateArray().Select(r=>new PreviewHit(
            r.GetProperty("title").GetString()!, r.GetProperty("body").GetString()!, r.GetProperty("createdAt").GetDateTimeOffset(),
            r.GetProperty("version").GetInt64(), r.GetProperty("isCurrent").GetBoolean(), r.GetProperty("truncated").GetBoolean(),
            r.GetProperty("evidence").GetString())).ToList();
        return new(grant,grants,tools,knowledge,assets,apis,hits,result.GetProperty("hasMore").GetBoolean());
    }
}
