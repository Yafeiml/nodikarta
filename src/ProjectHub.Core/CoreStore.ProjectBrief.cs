using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

public sealed record BriefSection<T>(long Count, IReadOnlyList<T> Items);
public sealed record BriefAsset(Guid AssetId, string Name, int Version, int LatestPublishedVersion, string Role, string? Locator);
public sealed record BriefEntry(Guid CommitId, Guid ItemId, long Version, string Title, DateTimeOffset CreatedAt,
    string Kind, string? Scope, string? Subject, DateTimeOffset? ObservedAt, string Body, string Evidence,
    bool Truncated, bool ReviewScope, IReadOnlyList<BriefAsset> Assets);
public sealed record BriefHandoff(Guid ItemId, Guid CommitId, long Version, string Title, string? NextStep, string? PendingApproval);
public sealed record BriefPublication(Guid Id, Guid ItemId, Guid CommitId, long Version, string Title, string Body, bool Truncated, DateTimeOffset PublishedAt);
public sealed record BriefApi(Guid ApiId, string Method, string Route, string Purpose, long Version, string Release);
public sealed record BriefFeedback(long Total, long Open, long InReview, long AwaitingConfirmation);
public sealed record ProjectBrief(Guid ProjectId, string ProjectName, DateTimeOffset AsOf,
    BriefSection<BriefEntry> Decisions, BriefSection<BriefEntry> Background, BriefSection<BriefEntry> Observations,
    BriefSection<BriefEntry> History, BriefSection<BriefHandoff> Handoffs, BriefSection<BriefPublication> Publications,
    BriefSection<BriefApi> ReleasedApis, BriefFeedback? Feedback);

public sealed partial class CoreStore
{
    // Each section has its own budget. A busy release history cannot crowd out
    // pending approvals. One SQL snapshot keeps revisions and releases aligned.
    private const string BriefSql = $$"""
        WITH heads AS (
            SELECT DISTINCT ON (item_id) project_id,commit_id,item_id,version,title,created_at,validity,handoff
            FROM projecthub.knowledge_versions WHERE project_id=$1 ORDER BY item_id,version DESC
        ), current_heads AS (
            SELECT v.*,coalesce(v.validity->>'kind','unclassified') AS kind
            FROM heads v WHERE NOT {{ReplacedItem}}
        ), ranked AS (
            SELECT *,count(*) OVER(PARTITION BY kind,lower(validity->>'scope')) AS scope_count,
                row_number() OVER (PARTITION BY kind,validity->>'subject',validity->>'scope'
                    ORDER BY (validity->>'observedAt')::timestamptz DESC NULLS LAST,created_at DESC,commit_id) AS subject_rank
            FROM current_heads
        ), sections AS (
            SELECT commit_id,created_at,kind,kind='decision' AND scope_count>1 AS review,
                CASE kind WHEN 'decision' THEN 'decisions' WHEN 'observation' THEN
                    CASE WHEN subject_rank=1 THEN 'observations' ELSE 'history' END
                    WHEN 'fact' THEN 'history' ELSE 'background' END AS section,
                (validity->>'observedAt')::timestamptz AS observed
            FROM ranked
            UNION ALL
            SELECT v.commit_id,v.created_at,'previousRevision',false,'history',NULL
            FROM projecthub.knowledge_versions v
            WHERE v.project_id=$1 AND NOT EXISTS (SELECT 1 FROM current_heads h WHERE h.commit_id=v.commit_id)
        ), ordered AS (
            SELECT *,row_number() OVER(PARTITION BY section ORDER BY
                CASE WHEN section='observations' THEN observed ELSE created_at END DESC,created_at DESC,commit_id) AS pos
            FROM sections
        ), entries AS (
            SELECT o.section,o.pos,jsonb_build_object(
                'commitId',v.commit_id,'itemId',v.item_id,'version',v.version,'title',v.title,
                'kind',o.kind,'scope',v.validity->>'scope','subject',v.validity->>'subject','observedAt',v.validity->>'observedAt',
                'createdAt',v.created_at,'body',left(v.body,260),'evidence',left(v.evidence,150),
                'truncated',length(v.body)>260 OR length(v.evidence)>150 OR refs.shortened,
                'reviewScope',o.review,'assets',refs.files) AS entry
            FROM (SELECT * FROM ordered WHERE pos<=5) o JOIN projecthub.knowledge_versions v
                ON v.project_id=$1 AND v.commit_id=o.commit_id
            CROSS JOIN (VALUES(true)) shape(brief)
            {{ReadLinkedKnowledgeAssets}}
        ), summaries AS (
            SELECT k.section,jsonb_build_object(
                'count',(SELECT count(*) FROM ordered o WHERE o.section=k.section),
                'items',coalesce((SELECT jsonb_agg(e.entry ORDER BY e.pos) FROM entries e WHERE e.section=k.section),'[]')) AS summary
            FROM (VALUES ('decisions'),('observations'),('history'),('background')) k(section)
        ), tasks AS (
            SELECT * FROM current_heads WHERE handoff->>'state'='open'
        ), shared AS (
            SELECT d.*,h.commit_id FROM projecthub.publication_drafts d JOIN current_heads h
                ON (h.project_id,h.item_id,h.version)=(d.project_id,d.item_id,d.source_version)
            WHERE d.project_id=$1 AND d.state='live'
        ), api AS (
            SELECT * FROM projecthub.api_revisions WHERE project_id=$1 AND state='live'
        )
        SELECT jsonb_object_agg(section,summary) || jsonb_build_object(
            'projectId',p.id,'projectName',p.name,'asOf',statement_timestamp(),
            'handoffs',jsonb_build_object('count',(SELECT count(*) FROM tasks),
                'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'commitId',commit_id,'itemId',item_id,'version',version,'title',title,
                    'nextStep',handoff->>'nextStep','pendingApproval',handoff->>'pendingApproval')
                    ORDER BY created_at DESC,commit_id) FROM (SELECT * FROM tasks ORDER BY created_at DESC,commit_id LIMIT 5) recent),'[]')),
            'publications',jsonb_build_object('count',(SELECT count(*) FROM shared),
                'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'id',id,'commitId',commit_id,'itemId',item_id,'version',source_version,'title',title,
                    'body',left(body,260),'truncated',length(body)>260,'publishedAt',published_at)
                    ORDER BY published_at DESC,id) FROM (SELECT * FROM shared ORDER BY published_at DESC,id LIMIT 5) recent),'[]')),
            'releasedApis',jsonb_build_object('count',(SELECT count(*) FROM api),
                'items',coalesce((SELECT jsonb_agg(jsonb_build_object('apiId',id,'method',method,'route',route,
                    'version',version,'release',release,'purpose',purpose)
                    ORDER BY created_at DESC,id) FROM (SELECT * FROM api ORDER BY created_at DESC,id LIMIT 5) recent),'[]')),
            'feedback',CASE WHEN $3 THEN (SELECT jsonb_build_object('total',count(*),
                'open',count(*) FILTER (WHERE state!='resolved'),
                'inReview',count(*) FILTER (WHERE state='review'),
                'awaitingConfirmation',count(*) FILTER (WHERE state='answered'))
                FROM projecthub.feedback_tickets WHERE project_id=$1) END)
        FROM projecthub.projects p CROSS JOIN summaries
        WHERE p.id=$1 AND ($2::uuid IS NULL OR p.owner_id=$2)
        GROUP BY p.id,p.name
        """;

    private static async Task<ProjectBrief?> ReadBriefAsync(NpgsqlCommand query)
    {
        var json = await query.ExecuteScalarAsync() as string;
        return json is null ? null : JsonSerializer.Deserialize<ProjectBrief>(json, JsonSerializerOptions.Web);
    }

    internal async Task<object> GetProjectBriefAsync(ProjectAccess scope)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var grant = await RequireConnectorAsync(conn, tx, scope, false);
        await using var query = Query(conn, tx, BriefSql, grant.ProjectId, null,
            grant.AccessMode=="readWrite" && scope.Connector.AccessMode=="readWrite");
        return await ReadBriefAsync(query) ?? throw UnknownResource();
    }

    internal async Task<ProjectBrief?> GetAdminProjectBriefAsync(Guid owner, Guid project)
    {
        await using var query = AdminQuery(BriefSql, project, owner, true);
        return await ReadBriefAsync(query);
    }
}
