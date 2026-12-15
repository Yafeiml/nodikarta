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

    private const string EmbeddingSettingsSchema = """
        CREATE TABLE IF NOT EXISTS projecthub.embedding_settings (
            singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
            enabled boolean NOT NULL DEFAULT false,
            endpoint text, model text, protected_api_key text, api_key_hint text,
            dimensions integer CHECK (dimensions BETWEEN 1 AND 8192),
            min_similarity double precision NOT NULL DEFAULT 0.6 CHECK (min_similarity BETWEEN 0 AND 1),
            index_revision text NOT NULL DEFAULT '1',
            updated_at timestamptz NOT NULL DEFAULT now()
        );
        INSERT INTO projecthub.embedding_settings DEFAULT VALUES ON CONFLICT (singleton) DO NOTHING;
        CREATE TABLE IF NOT EXISTS projecthub.publication_embeddings (
            project_id uuid NOT NULL,
            publication_id uuid NOT NULL REFERENCES projecthub.publication_drafts(id) ON DELETE CASCADE,
            index_key text NOT NULL,
            embedding real[] CHECK (cardinality(embedding) BETWEEN 1 AND 8192),
            PRIMARY KEY (project_id,index_key,publication_id)
        );
        """;

    private EmbeddingProvider? envEmbeddings;
    private volatile EmbeddingProvider? dbEmbeddings;
    private int embeddingBackoffMs;
    private EmbeddingProvider? EffectiveEmbeddings => envEmbeddings ?? dbEmbeddings;
    internal bool EnvControlled => envEmbeddings is not null;
    internal bool EmbeddingBackoffActive => EffectiveEmbeddings?.BackoffUntilUtc is not null;
    internal bool SemanticEnabled(Guid projectId) => EffectiveEmbeddings?.Includes(projectId) == true;

    internal void ConfigureSemanticSearch(IConfiguration configuration) =>
        envEmbeddings = EmbeddingProvider.FromConfiguration(configuration, out embeddingBackoffMs);

    // Wake the worker on a configuration change, even during the provider error backoff.
    private readonly SemaphoreSlim indexChanged = new(0, 1);
    internal Task<bool> WaitForIndexChangeAsync(TimeSpan delay, CancellationToken ct) => indexChanged.WaitAsync(delay, ct);

    private void NotifyIndexChange()
    {
        // Concurrent connection tests and saves need only one pending wake-up.
        lock (indexChanged)
        {
            if (indexChanged.CurrentCount == 0) indexChanged.Release();
        }
    }

    private sealed record VectorMatches(Guid[] Ids, string? Fallback);

    private async Task<VectorMatches> PrepareKnowledgeRecallAsync(ProjectAccess scope, string resource, string? query)
    {
        if (EffectiveEmbeddings is not { } provider || !provider.Includes(scope.ProjectId)) return new([], "disabled");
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

        return await RankVectorsAsync(provider, scope.ProjectId, query, $"""
            SELECT v.commit_id
            FROM projecthub.knowledge_embeddings e
            JOIN projecthub.knowledge_versions v USING(project_id,item_id,version)
            {VectorScore}
            WHERE e.project_id=$1 AND e.index_key=$2 AND cardinality(e.embedding)=cardinality($3::real[])
                AND {ActiveRevision} AND scored.similarity>=$4
            ORDER BY scored.similarity DESC,v.created_at DESC,v.item_id LIMIT 20
            """, ct);
    }

    private const string VectorScore = """
        CROSS JOIN LATERAL (
            SELECT sum(a::double precision*b) AS similarity FROM unnest(e.embedding,$3::real[]) AS coordinates(a,b)
        ) scored
        """;

    private async Task<Guid[]> PreparePublicationRecallAsync(ProjectAccess scope, string query)
    {
        if (EffectiveEmbeddings is not { } provider || !provider.Includes(scope.ProjectId) ||
            query.Any(char.IsControl) || !provider.CanEmbed(query) || query.Contains(scope.Token, StringComparison.Ordinal))
            return [];

        const string source = """
            FROM projecthub.publication_embeddings e
            JOIN projecthub.publication_drafts d ON d.project_id=e.project_id AND d.id=e.publication_id
            """;
        const string visible = $"""
            WHERE d.project_id=$1 AND e.index_key=$2 AND d.state='live' AND {CurrentSource}
            """;
        var ct = requests?.HttpContext?.RequestAborted ?? CancellationToken.None;
        await using (var auth = await db.OpenConnectionAsync(ct))
        await using (var tx = await auth.BeginTransactionAsync(ct))
        {
            await RequireConnectorAsync(auth, tx, scope, false, scope.Connector.Audience);
            await using var available = Query(auth, tx, $"SELECT 1 {source} {visible} AND e.embedding IS NOT NULL LIMIT 1",
                scope.ProjectId, provider.IndexKey);
            if (await available.ExecuteScalarAsync(ct) is null) return [];
        }
        var matches = await RankVectorsAsync(provider, scope.ProjectId, query, $"""
            SELECT d.id {source} {VectorScore}
            {visible} AND cardinality(e.embedding)=cardinality($3::real[]) AND scored.similarity>=$4
            ORDER BY scored.similarity DESC,d.published_at DESC,d.id LIMIT 20
            """, ct);
        return matches.Ids;
    }

    private async Task<VectorMatches> RankVectorsAsync(EmbeddingProvider provider, Guid project, string query,
        string sql, CancellationToken ct)
    {
        if (provider != EffectiveEmbeddings) return new([], "disabled");
        if (provider.TryEnterQuery() is not long generation) return new([], "vector_backoff");
        var outcome = EmbeddingProvider.QueryOutcome.Incomplete;
        float[]? vector = null;
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(2));
            vector = (await provider.EmbedAsync([query.Trim()], timeout.Token))[0];
            await using var rank = db.CreateCommand(sql);
            rank.Parameters.AddWithValue(project);
            rank.Parameters.AddWithValue(provider.IndexKey);
            rank.Parameters.AddWithValue(vector);
            rank.Parameters.AddWithValue(provider.MinSimilarity);
            var ids = new List<Guid>();
            await using var rows = await rank.ExecuteReaderAsync(timeout.Token);
            while (await rows.ReadAsync(timeout.Token)) ids.Add(rows.GetGuid(0));
            if (provider != EffectiveEmbeddings) return new([], "disabled");
            outcome = EmbeddingProvider.QueryOutcome.Success;
            return new(ids.ToArray(), ids.Count > 0 ? null : "no_vector_matches");
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or InvalidDataException or IOException
            or NpgsqlException or TimeoutException || ex is OperationCanceledException && !ct.IsCancellationRequested)
        {
            // The timeout also covers local ranking. Only a failure fetching the vector counts.
            if (vector is null && ex is not NpgsqlException && !ct.IsCancellationRequested)
                outcome = EmbeddingProvider.QueryOutcome.EndpointFailure;
            return new([], ex is OperationCanceledException ? "vector_timeout" : "vector_error");
        }
        finally
        {
            provider.CompleteQuery(generation, outcome);
        }
    }

    private sealed record IndexSource(Guid Project, Guid Item, long Version, string Text);

    internal async Task<bool> IndexSemanticBatchAsync(CancellationToken stoppingToken)
    {
        if (EffectiveEmbeddings is not { } provider) return false;
        // Separate requests and tables even when both sets have the same project and provider.
        var indexed = await Task.WhenAll(IndexSourcesAsync(provider, false, stoppingToken),
            IndexSourcesAsync(provider, true, stoppingToken));
        return indexed[0] || indexed[1];
    }

    private async Task<bool> IndexSourcesAsync(EmbeddingProvider provider, bool publications, CancellationToken stoppingToken)
    {
        var batch = new List<IndexSource>();
        await using (var query = AdminQuery(publications ? $$"""
            SELECT d.project_id,d.id,d.source_version,
                concat_ws(' ',d.title,array_to_string(d.similar_questions,' '),left(d.body,1500))
            FROM projecthub.publication_drafts d
            WHERE ($1::uuid[] IS NULL OR d.project_id=ANY($1)) AND d.state='live' AND {{CurrentSource}}
                AND NOT EXISTS (SELECT 1 FROM projecthub.publication_embeddings e
                    WHERE e.project_id=d.project_id AND e.publication_id=d.id AND e.index_key=$2)
            ORDER BY d.published_at,d.id LIMIT 12
            """ : $$"""
            SELECT v.project_id,v.item_id,v.version,
                concat_ws(' ',v.title,v.validity->>'scope',array_to_string(v.search_aliases,' '),left(v.body,1500))
            FROM projecthub.knowledge_versions v
            WHERE ($1::uuid[] IS NULL OR v.project_id=ANY($1))
                AND {{ActiveRevision}}
                AND NOT EXISTS (SELECT 1 FROM projecthub.knowledge_embeddings e
                    WHERE e.project_id=v.project_id AND e.item_id=v.item_id AND e.version=v.version AND e.index_key=$2)
            ORDER BY v.created_at,v.item_id LIMIT 12
            """, provider.ProjectIds, provider.IndexKey))
        {
            await using var rows = await query.ExecuteReaderAsync(stoppingToken);
            while (await rows.ReadAsync(stoppingToken))
                batch.Add(new(rows.GetGuid(0), rows.GetGuid(1), rows.GetInt64(2), rows.GetString(3)));
        }
        if (batch.Count == 0) return false;

        foreach (var group in batch.GroupBy(row => row.Project))
        {
            if (provider != EffectiveEmbeddings) return false;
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
                await using var save = Query(conn, tx, publications ? $$"""
                    INSERT INTO projecthub.publication_embeddings (project_id,publication_id,index_key,embedding)
                    SELECT d.project_id,d.id,$4,$5::real[]
                    FROM projecthub.publication_drafts d
                    WHERE d.project_id=$1 AND d.id=$2 AND d.source_version=$3 AND d.state='live' AND {{CurrentSource}}
                    ON CONFLICT (project_id,index_key,publication_id) DO NOTHING
                    """ : $$"""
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
        var failures = 0;
        while (!stoppingToken.IsCancellationRequested)
        {
            var delay = TimeSpan.FromSeconds(10);
            try
            {
                if (await store.IndexSemanticBatchAsync(stoppingToken)) delay = TimeSpan.FromSeconds(1);
                failures = 0;
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                // Provider errors can contain private text. Keep retries independent of Core requests.
                failures = Math.Min(failures + 1, 3);
                delay = TimeSpan.FromMinutes(failures switch { 1 => 1, 2 => 2, _ => 5 });
                logger.LogWarning("Embedding index update failed ({Type}); retrying in {Minutes} min.",
                    ex.GetType().Name, delay.TotalMinutes);
            }
            if (await store.WaitForIndexChangeAsync(delay, stoppingToken)) failures = 0;
        }
    }
}
