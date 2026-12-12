using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    private const string SemanticSchema = """
        CREATE TABLE projecthub.knowledge_embeddings (
            project_id uuid NOT NULL,
            item_id uuid NOT NULL,
            version bigint NOT NULL,
            index_key text NOT NULL,
            embedding real[] CHECK (cardinality(embedding) BETWEEN 1 AND 8192),
            PRIMARY KEY (project_id,index_key,item_id),
            FOREIGN KEY (project_id,item_id,version)
                REFERENCES projecthub.knowledge_versions(project_id,item_id,version)
        );
        """;

    private EmbeddingProvider? embeddings;

    internal void ConfigureSemanticSearch(IConfiguration configuration) =>
        embeddings = EmbeddingProvider.FromConfiguration(configuration);

    internal bool SemanticEnabled(Guid projectId) => embeddings is { } provider &&
        provider.ProjectIds.Contains(projectId);

    private sealed record VectorMatches(Guid[] Commits, string? Fallback);

    // The provider sees only an eligible project's current records. Superseded decisions
    // stay discoverable via the historical lexical path and their pinned evidence.
    private const string ActiveRevision = """
        NOT EXISTS (SELECT 1 FROM projecthub.knowledge_versions newer
            WHERE newer.project_id=v.project_id AND newer.item_id=v.item_id AND newer.version>v.version)
        AND NOT EXISTS (SELECT 1 FROM projecthub.knowledge_versions replacement
            WHERE replacement.project_id=v.project_id AND replacement.supersedes_item_id=v.item_id)
        """;

    private async Task<VectorMatches> PrepareKnowledgeRecallAsync(ProjectAccess scope, string resource, string? query)
    {
        if (embeddings is not { } provider || !SemanticEnabled(scope.ProjectId)) return new([], "disabled");
        if (resource != "knowledge" || string.IsNullOrWhiteSpace(query) || query.Length > 512 || query.Any(char.IsControl))
            return new([], "no_query");
        if (!provider.CanEmbed(query) || query.Contains(scope.Token, StringComparison.Ordinal))
            return new([], "sensitive_query");

        // Do not hold an open transaction or a connector's access lock during a model call.
        // ListCollaborationAsync checks the grant again before returning any content.
        var ct = requests?.HttpContext?.RequestAborted ?? CancellationToken.None;
        await using (var auth = await db.OpenConnectionAsync(ct))
        await using (var tx = await auth.BeginTransactionAsync(ct))
        {
            await RequireReaderAsync(auth, tx, scope);
            await using var available = Query(auth, tx, """
                SELECT 1 FROM projecthub.knowledge_embeddings
                WHERE project_id=$1 AND index_key=$2 AND embedding IS NOT NULL LIMIT 1
                """, scope.ProjectId, provider.IndexKey);
            if (await available.ExecuteScalarAsync(ct) is null) return new([], "no_index");
        }

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(2));
            var vector = (await provider.EmbedAsync([query.Trim()], timeout.Token))[0];
            await using var conn = await db.OpenConnectionAsync(timeout.Token);
            await using var rank = new NpgsqlCommand($$"""
                SELECT v.commit_id
                FROM projecthub.knowledge_embeddings e
                JOIN projecthub.knowledge_versions v USING(project_id,item_id,version)
                CROSS JOIN LATERAL (
                    SELECT sum(a::double precision*b) AS similarity FROM unnest(e.embedding,$3::real[]) AS coordinates(a,b)
                ) scored
                WHERE e.project_id=$1 AND e.index_key=$2 AND cardinality(e.embedding)=cardinality($3::real[])
                    AND {{ActiveRevision}} AND scored.similarity>=$4
                ORDER BY scored.similarity DESC,v.created_at DESC,v.item_id LIMIT 20
                """, conn);
            rank.Parameters.AddWithValue(scope.ProjectId);
            rank.Parameters.AddWithValue(provider.IndexKey);
            rank.Parameters.AddWithValue(vector);
            rank.Parameters.AddWithValue(provider.MinSimilarity);
            var ids = new List<Guid>();
            await using var rows = await rank.ExecuteReaderAsync(timeout.Token);
            while (await rows.ReadAsync(timeout.Token)) ids.Add(rows.GetGuid(0));
            return new(ids.ToArray(), ids.Count > 0 ? null : "no_vector_matches");
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return new([], "vector_timeout");
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or InvalidDataException or NpgsqlException or TimeoutException)
        {
            return new([], "vector_error");
        }
    }

    private sealed record IndexSource(Guid Project, Guid Item, long Version, string Text);

    internal async Task<bool> IndexSemanticBatchAsync(CancellationToken stoppingToken)
    {
        if (embeddings is not { } provider) return false;
        var batch = new List<IndexSource>();
        await using (var query = db.CreateCommand($$"""
            SELECT v.project_id,v.item_id,v.version,
                concat_ws(' ',v.title,v.validity->>'scope',array_to_string(v.search_aliases,' '),left(v.body,1500))
            FROM projecthub.knowledge_versions v
            WHERE v.project_id=ANY($1)
                AND {{ActiveRevision}}
                AND NOT EXISTS (SELECT 1 FROM projecthub.knowledge_embeddings e
                    WHERE e.project_id=v.project_id AND e.item_id=v.item_id AND e.version=v.version AND e.index_key=$2)
            ORDER BY v.created_at,v.item_id LIMIT 12
            """))
        {
            query.Parameters.AddWithValue(provider.ProjectIds);
            query.Parameters.AddWithValue(provider.IndexKey);
            await using var rows = await query.ExecuteReaderAsync(stoppingToken);
            while (await rows.ReadAsync(stoppingToken))
                batch.Add(new(rows.GetGuid(0), rows.GetGuid(1), rows.GetInt64(2), rows.GetString(3)));
        }
        if (batch.Count == 0) return false;

        foreach (var group in batch.GroupBy(row => row.Project))
        {
            // A null vector marks a skipped sensitive source without storing its text or retrying it forever.
            var eligible = group.Where(row => provider.CanEmbed(row.Text)).ToArray();
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(15));
            float[][] vectors = eligible.Length == 0 ? [] :
                await provider.EmbedAsync(eligible.Select(row => row.Text).ToArray(), timeout.Token);
            var byItem = eligible.Select((row, i) => (row.Item, Vector: vectors[i])).ToDictionary(p => p.Item, p => p.Vector);
            await using var conn = await db.OpenConnectionAsync(stoppingToken);
            await using var tx = await conn.BeginTransactionAsync(stoppingToken);
            foreach (var row in group)
            {
                await using var save = Query(conn, tx, $$"""
                    INSERT INTO projecthub.knowledge_embeddings AS stored (project_id,item_id,version,index_key,embedding)
                    SELECT v.project_id,v.item_id,v.version,$4,$5::real[]
                    FROM projecthub.knowledge_versions v
                    WHERE v.project_id=$1 AND v.item_id=$2 AND v.version=$3 AND {{ActiveRevision}}
                    ON CONFLICT (project_id,index_key,item_id) DO UPDATE
                        SET version=excluded.version,embedding=excluded.embedding
                    WHERE stored.version<excluded.version
                    """, row.Project, row.Item, row.Version, provider.IndexKey, byItem.GetValueOrDefault(row.Item));
                await save.ExecuteNonQueryAsync(stoppingToken);
            }
            await tx.CommitAsync(stoppingToken);
        }
        return true;
    }
}

internal sealed class SemanticIndexMaintenance(CoreStore store, ILogger<SemanticIndexMaintenance> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            var delay = TimeSpan.FromSeconds(10);
            try
            {
                if (await store.IndexSemanticBatchAsync(stoppingToken)) delay = TimeSpan.FromSeconds(1);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                // Provider errors can contain private text. Keep retries independent of Core requests.
                logger.LogWarning("Embedding index update failed ({Type}); retrying in one minute.", ex.GetType().Name);
                delay = TimeSpan.FromMinutes(1);
            }
            await Task.Delay(delay, stoppingToken);
        }
    }
}
