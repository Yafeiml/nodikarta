using System.Security.Cryptography;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    // Earlier tickets keep their own receipt digest. Only the original channel
    // can use it, and no new ticket accepts that proof. Null in both columns
    // denotes submit-only access. A credential must never bridge these modes.
    private const string TrustedFeedbackSchema = """
        ALTER TABLE projecthub.feedback_tickets
            ALTER COLUMN receipt_digest DROP NOT NULL,
            ADD COLUMN customer_digest bytea,
            ADD CONSTRAINT feedback_single_proof CHECK (
                customer_digest IS NULL OR (octet_length(customer_digest)=32 AND receipt_digest IS NULL)),
            DROP CONSTRAINT feedback_tickets_source_id_request_id_key;
        CREATE UNIQUE INDEX feedback_subject_request ON projecthub.feedback_tickets
            (source_id,request_id,coalesce(customer_digest,''::bytea));
        CREATE INDEX feedback_for_reporter ON projecthub.feedback_tickets
            (project_id,source_id,customer_digest,created_at DESC,id)
            WHERE customer_digest IS NOT NULL;

        ALTER TABLE projecthub.feedback_events
            ADD COLUMN customer_digest bytea CHECK (octet_length(customer_digest)=32),
            DROP CONSTRAINT feedback_events_actor_id_request_id_key;
        -- A customer may reuse a submit ID on a different action. Confirmation
        -- is serialized by ticket, version and fingerprint, including retries.
        CREATE UNIQUE INDEX feedback_event_subject_request ON projecthub.feedback_events
            (actor_id,request_id,coalesce(customer_digest,''::bytea))
            WHERE customer_digest IS NULL OR version=1;
        """;

    // The transport hashes the opaque, host-provided bearer before the MCP
    // handler runs. Derive a separate lookup value per grant, even when hosts
    // reuse the same customer proof for multiple projects or connectors.
    private static byte[]? Reporter(ProjectAccess scope, ConnectorAccess grant)
    {
        if(scope.CustomerDigest is null) return null;
        if(scope.CustomerDigest.Length!=32 || scope.LegacyReceiptDigest!=null) throw InvalidInput();
        Span<byte> grantScope=stackalloc byte[32];
        grant.ProjectId.TryWriteBytes(grantScope);
        grant.ConnectorId.TryWriteBytes(grantScope[16..]);
        return HMACSHA256.HashData(scope.CustomerDigest,grantScope);
    }

    private const string ReporterState = """
        CASE WHEN state IN ('analyzing','review') THEN 'inProgress' ELSE state END
        """;

    // A missing proof never selects the anonymous rows, including on direct
    // calls. This predicate is shared by status reads and response updates.
    private const string ReporterMatch = """
        ((customer_digest=$3::bytea AND receipt_digest IS NULL)
            OR (customer_digest IS NULL AND receipt_digest=$5::bytea))
        """;

    internal async Task<object> ListMyFeedbackAsync(ProjectAccess scope,int page)
    {
        if(page is <1 or >100000) throw InvalidInput();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        var grant=await RequireConnectorAsync(conn,tx,scope,false,"support");
        var reporter=Reporter(scope,grant)??throw UnknownResource();
        await using var cmd=Query(conn,tx,$"""
            SELECT id,version,{ReporterState},public_reply,summary,created_at
            FROM projecthub.feedback_tickets
            WHERE project_id=$1 AND source_id=$2 AND customer_digest=$3
            ORDER BY created_at DESC,id LIMIT 21 OFFSET $4
            """,grant.ProjectId,grant.ConnectorId,reporter,(page-1)*20);
        List<object> rows=[];
        await using var r=await cmd.ExecuteReaderAsync();
        while(await r.ReadAsync())
            rows.Add(new {feedbackId=r.GetGuid(0),version=r.GetInt64(1),state=r.GetString(2),
                reply=r.IsDBNull(3)?null:r.GetString(3),summary=r.GetString(4),createdAt=r.GetFieldValue<DateTimeOffset>(5)});
        CaptureMatches(Math.Min(rows.Count,20));
        return new {untrustedInput=true,items=rows.Take(20).ToArray(),hasMore=rows.Count>20,page};
    }
}
