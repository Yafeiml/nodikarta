using System.Security.Cryptography;
using System.Text.Json;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    // Separate from the historical device feedback table. No feedback enters
    // the knowledge, embedding, proposal or public content indexes implicitly.
    private const string FeedbackSchema = """
        CREATE TABLE projecthub.feedback_tickets (
            id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projecthub.projects(id),
            source_id uuid NOT NULL, request_id uuid NOT NULL,
            receipt_digest bytea NOT NULL UNIQUE,
            summary varchar(1200) NOT NULL,
            state text NOT NULL DEFAULT 'queued'
                CHECK (state IN ('queued','analyzing','review','answered','resolved','reopened')),
            version bigint NOT NULL DEFAULT 1,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            assignee uuid, lease_until timestamptz, public_reply varchar(1200),
            FOREIGN KEY(project_id,source_id) REFERENCES projecthub.connectors(project_id,id),
            FOREIGN KEY(project_id,assignee) REFERENCES projecthub.connectors(project_id,id),
            UNIQUE(source_id,request_id),
            CHECK ((state='analyzing') = (assignee IS NOT NULL AND lease_until IS NOT NULL)),
            CHECK ((state IN ('answered','resolved')) = (public_reply IS NOT NULL))
        );
        CREATE INDEX feedback_by_project ON projecthub.feedback_tickets(project_id,updated_at DESC,id);
        CREATE TABLE projecthub.feedback_events (
            ticket_id uuid NOT NULL REFERENCES projecthub.feedback_tickets(id),
            version bigint NOT NULL, happened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            state text NOT NULL, actor_id uuid NOT NULL, request_id uuid, fingerprint bytea,
            analysis varchar(2400), suggested_reply varchar(1200), public_reply varchar(1200),
            PRIMARY KEY(ticket_id,version),
            UNIQUE(actor_id,request_id)
        );
        """;

    private string FeedbackText(string? text, int limit)
    {
        if (text is null || !ValidText(text,limit) || SensitiveReviewText(text) ||
            System.Text.RegularExpressions.Regex.IsMatch(text, @"(?i)nc[filmu]_[0-9a-f]{32,}"))
            throw new MemoryApiError(400,"invalid_argument","Enter a short, redacted summary. Omit credentials and transcripts.");
        return text.Trim();
    }

    private async Task RecordFeedbackAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid project, Guid id,
        Guid actor, string action, long version, string state, Guid? requestId = null, byte[]? fingerprint = null,
        string? analysis = null, string? suggestion = null, string? reply = null, byte[]? reporter = null)
    {
        await using var record=Query(conn,tx,"""
            INSERT INTO projecthub.feedback_events
                (ticket_id,version,state,actor_id,request_id,fingerprint,analysis,suggested_reply,public_reply,customer_digest)
            VALUES ($1,$2,$3,$4,$5::uuid,$6::bytea,$7::text,$8::text,$9::text,$10::bytea)
            """,id,version,state,actor,requestId,fingerprint,analysis,suggestion,reply,reporter);
        await record.ExecuteNonQueryAsync();
        await AuditAsync(conn,tx,actor,action,project,id,version,requestId,
            connectorId:requestId.HasValue?actor:null);
    }

    // Only a trusted reporter may recover an identifier after a lost response.
    // A submit-only retry never returns the previous reporter's ticket ID.
    internal async Task<object> SubmitFeedbackAsync(ProjectAccess scope,Guid requestId,string summary)
    {
        if (requestId==Guid.Empty || scope.LegacyReceiptDigest!=null) throw InvalidInput();
        summary=FeedbackText(summary,1200);
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        var grant=await RequireConnectorAsync(conn,tx,scope,false,"support");
        var id=Guid.NewGuid();
        var reporter=Reporter(scope,grant);
        await using var cmd=Query(conn,tx,"""
            INSERT INTO projecthub.feedback_tickets (id,project_id,source_id,request_id,customer_digest,summary)
            VALUES ($1,$2,$3,$4,$5::bytea,$6) ON CONFLICT DO NOTHING
            """,id,grant.ProjectId,grant.ConnectorId,requestId,reporter,summary);
        if (await cmd.ExecuteNonQueryAsync()==0)
        {
            await using var replay=Query(conn,tx,"""
                SELECT id FROM projecthub.feedback_tickets
                WHERE source_id=$1 AND request_id=$2 AND project_id=$3 AND summary=$4
                AND customer_digest IS NOT DISTINCT FROM $5::bytea AND receipt_digest IS NULL
                """,grant.ConnectorId,requestId,grant.ProjectId,summary,reporter);
            if (await replay.ExecuteScalarAsync() is not Guid prior) throw VersionConflict();
            if(reporter==null) return new {received=true,replay=true};
            return new { feedbackId=prior, received=true, replay=true };
        }
        try
        {
            await RecordFeedbackAsync(conn,tx,grant.ProjectId,id,grant.ConnectorId,"feedback.submit",1,"queued",
                requestId:requestId,reporter:reporter);
        }
        catch(PostgresException ex) when(ex.SqlState==PostgresErrorCodes.UniqueViolation) { throw VersionConflict(); }
        await tx.CommitAsync();
        return new {feedbackId=id,received=true,replay=false};
    }

    internal async Task<object> GetFeedbackStatusAsync(ProjectAccess scope,Guid feedbackId)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        var grant=await RequireConnectorAsync(conn,tx,scope,false,"support");
        // Explicit allowlist. Even titles, review drafts and rejected replies
        // are internal. A review decision is not a claim that code shipped.
        await using var cmd=Query(conn,tx,$"""
            SELECT version,{ReporterState},public_reply
            FROM projecthub.feedback_tickets WHERE id=$1 AND project_id=$2 AND source_id=$4 AND {ReporterMatch}
            """,feedbackId,grant.ProjectId,Reporter(scope,grant),grant.ConnectorId,scope.LegacyReceiptDigest);
        await using var row=await cmd.ExecuteReaderAsync();
        if(!await row.ReadAsync()) throw UnknownResource();
        CaptureObject(feedbackId,row.GetInt64(0));
        return new {feedbackId,version=row.GetInt64(0),state=row.GetString(1),
            reply=row.IsDBNull(2)?null:row.GetString(2)};
    }

    internal async Task<object> FeedbackQueueAsync(ProjectAccess scope,Guid? feedbackId=null,string? state=null,int page=1,Guid? groupId=null)
    {
        if(page is <1 or >1000000 || !IsFeedbackFilter(state) || groupId==Guid.Empty) throw InvalidInput();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        var grant=await RequireConnectorAsync(conn,tx,scope,true);
        var (tickets,_)=await FeedbackRowsAsync(conn,tx,null,grant.ProjectId,feedbackId,state,page,groupId);
        if(feedbackId.HasValue)
        {
            if(tickets.Count!=1) throw UnknownResource();
            var events=await FeedbackEventsAsync(conn,tx,tickets[0].FeedbackId);
            CaptureObject(tickets[0].FeedbackId,tickets[0].Version);
            return new {untrustedInput=true,ticket=tickets[0],events};
        }
        CaptureMatches(Math.Min(20,tickets.Count));
        return new {untrustedInput=true,items=tickets.Take(20).ToArray(),hasMore=tickets.Count>20,page};
    }

    internal static bool IsFeedbackFilter(string? state) =>
        state is null or "queued" or "analyzing" or "review" or "answered" or "resolved" or "reopened" or "available" or "followup";

    // The lease belongs to a live project grant, not to its token. Rotation
    // preserves ownership. Revoking the key or removing write access releases
    // the work immediately, without rewriting the previous claim in history.
    private const string ClaimableFeedback = """
        (t.state IN ('queued','reopened') OR (t.state='analyzing' AND (
            t.lease_until<=clock_timestamp() OR NOT EXISTS (
                SELECT 1 FROM projecthub.connectors holder
                JOIN projecthub.connector_keys k ON k.id=holder.key_id
                WHERE holder.id=t.assignee AND holder.project_id=t.project_id
                  AND holder.audience='internal' AND holder.access_mode='readWrite'
                  AND holder.revoked_at IS NULL AND k.revoked_at IS NULL))))
        """;

    internal async Task<object> ChangeFeedbackAsync(ProjectAccess scope,Guid feedbackId,long baseVersion,Guid requestId,
        string operation,string? analysis=null,string? suggestedReply=null,bool? resolved=null)
    {
        if (feedbackId==Guid.Empty || requestId==Guid.Empty || baseVersion<=0 || baseVersion==long.MaxValue)
            throw InvalidInput();
        var confirm=operation=="confirm";
        if(operation=="analysis")
        {
            analysis=FeedbackText(analysis,2400);
            if(suggestedReply!=null) suggestedReply=FeedbackText(suggestedReply,1200);
        }
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        var grant=await RequireConnectorAsync(conn,tx,scope,!confirm,confirm?"support":"internal");
        var actor=grant.ConnectorId;
        var reporter=confirm?Reporter(scope,grant):null;
        await using var gate=Query(conn,tx,$"""
            SELECT id FROM projecthub.feedback_tickets WHERE id=$1 AND project_id=$2
              AND (NOT $6 OR (source_id=$4 AND {ReporterMatch})) FOR UPDATE
            """,feedbackId,grant.ProjectId,reporter,actor,scope.LegacyReceiptDigest,confirm);
        if(await gate.ExecuteScalarAsync() is not Guid) throw UnknownResource();

        var fingerprint=SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
            new {feedbackId,baseVersion,operation,analysis,suggestedReply,resolved}));
        // The row lock serializes changes. Each answered version permits only
        // one decision. A reused transport ID cannot replay a different reply.
        await using var prior=Query(conn,tx,"""
            SELECT state FROM projecthub.feedback_events WHERE ticket_id=$1 AND actor_id=$2
              AND request_id=$3 AND fingerprint=$4 AND version=$5
            """,feedbackId,actor,requestId,fingerprint,baseVersion+1);
        if(await prior.ExecuteScalarAsync() is string previous)
            return new {feedbackId,version=baseVersion+1,state=previous,replay=true};

        var newState=operation switch
        {
            "claim"=>"analyzing",
            "analysis"=>"review",
            "confirm" when resolved.HasValue=>resolved.Value?"resolved":"reopened",
            _=>throw InvalidInput()
        };
        await using var change=Query(conn,tx,$"""
            UPDATE projecthub.feedback_tickets t SET state=$1,updated_at=clock_timestamp(),version=version+1,
                assignee=CASE WHEN $1='analyzing' THEN $2::uuid END,
                lease_until=CASE WHEN $1='analyzing' THEN clock_timestamp()+interval '30 minutes' END,
                public_reply=CASE WHEN $1='resolved' THEN public_reply END
            WHERE id=$3 AND version=$4 AND project_id=$5 AND (
                ($1='analyzing' AND {ClaimableFeedback}) OR
                ($1='review' AND state='analyzing' AND assignee=$2 AND lease_until>clock_timestamp()) OR
                ($1 IN ('resolved','reopened') AND state='answered'))
            """,newState,actor,feedbackId,baseVersion,grant.ProjectId);
        if(await change.ExecuteNonQueryAsync()!=1) throw VersionConflict();
        try
        {
            await RecordFeedbackAsync(conn,tx,grant.ProjectId,feedbackId,actor,"feedback."+operation,
                baseVersion+1,newState,requestId,fingerprint,analysis,suggestedReply,reporter:reporter);
        }
        catch(PostgresException ex) when(ex.SqlState==PostgresErrorCodes.UniqueViolation) { throw VersionConflict(); }
        await tx.CommitAsync();
        return new {feedbackId,version=baseVersion+1,state=newState,replay=false};
    }

    internal sealed record TicketRow(Guid FeedbackId,Guid ProjectId,string ProjectName,string Source,string Summary,
        string State,long Version,DateTimeOffset UpdatedAt,string? Assignee,DateTimeOffset? LeaseUntil,
        string? Reply,bool Available,DateTimeOffset? ContactedAt);
    internal sealed record TicketEvent(long Version,DateTimeOffset HappenedAt,string State,string? Actor,
        string? Analysis,string? SuggestedReply,string? Reply,DateTimeOffset? ContactedAt);

    private const string FilteredFeedback = $"""
            WITH visible AS (
                SELECT t.*,p.name AS project_name,c.name AS source,a.name AS assigned,f.contacted_at,
                    {ClaimableFeedback} AS available
                FROM projecthub.feedback_tickets t
                JOIN projecthub.projects p ON t.project_id=p.id
                JOIN projecthub.connectors c ON t.source_id=c.id
                LEFT JOIN projecthub.connectors a ON t.assignee=a.id
                LEFT JOIN projecthub.feedback_followups f ON f.ticket_id=t.id AND f.reply_version=t.version
                WHERE ($1::uuid IS NULL OR p.owner_id=$1)
                  AND ($2::uuid IS NULL OR p.id=$2) AND ($3::uuid IS NULL OR t.id=$3)
                  AND ($5::uuid IS NULL OR EXISTS (
                      SELECT 1 FROM projecthub.feedback_tickets anchor
                      WHERE anchor.id=$5 AND anchor.project_id=t.project_id AND anchor.summary_key=t.summary_key))
            ), filtered AS (
                SELECT * FROM visible WHERE ($4::text IS NULL OR state=$4 OR ($4='available' AND available)
                    OR ($4='followup' AND state='answered' AND contacted_at IS NULL))
            )
            """;

    private static async Task<(List<TicketRow> Rows,long TotalCount)> FeedbackRowsAsync(NpgsqlConnection conn,NpgsqlTransaction tx,
        Guid? owner,Guid? projectId,Guid? id,string? state,int page,Guid? groupId)
    {
        // Evaluate lease expiry once. MCP only needs a lookahead row for hasMore.
        await using var cmd=Query(conn,tx,$"""
            {FilteredFeedback}, listed AS (
                SELECT id,project_id,project_name,source,summary,state,version,updated_at,
                    CASE WHEN NOT available THEN assigned END, CASE WHEN NOT available THEN lease_until END,
                    public_reply,available,contacted_at
                FROM filtered
                ORDER BY CASE WHEN $4='followup' THEN updated_at END, updated_at DESC,id LIMIT $7 OFFSET $6
            )
            SELECT listed.*,counts.total FROM (SELECT count(*) total FROM filtered WHERE $1::uuid IS NOT NULL) counts
            LEFT JOIN listed ON true
            ORDER BY CASE WHEN $4='followup' THEN updated_at END, updated_at DESC,id
            """,owner,projectId,id,state,groupId,(page-1)*20,owner.HasValue?20:21);
        await using var r=await cmd.ExecuteReaderAsync();
        List<TicketRow> rows=[];
        await r.ReadAsync();
        var total=r.GetInt64(13);
        do
        {
            if(r.IsDBNull(0)) break;
            rows.Add(new(r.GetGuid(0),r.GetGuid(1),r.GetString(2),r.GetString(3),r.GetString(4),r.GetString(5),
                r.GetInt64(6),r.GetFieldValue<DateTimeOffset>(7),r.IsDBNull(8)?null:r.GetString(8),
                r.IsDBNull(9)?null:r.GetFieldValue<DateTimeOffset>(9),r.IsDBNull(10)?null:r.GetString(10),r.GetBoolean(11),
                r.IsDBNull(12)?null:r.GetFieldValue<DateTimeOffset>(12)));
        } while(await r.ReadAsync());
        return (rows,total);
    }

    private static async Task<List<TicketEvent>> FeedbackEventsAsync(NpgsqlConnection conn,NpgsqlTransaction tx,Guid id,
        bool includeMemberName=false)
    {
        await using var cmd=Query(conn,tx,"""
            SELECT e.version,e.happened_at,e.state,coalesce(c.name,m.username),e.analysis,e.suggested_reply,e.public_reply,f.contacted_at
            FROM projecthub.feedback_events e LEFT JOIN projecthub.connectors c ON c.id=e.actor_id
            LEFT JOIN projecthub.team_members m ON $2 AND m.id=e.actor_id
            LEFT JOIN projecthub.feedback_followups f ON f.ticket_id=e.ticket_id AND f.reply_version=e.version
            WHERE e.ticket_id=$1 ORDER BY e.version DESC
            """,id,includeMemberName);
        await using var r=await cmd.ExecuteReaderAsync();
        List<TicketEvent> events=[];
        while(await r.ReadAsync())
            events.Add(new(r.GetInt64(0),r.GetFieldValue<DateTimeOffset>(1),r.GetString(2),r.IsDBNull(3)?null:r.GetString(3),
                r.IsDBNull(4)?null:r.GetString(4),r.IsDBNull(5)?null:r.GetString(5),r.IsDBNull(6)?null:r.GetString(6),
                r.IsDBNull(7)?null:r.GetFieldValue<DateTimeOffset>(7)));
        return events;
    }

    internal async Task<(List<TicketRow> Rows,List<TicketEvent> Events,long TotalCount)> AdminFeedbackAsync(Guid owner,long sessionVersion,
        Guid? projectId,Guid? id,string? state,int page,Guid? groupId=null)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        var (rows,total)=await FeedbackRowsAsync(conn,tx,owner,projectId,id,state,page,groupId);
        var events=id.HasValue&&rows.Count==1?await FeedbackEventsAsync(conn,tx,id.Value,includeMemberName:true):[];
        return (rows,events,total);
    }

    internal async Task ReviewFeedbackAsync(Guid owner,long sessionVersion,Guid project,Guid id,long version,
        bool publish,string? reply)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        await WriteFeedbackReviewAsync(conn,tx,owner,owner,project,id,version,publish,reply);
        await tx.CommitAsync();
    }

    private async Task WriteFeedbackReviewAsync(NpgsqlConnection conn,NpgsqlTransaction tx,Guid owner,Guid actor,
        Guid project,Guid id,long version,bool publish,string? reply)
    {
        reply=publish?FeedbackText(reply,1200):null;
        if(reply!=null && UnsafeSharedText(reply)) throw InvalidInput();
        // The public reply must be separately authored. Reject a verbatim
        // copy of any full internal investigation, including a rejected one.
        if(publish)
        {
            await using var copy=Query(conn,tx,"""
                SELECT 1 FROM projecthub.feedback_events e
                JOIN projecthub.feedback_tickets t ON t.id=e.ticket_id
                JOIN projecthub.projects p ON p.id=t.project_id
                WHERE p.owner_id=$1 AND t.project_id=$2 AND t.id=$3
                  AND e.analysis=$4 LIMIT 1
                """,owner,project,id,reply);
            if(await copy.ExecuteScalarAsync()!=null)
                throw new MemoryApiError(400,"internal_analysis","Write a separate public reply.");
        }
        var state=publish?"answered":"reopened";
        await using var cmd=Query(conn,tx,"""
            UPDATE projecthub.feedback_tickets t SET state=$1,public_reply=$2::text,
                updated_at=clock_timestamp(),version=t.version+1
            FROM projecthub.projects p WHERE p.id=t.project_id AND p.owner_id=$3 AND t.id=$4
                AND t.project_id=$5 AND t.version=$6 AND t.state='review'
            """,state,reply,owner,id,project,version);
        if(await cmd.ExecuteNonQueryAsync()!=1) throw VersionConflict();
        await RecordFeedbackAsync(conn,tx,project,id,actor,publish?"feedback.publish":"feedback.return",
            version+1,state,reply:reply);
    }
}
