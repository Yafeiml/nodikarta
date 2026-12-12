using System.Text.Json;

namespace ProjectHub.Core;

public sealed record ConnectorEvent(string Action, string Result, DateTimeOffset At, Guid? RequestId, string? Detail, Guid? ObjectId, long? Version);
public sealed record ConnectorReceipt(Guid RequestId, string Outcome, string? Error, DateTimeOffset UpdatedAt,
    Guid? ItemId, long? Version, Guid? CommitId);
public sealed record ConnectorHandoff(ConnectorEvent? Discovery, ConnectorEvent? Read, ConnectorEvent? Verification, ConnectorEvent? Write,
    ConnectorReceipt? LatestReceipt, ActivityCoverage Coverage);

public sealed partial class CoreStore
{
    internal async Task<ConnectorHandoff> GetConnectorHandoffAsync(Guid owner, Guid project, Guid connector)
    {
        // Use independent latest events. Reading a receipt or listing tools does not access project content.
        // A receipt can survive read/failure retention or an interruption of diagnostic collection.
        await using var cmd = AdminQuery("""
            WITH scope AS (
                SELECT c.id,c.project_id FROM projecthub.connectors c
                JOIN projecthub.projects p ON p.id=c.project_id
                WHERE p.owner_id=$1 AND p.id=$2 AND c.id=$3
            ), categories(kind,actions) AS (VALUES
                ('discover', ARRAY['connector.discover']),
                ('read', ARRAY['knowledge.snapshot','knowledge.search','knowledge.history','knowledge.verify_quotes','memory.overview',
                    'asset.search','asset.get','asset.decisions','asset.download']),
                ('verify', ARRAY['knowledge.verify_quotes']),
                ('write', ARRAY['knowledge.commit','memory.check','memory.propose','memory.review','asset.publish'])
            ), observations AS (
                SELECT category.kind,a.id,a.action,a.result,a.occurred_at,a.request_id,a.detail,a.object_id,a.object_version
                FROM scope CROSS JOIN categories category CROSS JOIN LATERAL (
                    SELECT id,action,result,occurred_at,request_id,detail,object_id,object_version FROM projecthub.audit_log
                    WHERE connector_id=scope.id AND project_id=scope.project_id AND entry='mcp'
                        AND action=ANY(category.actions) AND (category.kind IN ('write','verify') OR result='success')
                    ORDER BY occurred_at DESC,id DESC LIMIT 1
                ) a
                UNION ALL
                SELECT 'write',0,'memory.request','success',m.started_at,m.request_id,NULL,NULL,NULL
                FROM scope CROSS JOIN LATERAL (
                    SELECT started_at,request_id FROM projecthub.memory_checks
                    WHERE connector_id=scope.id AND project_id=scope.project_id AND source_job_id IS NULL
                    ORDER BY started_at DESC,request_id DESC LIMIT 1
                ) m
            )
            SELECT DISTINCT ON(kind) kind,action,result,occurred_at,request_id,detail,object_id,object_version FROM observations
            ORDER BY kind,occurred_at DESC,id DESC,request_id DESC
            """, owner, project, connector);
        ConnectorEvent? discovery = null, read = null, verification = null, write = null;
        await using (var rows = await cmd.ExecuteReaderAsync())
        {
            while (await rows.ReadAsync())
            {
                var hit = new ConnectorEvent(rows.GetString(1), rows.GetString(2), rows.GetDateTime(3),
                    rows.IsDBNull(4) ? null : rows.GetGuid(4), rows.IsDBNull(5) ? null : rows.GetString(5),
                    rows.IsDBNull(6) ? null : rows.GetGuid(6), rows.IsDBNull(7) ? null : rows.GetInt64(7));
                switch (rows.GetString(0))
                {
                    case "discover": discovery = hit; break;
                    case "read": read = hit; break;
                    case "verify": verification = hit; break;
                    case "write": write = hit; break;
                }
            }
        }
        // A failed retry can reuse the ID of an earlier successful, different request.
        // Never present that earlier receipt as the result of the rejected call.
        var receipt = write is { RequestId: Guid request, Action: not "asset.publish", Result: not "idempotency_conflict" }
            ? await GetConnectorReceiptAsync(owner, project, connector, request)
            : null;
        if (write?.Result != "success" && receipt?.Error != write?.Result) receipt = null;
        return new(discovery, read, verification, write, receipt, await GetActivityCoverageAsync());
    }

    internal async Task<ConnectorReceipt?> GetConnectorReceiptAsync(Guid owner, Guid project, Guid connector, Guid request)
    {
        // Reuse the canonical receipt lookup used by the MCP client, including reviewed background jobs.
        await using var cmd = AdminQuery($"""
            SELECT receipt FROM ({CheckReceipt}) AS r(receipt)
            WHERE EXISTS(SELECT 1 FROM projecthub.connectors c JOIN projecthub.projects p ON p.id=c.project_id
                WHERE c.id=$1 AND p.id=$3 AND p.owner_id=$4)
            """, connector, request, project, owner);
        if (await cmd.ExecuteScalarAsync() is not string json) return null;
        using var document = JsonDocument.Parse(json);
        var receipt = document.RootElement;
        return new(request, receipt.GetProperty("outcome").GetString()!,
            receipt.TryGetProperty("error", out var error) ? error.GetString() : null,
            receipt.GetProperty("updatedAt").GetDateTimeOffset(),
            receipt.TryGetProperty("itemId", out var item) ? item.GetGuid() : null,
            receipt.TryGetProperty("version", out var version) ? version.GetInt64() : null,
            receipt.TryGetProperty("commitId", out var commit) ? commit.GetGuid() : null);
    }
}
