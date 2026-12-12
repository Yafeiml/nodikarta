using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    // One row per head. Old revisions and invalidated decisions stay in history and do not
    // cause a stream of duplicate alerts when a deliverable acquires a new edition.
    private const string MemoryOverviewQuery = """
        WITH latest AS (
            SELECT DISTINCT ON (item_id) project_id,item_id,version,title,body,evidence,validity,created_at,handoff
            FROM projecthub.knowledge_versions WHERE project_id=$1 ORDER BY item_id,version DESC
        ), live AS (
            SELECT l.*, coalesce(validity->>'kind','unclassified') AS kind,
                coalesce(validity->>'scope',validity->>'subject') AS scope
            FROM latest l WHERE NOT EXISTS (
                SELECT 1 FROM projecthub.knowledge_versions s WHERE s.project_id=$1 AND s.supersedes_item_id=l.item_id)
        ), summary AS (
            SELECT item_id,version,title,kind,scope,created_at,handoff,
                count(*) OVER(PARTITION BY kind,lower(scope)) AS same_scope,
                count(*) OVER(PARTITION BY kind,lower(scope),lower(btrim(title)),md5(body)) AS duplicates,
                btrim(evidence)='' AS missing_evidence
            FROM live
        ), issues AS (
            SELECT s.*,f.issue FROM summary s CROSS JOIN LATERAL (
                SELECT 'duplicate' AS issue WHERE s.duplicates>1
                UNION ALL SELECT 'scope_review' WHERE s.same_scope>1 AND s.kind='decision' AND s.duplicates=1
                UNION ALL SELECT 'missing_evidence' WHERE s.missing_evidence
                UNION ALL SELECT 'new_input' WHERE s.kind='decision' AND EXISTS (
                    SELECT 1 FROM projecthub.knowledge_asset_refs r
                    JOIN projecthub.asset_versions v ON v.project_id=r.project_id AND v.asset_id=r.asset_id
                    WHERE r.project_id=$1 AND r.item_id=s.item_id AND r.knowledge_version=s.version
                    AND r.role='used' AND v.version>r.asset_version)
            ) f
        ), topics AS (
            SELECT kind,scope,count(*) AS total,max(created_at) AS changed,
                (array_agg(item_id ORDER BY created_at DESC,item_id))[1] AS latest_id,
                (array_agg(title ORDER BY created_at DESC,item_id))[1] AS title
            FROM summary GROUP BY kind,scope ORDER BY changed DESC,latest_id LIMIT 30
        )
        SELECT jsonb_build_object(
            'openCount',(SELECT count(*) FROM summary WHERE handoff->>'state'='open'),
            'open',coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',item_id,'version',version,
                'title',title,'handoff',handoff) ORDER BY created_at DESC,item_id)
                FROM (SELECT * FROM summary WHERE handoff->>'state'='open'
                    ORDER BY created_at DESC,item_id LIMIT 30) open_items),'[]'::jsonb),
            'topics',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                'kind',kind,'scope',scope,'count',total,'itemId',latest_id,'title',title)) ORDER BY changed DESC,latest_id)
                FROM topics),'[]'::jsonb),
            'issues',coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',item_id,'version',version,
                'title',title,'issue',issue) ORDER BY created_at DESC,item_id,issue)
                FROM (SELECT * FROM issues ORDER BY created_at DESC,item_id,issue LIMIT 30) recent),'[]'::jsonb),
            'issueCount',(SELECT count(*) FROM issues),
            'total',(SELECT count(*) FROM summary))
        """;

    internal async Task<JsonElement> GetOverviewAsync(ProjectAccess scope)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireReaderAsync(conn, tx, scope);
        await using var query = Query(conn, tx, MemoryOverviewQuery, scope.ProjectId);
        return await RecordAsync(query);
    }

    internal async Task<JsonElement> GetAdminOverviewAsync(Guid ownerId, Guid projectId)
    {
        await using var query = AdminQuery("SELECT overview.* FROM (" + MemoryOverviewQuery +
            ") overview WHERE EXISTS (SELECT 1 FROM projecthub.projects WHERE owner_id=$2 AND id=$1)", projectId, ownerId);
        return await RecordAsync(query);
    }
}
