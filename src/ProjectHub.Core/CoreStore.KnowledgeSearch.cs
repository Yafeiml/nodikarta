using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    private const string KnowledgeSearchSchema = """
        ALTER TABLE projecthub.knowledge_versions
            ADD COLUMN search_aliases text[] NOT NULL DEFAULT '{}';
        """;

    // Aliases belong to a revision. A different project can use the same term for something else.
    private static async Task SaveKnowledgeAliasesAsync(NpgsqlConnection conn, NpgsqlTransaction tx,
        Guid project, Guid item, long baseVersion, string[]? aliases)
    {
        if (aliases is null && baseVersion == 0) return;
        if (aliases is not null)
        {
            if (aliases.Length > 12 || aliases.Any(alias => !IsValidName(alias, 64)))
                throw InvalidInput();
            aliases = aliases.Select(alias => alias.Trim().Normalize(NormalizationForm.FormKC))
                .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            if (aliases.Any(alias => alias.Length is < 2 or > 64 || !SearchWord.IsMatch(alias.ToLowerInvariant())))
                throw InvalidInput();
            if (aliases.Length == 0) return;
        }
        await using var update = Query(conn, tx, """
            UPDATE projecthub.knowledge_versions SET search_aliases=coalesce($4::text[],
                (SELECT search_aliases FROM projecthub.knowledge_versions
                 WHERE project_id=$1 AND item_id=$2 AND version=$3))
            WHERE project_id=$1 AND item_id=$2 AND version=$3+1
            """, project, item, baseVersion, aliases);
        if (await update.ExecuteNonQueryAsync() != 1) throw VersionConflict();
    }

    private const int BriefItems = 5;
    private static readonly string[][] SearchAliases =
    [
        ["海报", "宣传画", "招贴", "poster"],
        ["标志", "标识", "徽标", "logo"],
        ["规范", "准则", "标准", "guideline"],
        ["手册", "指南", "guide"],
        ["故障", "排障", "报错", "错误", "error"],
        ["安装", "装机", "install"],
        ["附件", "附档", "attachment"],
        ["权限", "授权", "访问权", "permission"],
        ["换电脑", "更新设备", "设备接替", "换机", "换新电脑", "新机接替", "换主机"],
        ["原始文件", "原件", "源文件", "原图", "原片"],
        ["断网", "断线", "没网", "掉线", "离线"],
        ["投放", "对外发布", "刊发", "可发布"],
        ["定稿", "定版", "最终版", "终稿"]
    ];

    // A single generic word in a longer question should not retrieve an unrelated item.
    private static readonly string[] GenericTerms =
    [
        "安装", "装机", "install", "项目", "版本", "设备", "电脑", "机器", "恢复", "文件", "问题", "可以",
        "时间", "需要", "我们", "这个", "那个", "如何", "重复", "内容", "工作", "联网", "资料", "知识", "机器人",
        "原始文件", "原件", "源文件", "原图", "原片", "断网", "断线", "没网", "掉线", "离线"
    ];

    private static string SearchIntent(string query)
    {
        var historical = Regex.IsMatch(query, @"当时|以前|之前|当初|最初|原先|旧版|旧稿|老版|历史|曾经|原来|\b(previously|formerly|originally|historical|previous)\b");
        var current = Regex.IsMatch(query, @"现在|当前|现行|目前|最新|如今|这次|新稿|接下来|下一步|\b(current|currently|now|today|latest)\b");
        if (historical && current) return "mixed";
        if (historical) return "history";
        return current ? "current" : "neutral";
    }

    private static readonly Regex SearchNoise = new(
        "请问|告诉我|帮我|我想|继续|上一次|上次|以前|之前|当时|当初|现在|那[张份个次版]|这[张份个次版]|哪[张份个次版]|为什么|怎么|什么|是否|用了|一下",
        RegexOptions.CultureInvariant);

    private static readonly Regex SearchWord = new(
        @"[\u3400-\u9fff]+|[a-z0-9]+(?:[._+#-][a-z0-9]+)*",
        RegexOptions.CultureInvariant);

    private static readonly Regex DeviceChange = new(
        @"(?:更换|替换|换)(?:一台|台|成|办公)?新?(?:电脑|机器|主机|设备)|(?:旧|老|原)(?:电脑|机器|主机|设备).{0,24}新(?:电脑|机器|主机|设备)",
        RegexOptions.CultureInvariant);

    // Expand equivalent terms as one vote, so a bilingual title gets no extra weight for the same concept.
    private static Dictionary<string, int> KnowledgeTerms(string query)
    {
        var remaining = SearchNoise.Replace(query, " ");
        if (DeviceChange.IsMatch(query)) remaining += " 更新设备";
        var terms = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var aliases in SearchAliases)
        {
            var found = false;
            foreach (var alias in aliases)
            {
                // Preserve identifiers such as "install-tools" as a whole.
                var pattern = char.IsAscii(alias[0]) ? @"(?<![a-z0-9_.+#-])" + alias + @"(?![a-z0-9_.+#-])" : alias;
                if (!Regex.IsMatch(remaining, pattern)) continue;
                remaining = Regex.Replace(remaining, pattern, " ");
                found = true;
            }
            if (!found) continue;
            var concept = terms.Count;
            foreach (var alias in aliases) terms.Add(alias, concept);
        }
        foreach (Match match in SearchWord.Matches(remaining))
        {
            var word = match.Value;
            if (word[0] is >= '\u3400' and <= '\u9fff')
            {
                for (var i = 0; i + 1 < word.Length && terms.Count < 96; i++)
                    terms.TryAdd(word.Substring(i, 2), terms.Count);
            }
            else if (word.Length > 1 && terms.Count < 96)
                terms.TryAdd(word, terms.Count);
        }
        return terms;
    }

    private static (string Purpose, string Guidance) TaskGuidance(string query, string intent)
    {
        if (Regex.IsMatch(query, @"对外|公开|(?:对|给|向|回复|告诉)客户|客户口径|宣传文案|能否投放|\b(customer|public|announce|publish)\b"))
            return ("customer", "Use only evidence explicitly approved for this audience and channel. Keep internal plans private and state when permission is pending.");
        if (Regex.IsMatch(query, @"下一步|接下来|未结|待办|待确认|有没有定|还差|继续|接手|进展|\b(next step|resume|handoff|pending|continue)\b"))
            return ("handoff", "Recover the selected working version, reason, agreed next action and pending approvals. Verify any later completion or withdrawal.");
        return intent switch
        {
            "history" => ("history", "Use the revision and pinned assets for the original deliverable. Check its evidence and reason at that time."),
            "current" => ("current", "Follow validity.currentDecision and verify scope and adoption. A newer published asset alone cannot establish approval."),
            "mixed" => ("mixed", "Cite the historical revision and evidence separately from the governing decision and approval scope for new work."),
            _ => ("lookup", "Use the matching revision and evidence. Verify weak matches before relying on them.")
        };
    }

    private async Task<object> FindKnowledgeAsync(NpgsqlConnection conn, NpgsqlTransaction tx,
        Guid projectId, string query, bool brief, VectorMatches vectors)
    {
        // A project-specific alias can clarify a match, but two overlapping bigrams in a single
        // alias do not count as two independent clues. Match the complete alias in the original query.
        const string rank = """
            SELECT k.*,
                CASE WHEN $2='' THEN 0 WHEN strpos(fields.title,$2)>0 THEN 3
                     WHEN strpos(concat_ws(' ',fields.title,fields.description),$2)>0 THEN 2
                     WHEN names.exact THEN 2
                     WHEN strpos(fields.files,$2)>0 THEN 1 ELSE 0 END AS literal,
                score.hits + names.matches AS hits, score.weight + 3*names.matches AS weight,
                score.specific, names.matches AS alias_hits, names.distinctive,
                CASE WHEN k.version=k.head AND NOT k.replaced THEN array_position($9::uuid[],k.commit_id) END AS vector_rank
            FROM revisions k
            CROSS JOIN LATERAL (
                SELECT lower(string_agg(concat_ws(' ',a.asset_id,a.name,a.file_name,a.purpose,array_to_string(a.tags,' ')),' ')) AS labels
                FROM projecthub.knowledge_asset_refs r
                JOIN projecthub.asset_versions a ON (a.project_id,a.asset_id,a.version)=(r.project_id,r.asset_id,r.asset_version)
                WHERE r.project_id=k.project_id AND r.item_id=k.item_id AND r.knowledge_version=k.version AND $2<>''
            ) assets
            CROSS JOIN LATERAL (SELECT lower(k.title) AS title,
                lower(concat_ws(' ',k.body,k.evidence,k.validity->>'scope',k.validity->>'subject',
                    k.handoff->>'nextStep',k.handoff->>'pendingApproval')) AS description,
                coalesce(assets.labels,'') AS files) fields
            CROSS JOIN LATERAL (
                SELECT count(*) AS matches, bool_or(lower(value)=$2) AS exact,
                    bool_or(length(value)>=3 AND lower(value)<>ALL($6::text[])) AS distinctive
                FROM unnest(k.search_aliases) names(value)
                WHERE (k.version=k.head OR $7 IN ('history','mixed')) AND strpos($2,lower(value))>0
            ) names
            CROSS JOIN LATERAL (
                SELECT count(*) FILTER (WHERE best>0) AS hits, coalesce(sum(best),0) AS weight,
                    count(*) FILTER (WHERE best>0 AND NOT generic) AS specific FROM (
                    SELECT max(CASE WHEN strpos(fields.title,t.word)>0 THEN 5 WHEN strpos(fields.files,t.word)>0 THEN 3
                                    WHEN strpos(fields.description,t.word)>0 THEN 1 ELSE 0 END) AS best,
                           bool_and(t.word=ANY($6::text[])) AS generic
                    FROM unnest($3::text[], $4::integer[]) AS t(word,concept) GROUP BY t.concept
                ) matched
            ) score
            """;
        // Read the temporal intent before dropping conversational words from the concept list.
        var normalized = query.Normalize(NormalizationForm.FormKC).ToLowerInvariant();
        var intent = SearchIntent(normalized);
        var (purpose, guidance) = TaskGuidance(normalized, intent);
        var terms = KnowledgeTerms(normalized);
        var concepts = terms.Values.Distinct().Count();
        const string order = "weak,retired,literal DESC,hits DESC,purpose_match DESC,past_match DESC,weight DESC,created_at DESC,item_id,version DESC";
        var sql = $$"""
            WITH revisions AS (
                SELECT v.*, max(version) OVER (PARTITION BY item_id) AS head,
                    EXISTS (SELECT 1 FROM projecthub.knowledge_versions newer
                        WHERE newer.project_id=v.project_id AND newer.supersedes_item_id=v.item_id) AS replaced
                FROM projecthub.knowledge_versions v WHERE project_id=$1
            ), ranked AS ({{rank}}), classified AS (
                SELECT *, version<head OR replaced AS historical,
                    ($7='current' OR ($7='neutral' AND $10 IN ('customer','handoff'))) AND (version<head OR replaced) AS retired,
                    $7='history' AND (version<head OR replaced OR coalesce(validity->>'kind'='fact',false)) AS past_match,
                    CASE WHEN version<head OR replaced THEN 'previousRevision'
                         WHEN validity->>'kind'='observation' THEN 'lastObservation'
                         WHEN validity->>'kind'='decision' THEN 'currentDecision'
                         WHEN validity->>'kind'='fact' THEN 'historicalFact'
                         WHEN handoff->>'state'='open' OR (handoff IS NULL AND concat_ws(' ',title,body) ~* '待确认|待批准|待定|下一步|暂缓|未批准|工作稿|pending|next step')
                            THEN 'reviewBoundary' ELSE 'unclassified' END AS context_role,
                    ($2='' AND version=head AND NOT replaced) OR literal>0 OR specific>0 OR coalesce(distinctive,false)
                        OR (hits>0 AND ($8<=2 OR hits-alias_hits>=2) AND (hits>alias_hits OR alias_hits>=2)) AS lexical,
                    vector_rank IS NULL AND $2<>'' AND literal=0 AND $8>2 AND hits<2 AND NOT coalesce(distinctive,false) AS weak
                FROM ranked
            ), candidates AS (
                SELECT *, ($10='handoff' AND NOT historical AND (context_role='reviewBoundary' OR handoff->>'state'='open')) IS TRUE OR
                    ($10='customer' AND context_role='currentDecision') AS purpose_match
                FROM classified WHERE lexical OR vector_rank IS NOT NULL
            ), preferred AS (
                SELECT DISTINCT ON (item_id,($7='mixed' AND historical)) *
                FROM candidates
                ORDER BY item_id,($7='mixed' AND historical),retired,weak,(literal>0) DESC,
                    hits DESC,past_match DESC,version DESC
            ), positions AS (
                SELECT *,CASE WHEN lexical THEN row_number() OVER (PARTITION BY lexical ORDER BY {{order}}) END AS lexical_rank
                FROM preferred
            ), matches AS (
                -- Reciprocal rank fusion. Preserve exact matches and retirement priority before
                -- combining the two lists. A missing vector rank retains lexical ordering.
                SELECT *,row_number() OVER (ORDER BY weak,retired,(literal>0) DESC,
                    (coalesce(1.0/(60+lexical_rank),0)+coalesce(1.0/(60+vector_rank),0)) DESC,
                    lexical_rank,vector_rank) AS position FROM positions
            ), selected AS (
                SELECT * FROM matches WHERE literal>0 OR position<=30 ORDER BY position
                {{(brief ? $"LIMIT {BriefItems + 1}" : "")}}
            )
            SELECT CASE WHEN $5 THEN jsonb_build_object('itemId',s.item_id,'commitId',s.commit_id,'version',s.version,
                'title',s.title,'body',left(s.body,240),'evidence',left(s.evidence,160),'createdAt',s.created_at,
                'assetRefs',refs.files,'versionUseChecks',refs.use_checks,'validity',k.record->'validity',
                'truncated',length(s.body)>240 OR length(s.evidence)>160 OR refs.shortened)
                ELSE k.record || jsonb_build_object('linkedAssets',refs.files,'versionUseChecks',refs.use_checks) END
                || jsonb_build_object('isCurrent',NOT s.historical,'latestVersion',s.head,'contextRole',s.context_role,
                                      'handoff',s.handoff,
                                      'matchSource',CASE WHEN s.vector_rank IS NULL THEN 'lexical'
                                                         WHEN s.lexical THEN 'hybrid' ELSE 'vector' END,
                                      'matchStrength',CASE WHEN s.weak OR NOT s.lexical THEN 'weak' ELSE 'strong' END),
                NOT $5 AND EXISTS (SELECT 1 FROM matches WHERE literal=0 AND position>30)
            FROM selected s
            JOIN projecthub.knowledge_records k ON k.commit_id=s.commit_id
            CROSS JOIN (VALUES($5::boolean)) shape(brief)
            {{ReadLinkedKnowledgeAssets}}
            ORDER BY s.position
            """;
        await using var cmd = Query(conn, tx, sql, projectId, normalized, terms.Keys.ToArray(),
            terms.Values.ToArray(), brief, GenericTerms, intent, concepts, vectors.Commits, purpose);
        var items = new List<JsonElement>();
        var more = false;
        await using var reader = await cmd.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            if (brief && items.Count == BriefItems)
            {
                more = true;
                break;
            }
            items.Add(JsonSerializer.Deserialize<JsonElement>(reader.GetString(0)));
            more = reader.GetBoolean(1);
        }
        CaptureMatches(items.Count);
        var taskContext = new
        {
            purpose, guidance,
            checkHistory = items.Any(row => row.GetProperty("contextRole").GetString() == "previousRevision" ||
                (row.TryGetProperty("truncated", out var value) && value.GetBoolean())),
            needsEvidence = purpose == "customer" || items.All(row => row.GetProperty("matchStrength").GetString() == "weak")
        };
        var retrieval = new
        {
            mode = vectors.Commits.Length > 0 ? "hybrid" : "lexical",
            vectorHits = vectors.Commits.Length,
            vectorOnly = items.Count(row => row.GetProperty("matchSource").GetString() == "vector"),
            fallback = vectors.Fallback
        };
        return brief ? new { view = "brief", items, hasMore = more, intent, taskContext, retrieval }
            : new { items, nextCursor = (string?)null, hasMore = more, intent, taskContext, retrieval };
    }
}
