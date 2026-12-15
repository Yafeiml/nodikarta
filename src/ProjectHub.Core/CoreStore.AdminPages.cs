using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;
using ProjectHub.Core.Pages;

namespace ProjectHub.Core;

public sealed record AdminProject(Guid Id, string Name, long KnowledgeCount, long AssetCount,
    long RevisionCount, long AssetVersions, long AssetBytes, DateTimeOffset? Changed, string? ChangeTitle,
    string? ChangeTab, Guid? ChangeId, long? ChangeVersion, long ConnectorCount);
public sealed record AdminResource(Guid Id, string Name, long Version, DateTimeOffset Created, Guid? SourceId,
    string SourceLabel, bool Replaced, string Caption, string? Validity, long Size, Guid? ConnectorId, string? ContentType = null);
public sealed record AdminReference(Guid Id, long Version, string Name, string Role, string? Locator);
public sealed record AdminDerivedPublication(Guid Id, string Title, string State, long SourceVersion, bool Current);
public sealed record AdminDecisionLink(Guid ItemId, long Version, string Title, bool Current);
public sealed record AdminKnowledgeImpact(IReadOnlyList<AdminDerivedPublication> Publications,
    AdminDecisionLink? Supersedes, IReadOnlyList<AdminDecisionLink> SupersededBy);
public sealed record HistoricalSource(Guid Id, string Label);
public sealed record WorkspaceNavSummary(long Projects, long Members, long ActiveKeys,
    IReadOnlyList<RecentProject> RecentProjects);
public sealed record SemanticCoverage(long TotalKnowledge, long IndexedKnowledge, long SkippedKnowledge,
    long TotalPublications, long IndexedPublications, long SkippedPublications);
public sealed record EmbeddingSettingsInput(bool Enabled, string? Endpoint, string? Model, string? ApiKey,
    bool ClearApiKey, int? Dimensions, double MinSimilarity);
public sealed record EmbeddingSettingsView(bool Enabled, string? Endpoint, string? Model, bool HasApiKey,
    string? ApiKeyHint, int? Dimensions, double MinSimilarity, bool EnvControlled, SemanticCoverage Coverage,
    DateTimeOffset? BackoffUntilUtc);
internal sealed class EmbeddingSettingsException(string message) : Exception(message);

public sealed partial class CoreStore
{
    // All object lookups carry the owner and project together, including direct links to older versions.
    private NpgsqlCommand AdminQuery(string sql, params object?[] values)
    {
        var cmd = db.CreateCommand(sql);
        foreach (var value in values)
            cmd.Parameters.Add(new NpgsqlParameter { Value = value ?? DBNull.Value });
        return cmd;
    }

    private readonly IDataProtector? embeddingProtector = protection?.CreateProtector("ProjectHub.Core.EmbeddingApiKey.v1");
    private readonly SemaphoreSlim embeddingWrites = new(1, 1);
    private sealed record StoredEmbeddings(EmbeddingSettingsInput Fields, string? ProtectedKey, string? Hint, string Revision);

    private static async Task<StoredEmbeddings> ReadEmbeddingSettingsAsync(NpgsqlConnection conn,
        NpgsqlTransaction? tx = null, bool forUpdate = false)
    {
        const string sql = """
            SELECT enabled,endpoint,model,dimensions,min_similarity,protected_api_key,api_key_hint,index_revision
            FROM projecthub.embedding_settings WHERE singleton
            """;
        await using var cmd = new NpgsqlCommand(forUpdate ? sql + " FOR UPDATE" : sql, conn, tx);
        await using var row = await cmd.ExecuteReaderAsync();
        if (!await row.ReadAsync()) throw new InvalidOperationException("Missing embedding settings.");
        string? Text(int i) => row.IsDBNull(i) ? null : row.GetString(i);
        return new(new(row.GetBoolean(0), Text(1), Text(2), null, false,
            row.IsDBNull(3) ? null : row.GetInt32(3), row.GetDouble(4)), Text(5), Text(6), row.GetString(7));
    }

    private void RequireEditableEmbeddings()
    {
        if (EnvControlled)
            throw new EmbeddingSettingsException(WebText.T("向量检索由环境变量管理，当前为只读。",
                "Embedding settings are managed by environment variables and are read-only."));
    }

    private IDataProtector KeyProtector(string endpoint) =>
        (embeddingProtector ?? throw new InvalidOperationException("Embedding keys require data protection."))
            .CreateProtector(endpoint);

    // Compare the complete normalized URL, including the case-sensitive path, before decrypting.
    // The protected value is also bound to that URL, so it cannot be moved to another endpoint.
    private EmbeddingProvider BuildEmbeddingProvider(StoredEmbeddings saved, EmbeddingSettingsInput input)
    {
        try
        {
            var endpoint = EmbeddingProvider.NormalizeEndpoint(input.Endpoint);
            var key = input.ApiKey;
            if (string.IsNullOrWhiteSpace(key) && !input.ClearApiKey && endpoint == saved.Fields.Endpoint &&
                saved.ProtectedKey is { } encrypted)
                key = KeyProtector(endpoint).Unprotect(encrypted);
            return EmbeddingProvider.Create(endpoint, input.Model, key, input.Dimensions, input.MinSimilarity,
                embeddingBackoffMs, saved.Revision);
        }
        catch (ArgumentException ex)
        {
            throw new EmbeddingSettingsException(ex.Message);
        }
        catch (CryptographicException)
        {
            throw new EmbeddingSettingsException(WebText.T("无法解密已存密钥，请重新填写或清除。",
                "The stored key could not be decrypted. Enter a new key or clear it."));
        }
    }

    internal async Task LoadEmbeddingSettingsAsync()
    {
        if (EnvControlled) return;
        await using var conn = await db.OpenConnectionAsync();
        var saved = await ReadEmbeddingSettingsAsync(conn);
        dbEmbeddings = saved.Fields.Enabled ? BuildEmbeddingProvider(saved, saved.Fields) : null;
    }

    internal async Task<EmbeddingSettingsView> AdminEmbeddingSettingsAsync(Guid owner, long sessionVersion)
    {
        EmbeddingProvider? provider;
        await using (var conn = await db.OpenConnectionAsync())
        await using (var tx = await conn.BeginTransactionAsync())
        {
            await RequireOwnerSessionAsync(conn, tx, owner, sessionVersion);
            provider = EffectiveEmbeddings;
            if (provider is null)
            {
                var saved = await ReadEmbeddingSettingsAsync(conn, tx);
                var fields = saved.Fields;
                return new(false, fields.Endpoint, fields.Model, saved.ProtectedKey is not null, saved.Hint,
                    fields.Dimensions, fields.MinSimilarity, false, new(0, 0, 0, 0, 0, 0), null);
            }
        }
        return new(true, provider.Endpoint, provider.Model, provider.HasApiKey, provider.ApiKeyHint,
            provider.Dimensions, provider.MinSimilarity, EnvControlled,
            await EmbeddingCoverageAsync(owner, provider, provider.ProjectIds), provider.BackoffUntilUtc);
    }

    private async Task<SemanticCoverage> EmbeddingCoverageAsync(Guid owner, EmbeddingProvider provider, Guid[]? projects)
    {
        await using var cmd = AdminQuery($"""
            WITH scope AS (
                SELECT id FROM projecthub.projects WHERE owner_id=$1 AND ($2::uuid[] IS NULL OR id=ANY($2))
            ), knowledge AS (
                SELECT count(*),count(e.embedding),count(e.item_id)-count(e.embedding)
                FROM projecthub.knowledge_versions v JOIN scope s ON s.id=v.project_id
                LEFT JOIN projecthub.knowledge_embeddings e ON e.project_id=v.project_id AND e.item_id=v.item_id
                    AND e.version=v.version AND e.index_key=$3
                WHERE {ActiveRevision}
            ), publications AS (
                SELECT count(*),count(e.embedding),count(e.publication_id)-count(e.embedding)
                FROM projecthub.publication_drafts d JOIN scope s ON s.id=d.project_id
                LEFT JOIN projecthub.publication_embeddings e ON e.project_id=d.project_id AND e.publication_id=d.id
                    AND e.index_key=$3
                WHERE d.state='live' AND {CurrentSource}
            )
            SELECT knowledge.*,publications.* FROM knowledge CROSS JOIN publications
            """, owner, projects, provider.IndexKey);
        await using var rows = await cmd.ExecuteReaderAsync();
        await rows.ReadAsync();
        return new(rows.GetInt64(0), rows.GetInt64(1), rows.GetInt64(2),
            rows.GetInt64(3), rows.GetInt64(4), rows.GetInt64(5));
    }

    internal async Task<(int Dimensions, long LatencyMs)> TestEmbeddingSettingsAsync(Guid owner, long sessionVersion,
        EmbeddingSettingsInput input, CancellationToken ct)
    {
        StoredEmbeddings saved;
        await using (var conn = await db.OpenConnectionAsync(ct))
        await using (var tx = await conn.BeginTransactionAsync(ct))
        {
            await RequireOwnerSessionAsync(conn, tx, owner, sessionVersion);
            RequireEditableEmbeddings();
            saved = await ReadEmbeddingSettingsAsync(conn, tx);
        }
        var target = BuildEmbeddingProvider(saved, input);
        var result = await target.ProbeAsync(ct);
        if (EffectiveEmbeddings is { } current && current.Endpoint == target.Endpoint &&
            current.Model == target.Model && current.Dimensions == target.Dimensions)
        {
            current.ResetBackoff();
            NotifyIndexChange();
        }
        return result;
    }

    internal Task SaveEmbeddingSettingsAsync(Guid owner, long sessionVersion, EmbeddingSettingsInput input) =>
        UpdateEmbeddingSettingsAsync(owner, sessionVersion, input);

    internal Task RebuildEmbeddingIndexAsync(Guid owner, long sessionVersion) =>
        UpdateEmbeddingSettingsAsync(owner, sessionVersion, null);

    private async Task UpdateEmbeddingSettingsAsync(Guid owner, long sessionVersion, EmbeddingSettingsInput? input)
    {
        // Keep commit order and the in-process provider swap in sync across concurrent saves and rebuilds.
        await embeddingWrites.WaitAsync();
        try
        {
            await using var conn = await db.OpenConnectionAsync();
            await using var tx = await conn.BeginTransactionAsync();
            await RequireOwnerSessionAsync(conn, tx, owner, sessionVersion);
            RequireEditableEmbeddings();
            var saved = await ReadEmbeddingSettingsAsync(conn, tx, forUpdate: true);
            var rebuild = input is null;
            if (rebuild)
            {
                if (!saved.Fields.Enabled)
                    throw new EmbeddingSettingsException(WebText.T("请先启用向量检索。", "Enable vector search first."));
                saved = saved with { Revision = Guid.NewGuid().ToString("N") };
            }
            input ??= saved.Fields;
            EmbeddingProvider? provider = null;
            if (!input.Enabled)
            {
                // Disabled form fields may be absent. Preserve the last working configuration.
                await using var disable = Query(conn, tx, """
                    UPDATE projecthub.embedding_settings SET enabled=false,updated_at=now(),
                        protected_api_key=CASE WHEN NOT $1 THEN protected_api_key END,
                        api_key_hint=CASE WHEN NOT $1 THEN api_key_hint END WHERE singleton
                    """, input.ClearApiKey);
                await disable.ExecuteNonQueryAsync();
            }
            else
            {
                provider = BuildEmbeddingProvider(saved, input);
                var encrypted = !provider.HasApiKey ? null : string.IsNullOrWhiteSpace(input.ApiKey)
                    ? saved.ProtectedKey : KeyProtector(provider.Endpoint).Protect(input.ApiKey.Trim());
                await using var update = Query(conn, tx, """
                    UPDATE projecthub.embedding_settings SET enabled=true,endpoint=$1,model=$2,
                        protected_api_key=$3,api_key_hint=$4,dimensions=$5,min_similarity=$6,
                        index_revision=$7,updated_at=now() WHERE singleton
                    """, provider.Endpoint, provider.Model, encrypted, provider.ApiKeyHint,
                    provider.Dimensions, provider.MinSimilarity, saved.Revision);
                await update.ExecuteNonQueryAsync();
            }
            await AuditAsync(conn, tx, owner, "settings.embeddings", detail: rebuild ? "rebuild" : input.Enabled ? "enable" : "disable");
            await tx.CommitAsync();
            dbEmbeddings = provider;
            NotifyIndexChange();
        }
        finally
        {
            embeddingWrites.Release();
        }
    }

    internal async Task<bool> SetProjectApprovalAsync(Guid owner,long sessionVersion,Guid projectId,string kind,string mode)
    {
        if (kind is not ("api" or "publication") || mode is not ("manual" or "auto")) return false;
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        var column = kind == "api" ? "api_approval" : "publication_approval";
        await using var update = Query(conn,tx,
            $"UPDATE projecthub.projects SET {column}=$3 WHERE id=$1 AND owner_id=$2",projectId,owner,mode);
        if (await update.ExecuteNonQueryAsync()!=1) return false;
        await AuditAsync(conn,tx,owner,"project."+column,projectId,detail:mode);
        await tx.CommitAsync();
        return true;
    }

    // Both queues share the project lock order, owner checks and per-record audit.
    // The SQL fragments are fixed by the two store methods, never supplied by a form.
    private async Task<(int Approved,int Skipped)?> BatchApproveAsync(Guid owner,long sessionVersion,Guid? projectId,
        Guid[]? ids,string action,string source,string eligible,string retireSql,string approveSql)
    {
        if (projectId==Guid.Empty || ids is { Length: 0 or >256 } ||
            ids!=null && (ids.Contains(Guid.Empty) || ids.Distinct().Count()!=ids.Length)) return null;
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        var projects = new List<Guid>();
        await using (var gate = Query(conn,tx,$"""
            SELECT p.id FROM projecthub.projects p
            WHERE p.owner_id=$1 AND ($2::uuid IS NULL OR p.id=$2)
              AND ($3::uuid[] IS NULL OR p.id IN (SELECT project_id FROM {source} WHERE id=ANY($3)))
            ORDER BY p.id FOR UPDATE
            """,owner,projectId,ids))
        await using (var r = await gate.ExecuteReaderAsync())
            while (await r.ReadAsync()) projects.Add(r.GetGuid(0));
        if (projectId.HasValue && projects.Count==0) return null;

        // Check the whole selection before changing anything. An out-of-scope
        // id invalidates the batch, whereas a stale in-scope draft just counts as skipped.
        var approved = new List<(Guid Project,Guid Id)>();
        var skipped = 0;
        await using (var candidates = Query(conn,tx,$"""
            SELECT project_id,id,({eligible}) FROM {source}
            WHERE project_id=ANY($1) AND (($2::uuid[] IS NULL AND state='draft') OR id=ANY($2))
            """,projects.ToArray(),ids))
        await using (var r = await candidates.ExecuteReaderAsync())
            while (await r.ReadAsync())
            {
                if (r.GetBoolean(2)) approved.Add((r.GetGuid(0),r.GetGuid(1)));
                else skipped++;
            }
        if (ids!=null && approved.Count+skipped!=ids.Length) return null;
        if (approved.Count>0)
        {
            var targets = approved.Select(row=>row.Id).ToArray();
            await using var retire = Query(conn,tx,retireSql,targets);
            await retire.ExecuteNonQueryAsync();
            await using var approve = Query(conn,tx,approveSql,targets);
            if (await approve.ExecuteNonQueryAsync()!=targets.Length) return null;
            foreach (var row in approved)
                await AuditAsync(conn,tx,owner,action,row.Project,row.Id);
        }
        await tx.CommitAsync();
        return (approved.Count,skipped);
    }

    public async Task<List<HistoricalSource>> HistoricalSourcesAsync(Guid owner, Guid[] ids)
    {
        if (ids.Length == 0) return [];
        await using var cmd = AdminQuery("""
            SELECT id,label FROM projecthub.historical_sources
            WHERE owner_id=$1 AND id=ANY($2) ORDER BY label,id
            """, owner, ids);
        var sources = new List<HistoricalSource>();
        await using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync()) sources.Add(new(r.GetGuid(0),r.GetString(1)));
        return sources;
    }

    public async Task<WorkspaceNavSummary> WorkspaceNavAsync(Guid owner)
    {
        await using var cmd = AdminQuery("""
            WITH recent AS MATERIALIZED (
                SELECT p.id,p.name,p.created_at,count(*) OVER () AS total,greatest(p.created_at,(
                    SELECT a.occurred_at FROM projecthub.audit_log a
                    WHERE a.project_id=p.id AND NOT a.is_diagnostic
                    ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1
                )) AS last_activity
                FROM projecthub.projects p WHERE p.owner_id=$1
                ORDER BY last_activity DESC,p.id LIMIT 5
            )
            SELECT coalesce(r.total,0),counts.members,counts.active_keys,r.id,r.name,
                (SELECT count(DISTINCT item_id) FROM projecthub.knowledge_versions WHERE project_id=r.id)
            FROM (
                SELECT (SELECT count(*) FROM projecthub.team_members WHERE owner_id=$1 AND removed_at IS NULL) members,
                       (SELECT count(*) FROM projecthub.connector_keys WHERE owner_id=$1 AND revoked_at IS NULL) active_keys
            ) counts LEFT JOIN recent r ON true
            ORDER BY r.created_at DESC,r.id
            """, owner);
        var projects = new List<RecentProject>();
        await using var reader = await cmd.ExecuteReaderAsync();
        // The aggregate row also covers a new workspace with no recent projects.
        await reader.ReadAsync();
        var summary = new WorkspaceNavSummary(reader.GetInt64(0), reader.GetInt64(1), reader.GetInt64(2), projects);
        do
        {
            if (!reader.IsDBNull(3)) projects.Add(new(reader.GetGuid(3), reader.GetString(4), reader.GetInt64(5)));
        } while (await reader.ReadAsync());
        return summary;
    }

    // Count each knowledge item once, applying the brief's per-subject and
    // per-scope observation rule. No entry bodies, attachment data or tokens.
    public async Task<ProjectShellView?> GetProjectShellAsync(Guid owner, Guid projectId)
    {
        await using var cmd = AdminQuery($"""
            SELECT jsonb_build_object(
                'id',p.id,'name',p.name,'knowledgeCount',k.items,'revisionCount',k.revisions,
                'apiApproval',p.api_approval,'publicationApproval',p.publication_approval,
                'assetCount',a.items,'assetVersions',a.versions,'assetBytes',a.bytes,
                'apiCount',api.total,'feedbackCount',f.total,'publicationCount',d.total,
                'pendingProposalCount',(SELECT count(*) FROM projecthub.memory_checks
                    WHERE project_id=p.id AND outcome='proposed'),
                'decisionCount',k.decisions,'observationCount',k.observations,
                'pendingPublicationCount',d.pending,'pendingApiCount',api.pending,'followUpCount',f.due,
                'keys',coalesce((
                    SELECT jsonb_agg(jsonb_build_object('id',ck.id,'name',c.name,
                        'audience',c.audience,'accessMode',c.access_mode) ORDER BY c.created_at DESC,c.id)
                    FROM projecthub.connectors c JOIN projecthub.connector_keys ck ON ck.id=c.key_id
                    WHERE c.project_id=p.id AND ck.owner_id=p.owner_id
                        AND c.revoked_at IS NULL AND ck.revoked_at IS NULL
                ),'[]'::jsonb))
            FROM projecthub.projects p
            CROSS JOIN LATERAL (
                SELECT count(*) items,coalesce(max(v.revisions),0) revisions,
                    count(*) FILTER (WHERE v.validity->>'kind'='decision' AND NOT {ReplacedItem}) decisions,
                    count(DISTINCT (v.validity->>'subject',v.validity->>'scope'))
                        FILTER (WHERE v.validity->>'kind'='observation') observations
                FROM (SELECT DISTINCT ON (item_id) project_id,item_id,validity,count(*) OVER () revisions
                      FROM projecthub.knowledge_versions WHERE project_id=p.id ORDER BY item_id,version DESC) v
            ) k
            CROSS JOIN LATERAL (
                SELECT count(DISTINCT asset_id) items,count(*) versions,coalesce(sum(size),0) bytes
                FROM projecthub.asset_versions WHERE project_id=p.id
            ) a
            CROSS JOIN LATERAL (
                SELECT count(*) total,count(*) FILTER (WHERE {ApprovableApi}) pending
                FROM projecthub.api_revisions a WHERE a.project_id=p.id
            ) api
            CROSS JOIN LATERAL (
                SELECT count(*) total,count(*) FILTER (WHERE {ApprovablePublication}) pending
                FROM projecthub.publication_drafts d WHERE d.project_id=p.id
            ) d
            CROSS JOIN LATERAL (
                SELECT count(*) total,count(*) FILTER (WHERE t.state='answered' AND u.ticket_id IS NULL) due
                FROM projecthub.feedback_tickets t LEFT JOIN projecthub.feedback_followups u
                    ON u.ticket_id=t.id AND u.reply_version=t.version
                WHERE t.project_id=p.id
            ) f
            WHERE p.owner_id=$1 AND p.id=$2
            """, owner, projectId);
        var shell = await cmd.ExecuteScalarAsync() is string json
            ? JsonSerializer.Deserialize<ProjectShellView>(json, JsonSerializerOptions.Web)
            : null;
        if (shell is null || EffectiveEmbeddings is not { } provider || !provider.Includes(projectId)) return shell;
        return shell with { SemanticCoverage = await EmbeddingCoverageAsync(owner, provider, [projectId]) };
    }

    public async Task<(List<AdminProject> Rows, long TotalCount)> AdminProjectsAsync(Guid owner, string search,
        int offset, int take, Guid? id = null)
    {
        await using var cmd = AdminQuery("""
            WITH matching AS (
                SELECT id,name,created_at FROM projecthub.projects
                WHERE owner_id=$1 AND ($2::uuid IS NULL OR id=$2)
                    AND ($3='' OR strpos(lower(name),lower($3))>0)
            ), page AS MATERIALIZED (
                SELECT * FROM matching
                ORDER BY created_at DESC,id LIMIT $4 OFFSET $5
            )
            SELECT p.id,p.name,k.items,a.items,k.versions,a.versions,a.bytes,
                   recent.created_at,recent.title,recent.tab,recent.id,recent.ver,
                   (SELECT count(*) FROM projecthub.connectors c WHERE c.project_id=p.id AND c.revoked_at IS NULL),totals.total
            FROM (SELECT count(*) total FROM matching) totals LEFT JOIN page p ON true
            CROSS JOIN LATERAL (SELECT count(DISTINCT item_id) items,count(*) versions
                FROM projecthub.knowledge_versions WHERE project_id=p.id) k
            CROSS JOIN LATERAL (SELECT count(DISTINCT asset_id) items,count(*) versions,coalesce(sum(size),0) bytes
                FROM projecthub.asset_versions WHERE project_id=p.id) a
            LEFT JOIN LATERAL (SELECT * FROM (
                (SELECT created_at,title,'knowledge' tab,item_id id,version ver FROM projecthub.knowledge_versions
                 WHERE project_id=p.id ORDER BY created_at DESC,item_id,version DESC LIMIT 1)
                UNION ALL
                (SELECT created_at,name,'assets',asset_id,version FROM projecthub.asset_versions
                 WHERE project_id=p.id ORDER BY created_at DESC,asset_id,version DESC LIMIT 1)
            ) u ORDER BY created_at DESC,id,ver DESC LIMIT 1) recent ON true
            ORDER BY p.created_at DESC,p.id
            """, owner, id, search, take, offset);
        var rows = new List<AdminProject>();
        await using var r = await cmd.ExecuteReaderAsync();
        // The aggregate still returns a row when the requested page is empty.
        await r.ReadAsync();
        var total = r.GetInt64(13);
        do
        {
            if (r.IsDBNull(0)) break;
            rows.Add(new(r.GetGuid(0), r.GetString(1), r.GetInt64(2), r.GetInt64(3),
                r.GetInt64(4), r.GetInt64(5), r.GetInt64(6), r.IsDBNull(7) ? null : r.GetDateTime(7),
                r.IsDBNull(8) ? null : r.GetString(8), r.IsDBNull(9) ? null : r.GetString(9),
                r.IsDBNull(10) ? null : r.GetGuid(10), r.IsDBNull(11) ? null : r.GetInt64(11), r.GetInt64(12)));
        } while (await r.ReadAsync());
        return (rows, total);
    }

    public async Task<(List<AdminResource> Rows, long TotalCount)> AdminResourcesAsync(Guid owner, Guid project,
        bool assets, Guid? subject, string search, int offset, int take)
    {
        var source = assets ? "asset_versions" : "knowledge_versions";
        var id = assets ? "asset_id" : "item_id";
        var title = assets ? "name" : "title";
        var description = assets ? "v.file_name,NULL::text,v.size::bigint" :
            "concat_ws(' — ',v.validity->>'scope',left(v.body,120)),k.record->'validity'->>'status',0::bigint";
        var validity = assets ? "" : "JOIN projecthub.knowledge_records k ON (k.project_id,k.item_id,k.version)=(v.project_id,v.item_id,v.version)";
        var distinct = subject is null ? $"DISTINCT ON (v.{id})" : "";
        await using var cmd = AdminQuery($"""
            WITH heads AS (
                SELECT {distinct} v.project_id,v.{id},v.version,v.created_at
                FROM projecthub.{source} v JOIN projecthub.projects p ON p.id=v.project_id
                WHERE p.owner_id=$1 AND p.id=$2 AND ($3::uuid IS NULL OR v.{id}=$3)
                ORDER BY v.{id},v.version DESC
            ), matching AS (
                SELECT h.* FROM heads h JOIN projecthub.{source} s
                ON (s.project_id,s.{id},s.version)=(h.project_id,h.{id},h.version)
                WHERE ($4='' OR strpos(lower(s.{title}),lower($4))>0)
            ), page AS MATERIALIZED (
                SELECT * FROM matching h
                ORDER BY h.created_at DESC,h.{id},h.version DESC LIMIT $5 OFFSET $6
            )
            SELECT v.{id},v.{title},v.version::bigint,v.created_at,v.device_id,coalesce(d.label,c.name),
                EXISTS(SELECT 1 FROM projecthub.historical_sources n WHERE n.replaces_device_id=d.id),{description},v.connector_id,
                {(assets ? "v.content_type" : "NULL::text")},totals.total
            FROM page h JOIN projecthub.{source} v
                ON (v.project_id,v.{id},v.version)=(h.project_id,h.{id},h.version)
            LEFT JOIN projecthub.historical_sources d ON d.id=v.device_id AND d.owner_id=$1
            LEFT JOIN projecthub.connectors c ON c.id=v.connector_id AND c.project_id=v.project_id {validity}
            RIGHT JOIN (SELECT count(*) total FROM matching) totals ON true
            ORDER BY v.created_at DESC,v.{id},v.version DESC
            """, owner, project, subject, search, take, offset);
        var rows = new List<AdminResource>();
        await using var r = await cmd.ExecuteReaderAsync();
        await r.ReadAsync();
        var total = r.GetInt64(12);
        do
        {
            if (r.IsDBNull(0)) break;
            rows.Add(new(r.GetGuid(0),r.GetString(1),r.GetInt64(2),r.GetDateTime(3),r.IsDBNull(4) ? null : r.GetGuid(4),r.GetString(5),
                r.GetBoolean(6),r.GetString(7),r.IsDBNull(8) ? null : r.GetString(8),r.GetInt64(9),r.IsDBNull(10) ? null : r.GetGuid(10),
                r.IsDBNull(11) ? null : r.GetString(11)));
        } while (await r.ReadAsync());
        return (rows, total);
    }

    public async Task<JsonElement?> AdminResourceVersionAsync(Guid owner, Guid project, bool assets, Guid id, long? version)
    {
        var source = assets ? "asset_records" : "knowledge_records";
        var versions = assets ? "asset_versions" : "knowledge_versions";
        var key = assets ? "asset_id" : "item_id";
        await using var cmd = AdminQuery($"""
            SELECT v.record || jsonb_strip_nulls(jsonb_build_object('sourceId',d.id,'connectorId',c.id,
                'sourceLabel',coalesce(d.label,c.name),'sourceReplaced',
                EXISTS(SELECT 1 FROM projecthub.historical_sources n WHERE n.replaces_device_id=d.id)))
            FROM projecthub.{source} v JOIN projecthub.projects p ON p.id=v.project_id
            JOIN projecthub.{versions} s ON (s.project_id,s.{key},s.version)=(v.project_id,v.{key},v.version)
            LEFT JOIN projecthub.historical_sources d ON d.id=s.device_id AND d.owner_id=p.owner_id
            LEFT JOIN projecthub.connectors c ON c.id=s.connector_id AND c.project_id=p.id
            WHERE p.owner_id=$1 AND p.id=$2 AND v.{key}=$3 AND ($4::bigint IS NULL OR v.version=$4)
            ORDER BY v.version DESC LIMIT 1
            """, owner, project, id, version);
        return await cmd.ExecuteScalarAsync() is string data ? JsonSerializer.Deserialize<JsonElement>(data) : null;
    }

    // Only the revision establishing a replacement carries the link. Keep its pinned
    // predecessor, but follow each successor to its latest revision in the same snapshot.
    internal async Task<AdminKnowledgeImpact> AdminKnowledgeImpactAsync(Guid owner, Guid projectId, Guid itemId)
    {
        await using var cmd = AdminQuery($"""
            SELECT jsonb_build_object(
                'publications',ARRAY(
                    SELECT jsonb_build_object('id',d.id,'title',d.title,'state',d.state,
                        'sourceVersion',d.source_version,'current',s.source_current)
                    FROM projecthub.publication_drafts d
                    CROSS JOIN LATERAL (SELECT ({CurrentSource}) AS source_current) s
                    WHERE d.project_id=p.id AND d.item_id=$3 AND d.state<>'rejected'
                    ORDER BY CASE WHEN d.state='live' AND s.source_current THEN 1
                        WHEN d.state='draft' THEN 2 WHEN d.state='live' THEN 3 ELSE 4 END,
                        d.created_at DESC,d.id LIMIT 20),
                'supersedes',(
                    SELECT jsonb_build_object('itemId',v.item_id,'version',v.version,'title',v.title,'current',NOT {ReplacedItem})
                    FROM projecthub.knowledge_versions origin JOIN projecthub.knowledge_versions v
                        ON (v.project_id,v.item_id,v.version)=(origin.project_id,origin.supersedes_item_id,origin.supersedes_version)
                    WHERE origin.project_id=p.id AND origin.item_id=$3 AND origin.supersedes_item_id IS NOT NULL
                    ORDER BY origin.version DESC LIMIT 1),
                'supersededBy',ARRAY(
                    SELECT jsonb_build_object('itemId',v.item_id,'version',v.version,'title',v.title,'current',NOT {ReplacedItem})
                    FROM projecthub.knowledge_versions successor
                    CROSS JOIN LATERAL (
                        SELECT project_id,item_id,version,title,created_at FROM projecthub.knowledge_versions
                        WHERE project_id=successor.project_id AND item_id=successor.item_id
                        ORDER BY version DESC LIMIT 1
                    ) v
                    WHERE successor.project_id=p.id AND successor.supersedes_item_id=$3
                    ORDER BY v.created_at DESC,v.item_id LIMIT 20))
            FROM projecthub.projects p WHERE p.owner_id=$1 AND p.id=$2
            """, owner, projectId, itemId);
        if (await cmd.ExecuteScalarAsync() is not string json) return new([], null, []);
        return JsonSerializer.Deserialize<AdminKnowledgeImpact>(json, JsonSerializerOptions.Web) ?? throw new JsonException();
    }

    public async Task<List<AdminReference>> AdminReferencesAsync(Guid owner, Guid project, bool assets, Guid id, long version)
    {
        var lookup = assets
            ? "SELECT v.item_id,v.version,v.title,r.role,r.locator FROM projecthub.knowledge_asset_refs r JOIN projecthub.knowledge_versions v ON (v.project_id,v.item_id,v.version)=(r.project_id,r.item_id,r.knowledge_version)"
            : "SELECT v.asset_id,v.version::bigint,v.name,r.role,r.locator FROM projecthub.knowledge_asset_refs r JOIN projecthub.asset_versions v ON (v.project_id,v.asset_id,v.version)=(r.project_id,r.asset_id,r.asset_version)";
        var predicate = assets ? "r.asset_id=$3 AND r.asset_version=$4 ORDER BY v.created_at DESC,v.item_id,r.position" :
            "r.item_id=$3 AND r.knowledge_version=$4 ORDER BY r.position";
        await using var cmd = AdminQuery(lookup + " JOIN projecthub.projects p ON p.id=r.project_id WHERE p.owner_id=$1 AND p.id=$2 AND " + predicate,
            owner, project, id, version);
        var rows = new List<AdminReference>();
        await using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
            rows.Add(new(r.GetGuid(0),r.GetInt64(1),r.GetString(2),r.GetString(3),r.IsDBNull(4) ? null : r.GetString(4)));
        return rows;
    }

    public async Task<(byte[] Content, string Name, string ContentType)?> AdminFileAsync(Guid owner, Guid project, Guid asset, int version)
    {
        await using var cmd = AdminQuery("""
            SELECT a.content,a.file_name,a.content_type FROM projecthub.asset_versions a JOIN projecthub.projects p ON p.id=a.project_id
            WHERE p.owner_id=$1 AND p.id=$2 AND a.asset_id=$3 AND a.version=$4
            """, owner,project,asset,version);
        await using var r = await cmd.ExecuteReaderAsync(System.Data.CommandBehavior.SequentialAccess);
        if (!await r.ReadAsync()) return null;
        return (await r.GetFieldValueAsync<byte[]>(0),r.GetString(1),r.GetString(2));
    }
}
