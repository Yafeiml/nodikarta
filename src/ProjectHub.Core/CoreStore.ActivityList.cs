using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    // Reported client names are printable ASCII. These three reserved filter values
    // distinguish absent metadata without colliding with a real reported name.
    private const string ActivityClient = """
        coalesce(a.client_name, CASE WHEN a.entry='admin' THEN 'Core 后台'
            WHEN a.occurred_at<coverage.started_at THEN '未采集' ELSE '未上报' END)
        """;

    private const string ActivityJoins = """
            JOIN projecthub.owner_account owner ON owner.id=$1
            LEFT JOIN projecthub.projects p ON p.id=a.project_id
            LEFT JOIN projecthub.historical_sources d ON d.id=a.device_id
            LEFT JOIN projecthub.historical_sources successor ON successor.replaces_device_id=d.id
            LEFT JOIN projecthub.historical_sources actor ON actor.id=a.actor_id
            LEFT JOIN projecthub.team_members member ON member.id=a.actor_id AND member.owner_id=$1
            LEFT JOIN projecthub.connectors c ON c.project_id=p.id AND p.owner_id=$1
                AND c.id=coalesce(a.connector_id,CASE WHEN a.action IN ('connector.created','connector.revoked','connector.permission','connector.rotated') THEN a.object_id END)
            """;

    private const string ActivityScope = $$"""
            FROM projecthub.audit_log a
            {{ActivityJoins}}
            CROSS JOIN projecthub.activity_coverage coverage
            WHERE (p.owner_id=$1 OR d.owner_id=$1 OR a.actor_id=$1 OR member.id IS NOT NULL
                OR a.is_diagnostic AND a.actor_id IS NULL AND a.project_id IS NULL AND a.device_id IS NULL)
                AND ($2::uuid IS NULL OR a.project_id=$2) AND ($3::uuid IS NULL OR a.device_id=$3)
                AND CASE $4 WHEN 'important' THEN (NOT a.is_diagnostic AND a.action<>'device.tokens_rotated' OR a.result<>'success')
                    WHEN 'reads' THEN a.is_diagnostic AND a.result='success'
                    WHEN 'errors' THEN a.result<>'success'
                    WHEN 'security' THEN a.result<>'success' AND a.project_id IS NULL ELSE true END
            """;

    public async Task<ActivityFilterOptions> ActivityFiltersAsync(Guid owner, Guid? project, string view)
    {
        await using var cmd = db.CreateCommand($$"""
            SELECT coalesce(array_agg(DISTINCT client), '{}'), coalesce(array_agg(DISTINCT action), '{}'),
                coalesce(array_agg(DISTINCT result), '{}'), coalesce(array_agg(DISTINCT device_id) FILTER (WHERE device_id IS NOT NULL), '{}')
            FROM (SELECT {{ActivityClient}} AS client, a.action, a.result, a.device_id
                {{ActivityScope}}) AS choices
            """);
        foreach (var value in new object?[] { owner, project, null, view })
            cmd.Parameters.Add(new NpgsqlParameter { Value = value ?? DBNull.Value });
        await using var reader = await cmd.ExecuteReaderAsync();
        await reader.ReadAsync();
        var products = reader.GetFieldValue<string[]>(0).Select(ActivityClientNames.Product)
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        return new(products, reader.GetFieldValue<string[]>(1),
            reader.GetFieldValue<string[]>(2), reader.GetFieldValue<Guid[]>(3));
    }

    public async Task<(IReadOnlyList<AdminActivity> Rows, long TotalCount, int Number)> ListActivityAsync(
        Guid ownerId, Guid? projectId = null,
        Guid? historicalSourceId = null, string view = "all", string[]? clients = null, string[]? actions = null,
        DateTimeOffset? since = null, DateTimeOffset? until = null, long? before = null, int limit = 50, string[]? results = null,
        Guid? connectorId = null, int number = 1)
    {
        if (view is not ("all" or "important" or "reads" or "errors" or "security")) view = "all";
        limit = Math.Clamp(limit, 1, 201);
        number = Math.Clamp(number, 1, 1_000_000);
        // A null key always starts a new group. PostgreSQL compares non-null composite
        // keys field by field, treating two missing values in the same field as equal.
        await using var cmd = db.CreateCommand($$"""
            WITH matching AS (
                SELECT a.id,a.occurred_at,
                    CASE WHEN a.action IN (
                        'knowledge.search','knowledge.history','knowledge.snapshot','knowledge.verify_quotes',
                        'asset.search','asset.get','asset.download','asset.decisions','connector.discover','connector.lookup',
                        'project.brief','project.snapshot','memory.overview','memory.receipt','api.read','publication.read',
                        'feedback.groups','feedback.mine','feedback.status','feedback.list','feedback.detail'
                    ) THEN ROW(a.action,a.result,a.project_id,a.device_id,a.connector_id,a.actor_id,a.client_name,
                        a.client_version,a.entry,a.source_ip,a.object_id,a.object_version,a.match_count,a.is_replay,
                        CASE WHEN a.action='knowledge.verify_quotes' THEN a.detail END) END AS read_key
                {{ActivityScope}}
                AND (cardinality($5::text[]) = 0 OR lower({{ActivityClient}}) = ANY($5)) AND (cardinality($6::text[]) = 0 OR a.action = ANY($6))
                AND ($7::timestamptz IS NULL OR a.occurred_at>=$7) AND ($8::timestamptz IS NULL OR a.occurred_at<$8)
                AND (cardinality($11::text[]) = 0 OR a.result = ANY($11))
                AND ($12::uuid IS NULL OR c.id=$12)
            ), boundaries AS (
                SELECT id,occurred_at,
                    CASE WHEN read_key=lag(read_key) OVER w AND lag(occurred_at) OVER w - occurred_at < interval '5 minutes'
                        THEN 0 ELSE 1 END AS starts_group
                FROM matching WINDOW w AS (ORDER BY occurred_at DESC,id DESC)
            ), numbered AS (
                SELECT *,sum(starts_group) OVER (ORDER BY occurred_at DESC,id DESC ROWS UNBOUNDED PRECEDING) AS group_no
                FROM boundaries
            ), grouped AS (
                SELECT max(id) FILTER (WHERE starts_group=1) AS id,max(occurred_at) AS occurred_at,
                    count(*)::int AS event_count,min(occurred_at) AS first_occurred_at
                FROM numbered GROUP BY group_no
            ), folded AS (
                SELECT *,($9::bigint IS NULL OR (occurred_at,id) < (SELECT occurred_at,id FROM projecthub.audit_log WHERE id=$9)) AS after_cursor
                FROM grouped
            ), totals AS (
                SELECT count(*) total,count(*) FILTER (WHERE NOT after_cursor) skipped FROM folded
            ), page AS (
                SELECT * FROM folded WHERE after_cursor ORDER BY occurred_at DESC,id DESC LIMIT $10 OFFSET $13
            )
            SELECT entries.*,totals.total,totals.skipped FROM totals LEFT JOIN (
                SELECT a.id,a.occurred_at,a.action,a.result,a.project_id,a.device_id,a.actor_id,a.object_id,a.request_id,
                    d.label,coalesce(actor.label,member.username,CASE WHEN a.actor_id=owner.id THEN owner.username END),a.client_name,a.client_version,a.entry,host(a.source_ip),
                    a.trace_id,a.detail,successor.id AS successor_id,a.object_version,a.match_count,a.origin_at,a.is_replay,c.id AS connector_id,c.name,
                    page.event_count,page.first_occurred_at
                FROM page JOIN projecthub.audit_log a ON a.id=page.id
                {{ActivityJoins}}
            ) entries ON true
            ORDER BY entries.occurred_at DESC,entries.id DESC
            """);
        var names = (clients ?? []).SelectMany(ActivityClientNames.Aliases)
            .Select(name => name.ToLowerInvariant()).Distinct().ToArray();
        object?[] values = [ownerId, projectId, historicalSourceId, view, names,
            actions ?? [], since?.ToUniversalTime(), until?.ToUniversalTime(),
            before, limit, results ?? [], connectorId, before.HasValue ? 0 : (number - 1) * limit];
        foreach (var value in values) cmd.Parameters.Add(new NpgsqlParameter { Value = value ?? DBNull.Value });
        await using var r = await cmd.ExecuteReaderAsync();
        var list = new List<AdminActivity>();
        Guid? GuidAt(int col) => r.IsDBNull(col) ? null : r.GetGuid(col);
        string? TextAt(int col) => r.IsDBNull(col) ? null : r.GetString(col);
        await r.ReadAsync();
        var total = r.GetInt64(26);
        if (before.HasValue) number = (int)Math.Min(1_000_000, 1 + r.GetInt64(27) / limit);
        do
        {
            if (r.IsDBNull(0)) break;
            list.Add(new(r.GetInt64(0), r.GetDateTime(1), r.GetString(2), r.GetString(3), GuidAt(4), GuidAt(5),
                GuidAt(6), GuidAt(7), GuidAt(8), TextAt(9), TextAt(10), TextAt(11), TextAt(12), TextAt(13),
                TextAt(14), TextAt(15), TextAt(16), GuidAt(17), r.IsDBNull(18) ? null : r.GetInt64(18),
                r.IsDBNull(19) ? null : r.GetInt32(19), r.IsDBNull(20) ? null : r.GetDateTime(20), r.GetBoolean(21),
                GuidAt(22), TextAt(23), r.GetInt32(24), r.GetDateTime(25)));
        } while (await r.ReadAsync());
        return (list, total, number);
    }
}

public sealed record ActivityFilterOptions(string[] Clients, string[] Actions, string[] Results, Guid[] HistoricalSourceIds);

internal static class ActivityClientNames
{
    // The first name is the product label. Match complete identifiers so custom clients retain their own names.
    private static readonly string[][] Products =
    [
        ["Codex", "codex-mcp-client", "codex-cli"],
        ["Octop", "octop-mcp-client"],
        ["Claude Code", "claude-code"],
        ["Claude Desktop", "claude-ai", "claude-desktop"],
        ["Antigravity", "antigravity-client", "Google Antigravity"],
        ["Cursor", "cursor-vscode"],
        ["QwenPaw", "qwenpaw", "qwenpaw-client", "qwenpaw-mcp-client", "copaw"]
    ];

    public static string[] Aliases(string name) =>
        Products.FirstOrDefault(names => names.Contains(name, StringComparer.OrdinalIgnoreCase)) ?? [name];

    public static string Product(string name) => Aliases(name)[0];
}
