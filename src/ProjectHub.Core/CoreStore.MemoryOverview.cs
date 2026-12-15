using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    internal const int OpenHandoffPageSize = 30;

    // One row per head. Old revisions and invalidated decisions stay in history and do not
    // cause a stream of duplicate alerts when a deliverable acquires a new edition.
    // Cursor requests use an immutable commit and zero offset, even after the
    // anchor is closed or superseded. Only numbered Web requests use an offset.
    private static readonly string MemoryOverviewQuery = $"""
        WITH latest AS (
            SELECT DISTINCT ON (item_id) project_id,commit_id,item_id,version,title,body,evidence,validity,created_at,handoff
            FROM projecthub.knowledge_versions WHERE project_id=$1 ORDER BY item_id,version DESC
        ), live AS (
            SELECT v.*, coalesce(validity->>'kind','unclassified') AS kind,
                coalesce(validity->>'scope',validity->>'subject') AS scope
            FROM latest v WHERE NOT {ReplacedItem}
        ), summary AS (
            SELECT commit_id,item_id,version,title,kind,scope,created_at,handoff,
                count(*) OVER(PARTITION BY kind,lower(scope)) AS same_scope,
                count(*) OVER(PARTITION BY kind,lower(scope),lower(btrim(title)),md5(body)) AS duplicates,
                btrim(evidence)='' AS missing_evidence
            FROM live
        ), anchor AS (
            SELECT created_at,item_id FROM projecthub.knowledge_versions
            WHERE project_id=$1 AND commit_id=$2::uuid AND handoff->>'state'='open'
        ), open_items AS (
            SELECT * FROM summary WHERE handoff->>'state'='open'
        ), open_page AS (
            SELECT o.*,row_number() OVER (ORDER BY o.created_at DESC,o.item_id) - $3 AS pos
            FROM open_items o LEFT JOIN anchor a ON true
            WHERE $2::uuid IS NULL OR o.created_at<a.created_at OR (o.created_at=a.created_at AND o.item_id>a.item_id)
            ORDER BY o.created_at DESC,o.item_id LIMIT {OpenHandoffPageSize + 1} OFFSET $3
        ), issues AS (
            SELECT s.item_id,s.version,s.title,s.created_at,f.issue FROM summary s CROSS JOIN LATERAL (
                SELECT 'duplicate' AS issue WHERE s.duplicates>1
                UNION ALL SELECT 'scope_review' WHERE s.same_scope>1 AND s.kind='decision' AND s.duplicates=1
                UNION ALL SELECT 'missing_evidence' WHERE s.missing_evidence
                UNION ALL SELECT 'new_input' WHERE s.kind='decision' AND EXISTS (
                    SELECT 1 FROM projecthub.knowledge_asset_refs r
                    JOIN projecthub.asset_versions v ON v.project_id=r.project_id AND v.asset_id=r.asset_id
                    WHERE r.project_id=$1 AND r.item_id=s.item_id AND r.knowledge_version=s.version
                    AND r.role='used' AND v.version>r.asset_version)
            ) f
            UNION ALL
            SELECT item_id,version,title,created_at,'stale_handoff'
            FROM open_items WHERE created_at<clock_timestamp()-interval '30 days'
            UNION ALL
            -- A replaced source is absent from summary but its hidden publications still need review.
            SELECT v.item_id,v.version,d.title,v.created_at,'stale_publication'
            FROM projecthub.publication_drafts d JOIN latest v
                ON (v.project_id,v.item_id)=(d.project_id,d.item_id)
            WHERE d.project_id=$1 AND d.state='live' AND NOT ({CurrentSource})
        ), topics AS (
            SELECT kind,scope,count(*) AS total,max(created_at) AS changed,
                (array_agg(item_id ORDER BY created_at DESC,item_id))[1] AS latest_id,
                (array_agg(title ORDER BY created_at DESC,item_id))[1] AS title
            FROM summary GROUP BY kind,scope ORDER BY changed DESC,latest_id LIMIT 30
        )
        SELECT jsonb_build_object(
            'openCount',(SELECT count(*) FROM open_items),
            'open',coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',item_id,'version',version,
                'title',title,'handoff',handoff) ORDER BY pos) FROM open_page WHERE pos<={OpenHandoffPageSize}),'[]'::jsonb),
            'openNextCursor',(SELECT commit_id FROM open_page WHERE pos={OpenHandoffPageSize}
                AND EXISTS (SELECT 1 FROM open_page WHERE pos={OpenHandoffPageSize + 1})),
            'openPreviousCursor',(SELECT o.commit_id FROM open_items o CROSS JOIN anchor a
                WHERE o.created_at>a.created_at OR (o.created_at=a.created_at AND o.item_id<=a.item_id)
                ORDER BY o.created_at,o.item_id DESC OFFSET {OpenHandoffPageSize} LIMIT 1),
            'topics',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                'kind',kind,'scope',scope,'count',total,'itemId',latest_id,'title',title)) ORDER BY changed DESC,latest_id)
                FROM topics),'[]'::jsonb),
            'issues',coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',item_id,'version',version,
                'title',title,'issue',issue) ORDER BY created_at DESC,item_id,issue,title)
                FROM (SELECT * FROM issues ORDER BY created_at DESC,item_id,issue,title LIMIT 30) recent),'[]'::jsonb),
            'issueCount',(SELECT count(*) FROM issues),
            'stalePublicationCount',(SELECT count(*) FROM issues WHERE issue='stale_publication'),
            'staleHandoffCount',(SELECT count(*) FROM issues WHERE issue='stale_handoff'),
            'total',(SELECT count(*) FROM summary))
        WHERE $2::uuid IS NULL OR EXISTS (SELECT 1 FROM anchor)
        """;

    internal async Task<JsonElement> GetOverviewAsync(ProjectAccess scope, Guid? openAfter)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireReaderAsync(conn, tx, scope);
        await using var query = Query(conn, tx, MemoryOverviewQuery, scope.ProjectId, openAfter, 0);
        return await RecordAsync(query);
    }

    internal async Task<JsonElement> GetAdminOverviewAsync(Guid ownerId, Guid projectId, Guid? openAfter, int openPage = 1)
    {
        var offset = openAfter.HasValue ? 0 : (openPage - 1) * OpenHandoffPageSize;
        await using var query = AdminQuery($"""
            SELECT overview.details || jsonb_build_object('checkCount',
                (SELECT count(*) FROM projecthub.memory_checks WHERE project_id=p.id))
            FROM ({MemoryOverviewQuery}) overview(details)
            JOIN projecthub.projects p ON p.id=$1 AND p.owner_id=$4
            """, projectId, openAfter, offset, ownerId);
        return await RecordAsync(query);
    }
}
