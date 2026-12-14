using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    // A delegated reviewer is a signed-in member, never an MCP credential.
    // Re-granting creates a new epoch so that queued requests cannot reuse old forms.
    private const string DelegationSchema = """
        CREATE TABLE projecthub.feedback_reviewers (
            member_id uuid NOT NULL REFERENCES projecthub.team_members(id),
            project_id uuid NOT NULL REFERENCES projecthub.projects(id),
            delegation_id uuid NOT NULL UNIQUE,
            PRIMARY KEY(member_id,project_id)
        );
        CREATE VIEW projecthub.active_feedback_reviewers AS
            SELECT r.member_id,r.project_id,r.delegation_id,m.owner_id
            FROM projecthub.feedback_reviewers r
            JOIN projecthub.team_members m ON m.id=r.member_id
            JOIN projecthub.team_effective_projects g ON g.member_id=m.id AND g.project_id=r.project_id
            WHERE m.joined_at IS NOT NULL AND m.removed_at IS NULL
              AND g.audience='internal' AND g.access_mode='readWrite';
        ALTER TABLE projecthub.feedback_followups
            ADD COLUMN member_id uuid REFERENCES projecthub.team_members(id);
        """;

    internal async Task<bool> DelegateFeedbackAsync(Guid owner,long sessionVersion,Guid member,
        long memberVersion,Guid project,bool grant)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        await LockRosterAsync(conn,tx,owner);
        await using var check=Query(conn,tx,"""
            UPDATE projecthub.team_members m SET version=version+1
            WHERE m.id=$1 AND m.owner_id=$2 AND m.version=$3 AND m.joined_at IS NOT NULL
                AND m.removed_at IS NULL AND EXISTS (
                    SELECT 1 FROM projecthub.team_effective_projects e
                    WHERE e.member_id=m.id AND e.project_id=$4
                      AND e.audience='internal' AND e.access_mode='readWrite')
            """,member,owner,memberVersion,project);
        if(await check.ExecuteNonQueryAsync()!=1) return false;
        if(grant)
        {
            await using var add=Query(conn,tx,"""
                INSERT INTO projecthub.feedback_reviewers(member_id,project_id,delegation_id)
                VALUES($1,$2,$3) ON CONFLICT DO NOTHING
                """,member,project,Guid.NewGuid());
            if(await add.ExecuteNonQueryAsync()!=1) return false;
            await AuditAsync(conn,tx,owner,"feedback.delegate",project,member,memberVersion+1);
        }
        else if(!await ClearDelegationAsync(conn,tx,owner,member,project)) return false;
        await tx.CommitAsync();
        return true;
    }

    private async Task<bool> ClearDelegationAsync(NpgsqlConnection conn,NpgsqlTransaction tx,Guid owner,
        Guid member,Guid project)
    {
        await using var clear=Query(conn,tx,"""
            DELETE FROM projecthub.feedback_reviewers WHERE member_id=$1 AND project_id=$2
            """,member,project);
        if(await clear.ExecuteNonQueryAsync()!=1) return false;
        await AuditAsync(conn,tx,owner,"feedback.undelegate",project,member);
        return true;
    }

    internal sealed record ReviewAssignment(Guid Owner,Guid DelegationId,string ProjectName);

    // All grant mutations take the member lock before changing the delegation.
    // Check the assignment after taking the lock, including for a stale open tab.
    private static async Task<ReviewAssignment> RequireReviewerAsync(NpgsqlConnection conn,NpgsqlTransaction tx,
        Guid member,long sessionVersion,Guid project,Guid? delegationId=null)
    {
        await using var hold=Query(conn,tx,"""
            SELECT id FROM projecthub.team_members
            WHERE id=$1 AND session_version=$2 AND joined_at IS NOT NULL AND removed_at IS NULL FOR SHARE
            """,member,sessionVersion);
        if(await hold.ExecuteScalarAsync() is null) throw UnknownResource();
        await using var read=Query(conn,tx,"""
            SELECT r.owner_id,r.delegation_id,p.name
            FROM projecthub.active_feedback_reviewers r JOIN projecthub.projects p ON p.id=r.project_id
            WHERE r.member_id=$1 AND r.project_id=$2 AND ($3::uuid IS NULL OR r.delegation_id=$3)
            """,member,project,delegationId);
        await using var reader=await read.ExecuteReaderAsync();
        if(!await reader.ReadAsync()) throw UnknownResource();
        return new(reader.GetGuid(0),reader.GetGuid(1),reader.GetString(2));
    }

    // Do not allow the holder of a personal key to approve their own analysis.
    // Keep the link via historical keys even if the original key is revoked.
    private const string ReviewConflict = """
        EXISTS (SELECT 1 FROM projecthub.connectors c
            JOIN projecthub.connector_keys k ON k.id=c.key_id
            WHERE c.id=e.actor_id AND k.member_id=$1)
        """;

    internal sealed record ReviewItem(Guid Id,long Version,DateTimeOffset UpdatedAt,string Summary,
        string? Analysis,string? Draft,string? Reply,bool OwnSubmission);

    internal async Task<(ReviewAssignment Assignment,List<ReviewItem> Items,long TotalCount)> ReviewQueueAsync(
        Guid member,long sessionVersion,Guid project,Guid? ticket,bool followUp,int page)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        var permission=await RequireReviewerAsync(conn,tx,member,sessionVersion,project);
        // Only current actionable tickets. No identifiers from the channel, secrets,
        // historic replies or unrelated internal investigation notes in this queue.
        await using var query=Query(conn,tx,$"""
            WITH queue AS NOT MATERIALIZED (
                SELECT t.id,t.version,t.updated_at,t.summary,
                    CASE WHEN $3::uuid IS NOT NULL THEN e.analysis END AS analysis,
                    CASE WHEN $3::uuid IS NOT NULL THEN e.suggested_reply END AS draft,
                    CASE WHEN $3::uuid IS NOT NULL THEN t.public_reply END AS reply,
                    {ReviewConflict} AS own_submission
                FROM projecthub.feedback_tickets t JOIN projecthub.feedback_events e
                  ON e.ticket_id=t.id AND e.version=t.version
                LEFT JOIN projecthub.feedback_followups f ON f.ticket_id=t.id AND f.reply_version=t.version
                WHERE t.project_id=$2 AND ($3::uuid IS NULL OR t.id=$3) AND t.state=$4 AND f.ticket_id IS NULL
            )
            SELECT listed.*,counts.total FROM (SELECT count(*) AS total FROM queue) counts
            LEFT JOIN (SELECT * FROM queue ORDER BY updated_at,id LIMIT 20 OFFSET $5) listed ON true
            ORDER BY listed.updated_at,listed.id
            """,member,project,ticket,followUp?"answered":"review",(page-1)*20);
        await using var reader=await query.ExecuteReaderAsync();
        var items=new List<ReviewItem>();
        // The aggregate still supplies the queue length on an empty or out-of-range page.
        await reader.ReadAsync();
        var total=reader.GetInt64(8);
        do
        {
            if(!reader.IsDBNull(0)) items.Add(new(reader.GetGuid(0),reader.GetInt64(1),reader.GetFieldValue<DateTimeOffset>(2),
                reader.GetString(3),reader.IsDBNull(4)?null:reader.GetString(4),
                reader.IsDBNull(5)?null:reader.GetString(5),reader.IsDBNull(6)?null:reader.GetString(6),
                reader.GetBoolean(7)));
        } while(await reader.ReadAsync());
        if(ticket.HasValue && items.Count==0) throw UnknownResource();
        return (permission,items,total);
    }

    internal async Task ProcessDelegatedFeedbackAsync(Guid member,long sessionVersion,Guid project,
        Guid delegationId,Guid ticket,long version,string action,string? reply)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        var permission=await RequireReviewerAsync(conn,tx,member,sessionVersion,project,delegationId);
        if(action=="followup")
            await RecordContactAsync(conn,tx,permission.Owner,member,project,ticket,version);
        else if(action is "publish" or "return")
        {
            await using var check=Query(conn,tx,$"""
                SELECT {ReviewConflict} FROM projecthub.feedback_tickets t JOIN projecthub.feedback_events e
                    ON e.ticket_id=t.id AND e.version=t.version
                WHERE t.id=$2 AND t.project_id=$3 AND t.version=$4 AND t.state='review' FOR UPDATE OF t
                """,member,ticket,project,version);
            if(await check.ExecuteScalarAsync() is not false) throw VersionConflict();
            await WriteFeedbackReviewAsync(conn,tx,permission.Owner,member,project,ticket,version,action=="publish",reply);
        }
        else throw InvalidInput();
        await tx.CommitAsync();
    }
}
