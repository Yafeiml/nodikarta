using System.Text;
using Npgsql;

namespace ProjectHub.Core;

public sealed partial class CoreStore
{
    // Group for display only. Preserve punctuation, digits and version strings
    // inside a report. No extensions, backfill jobs or re-submissions required.
    private const string FeedbackNextSchema = """
        ALTER TABLE projecthub.feedback_tickets ADD COLUMN summary_key text GENERATED ALWAYS AS (
            coalesce(nullif(lower(rtrim(ltrim(regexp_replace(summary,'[[:space:]　]+',' ','g')),' 。.')),''),summary)
        ) STORED;
        CREATE INDEX feedback_by_creation ON projecthub.feedback_tickets(project_id,created_at DESC,id);
        CREATE TABLE projecthub.feedback_followups (
            ticket_id uuid NOT NULL, reply_version bigint NOT NULL,
            owner_id uuid NOT NULL REFERENCES projecthub.owner_account(id),
            contacted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY(ticket_id,reply_version),
            FOREIGN KEY(ticket_id,reply_version) REFERENCES projecthub.feedback_events(ticket_id,version)
        );
        """;

    internal sealed record RelatedReport(Guid GroupId,string Summary,long Reports);
    internal sealed record FeedbackGroup(Guid GroupId,Guid ProjectId,string ProjectName,string Summary,
        long Reports,long Open,long AwaitingFollowUp,long Last7Days,long Previous7Days,
        DateTimeOffset FirstReported,DateTimeOffset LastReported)
    {
        public RelatedReport[] Suggestions {get;set;}=[];
    }

    // Compare a bounded set of recent issue headings, never arbitrary pairs
    // of raw reports. Suggestions never affect counts, rights or ticket status.
    private sealed class Heading(string normalized)
    {
        private readonly string digits=string.Concat(normalized.Where(char.IsDigit));
        private readonly HashSet<string> pairs=Pairs(normalized);
        private static HashSet<string> Pairs(string text)
        {
            var letters=text.EnumerateRunes().Where(Rune.IsLetterOrDigit).ToArray();
            if(letters.Length<10) return [];
            var res=new HashSet<string>(StringComparer.Ordinal);
            for(int i=1;i<letters.Length;i++) res.Add(letters[i-1].ToString()+letters[i]);
            return res;
        }

        public double Similarity(Heading other)
        {
            if(digits!=other.digits || pairs.Count<8 || other.pairs.Count<8) return 0;
            return 2.0*pairs.Count(other.pairs.Contains)/(pairs.Count+other.pairs.Count);
        }
    }

    // The first ticket is the group's navigation handle. The handle does not
    // authorize anything: each lookup rechecks the current project grant.
    private static async Task<List<FeedbackGroup>> FeedbackGroupsAsync(NpgsqlConnection conn,NpgsqlTransaction tx,
        Guid? owner,Guid? project,int page)
    {
        await using var cmd=Query(conn,tx,"""
            WITH visible AS (
                SELECT t.id,t.project_id,t.summary,t.summary_key,t.created_at,t.state,p.name,
                    (t.state='answered' AND f.ticket_id IS NULL) AS due,
                    row_number() OVER (PARTITION BY t.project_id,t.summary_key ORDER BY t.created_at,t.id) AS position
                FROM projecthub.feedback_tickets t
                JOIN projecthub.projects p ON p.id=t.project_id
                LEFT JOIN projecthub.feedback_followups f ON f.ticket_id=t.id AND f.reply_version=t.version
                WHERE ($1::uuid IS NULL OR p.owner_id=$1) AND ($2::uuid IS NULL OR t.project_id=$2)
            ), issues AS (
                SELECT (max(id::text) FILTER (WHERE position=1))::uuid AS anchor,project_id,max(name) AS project_name,
                    max(summary) FILTER (WHERE position=1) AS heading,
                    count(*) AS reports,count(*) FILTER (WHERE state<>'resolved') AS open_count,
                    count(*) FILTER (WHERE due) AS followups,
                    count(*) FILTER (WHERE created_at>=now()-interval '168 hours') AS recent,
                    count(*) FILTER (WHERE created_at>=now()-interval '336 hours'
                        AND created_at<now()-interval '168 hours') AS prior,
                    min(created_at) AS oldest,max(created_at) AS newest,summary_key
                FROM visible GROUP BY project_id,summary_key
            ), listed AS (
                SELECT * FROM issues ORDER BY recent DESC,open_count DESC,newest DESC,anchor LIMIT 21 OFFSET $3
            )
            SELECT *,true AS shown FROM listed
            UNION ALL
            (SELECT *,false FROM issues WHERE project_id IN (SELECT project_id FROM listed)
                ORDER BY newest DESC,anchor LIMIT 128)
            ORDER BY shown DESC,recent DESC,open_count DESC,newest DESC,anchor
            """,owner,project,(page-1)*20);
        List<FeedbackGroup> groups=[];
        var headings=new Dictionary<Guid,Heading>();
        List<FeedbackGroup> candidates=[];
        await using(var r=await cmd.ExecuteReaderAsync())
        {
            while(await r.ReadAsync())
            {
                var item=new FeedbackGroup(r.GetGuid(0),r.GetGuid(1),r.GetString(2),r.GetString(3),r.GetInt64(4),
                    r.GetInt64(5),r.GetInt64(6),r.GetInt64(7),r.GetInt64(8),r.GetFieldValue<DateTimeOffset>(9),
                    r.GetFieldValue<DateTimeOffset>(10));
                if(r.GetBoolean(12)) groups.Add(item); else candidates.Add(item);
                if(!headings.ContainsKey(item.GroupId)) headings.Add(item.GroupId,new Heading(r.GetString(11)));
            }
        }
        foreach(var group in groups.Take(20))
        {
            group.Suggestions=candidates.Where(c=>c.ProjectId==group.ProjectId && c.GroupId!=group.GroupId)
                .Select(c=>(Item:c,Score:headings[group.GroupId].Similarity(headings[c.GroupId])))
                .Where(x=>x.Score>=0.80).OrderByDescending(x=>x.Score).Take(2)
                .Select(x=>new RelatedReport(x.Item.GroupId,x.Item.Summary,x.Item.Reports)).ToArray();
        }
        return groups;
    }

    internal async Task<object> ListFeedbackGroupsAsync(ProjectAccess scope,int page)
    {
        if(page is <1 or >1000000) throw InvalidInput();
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        var grant=await RequireConnectorAsync(conn,tx,scope,true);
        var items=await FeedbackGroupsAsync(conn,tx,null,grant.ProjectId,page);
        CaptureMatches(Math.Min(20,items.Count));
        return new {untrustedInput=true,items=items.Take(20).ToArray(),page,hasMore=items.Count>20};
    }

    internal async Task<(List<FeedbackGroup> Groups,long TotalCount)> AdminFeedbackGroupsAsync(Guid owner,long sessionVersion,Guid? projectId,int page)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        var groups=await FeedbackGroupsAsync(conn,tx,owner,projectId,page);
        await using var count=Query(conn,tx,"""
            SELECT count(*) FROM (
                SELECT t.project_id,t.summary_key
                FROM projecthub.feedback_tickets t JOIN projecthub.projects p ON p.id=t.project_id
                WHERE p.owner_id=$1 AND ($2::uuid IS NULL OR t.project_id=$2)
                GROUP BY t.project_id,t.summary_key
            ) issues
            """,owner,projectId);
        return (groups,(long)(await count.ExecuteScalarAsync())!);
    }

    // Contact is a team acknowledgment against an exact reply.
    // It must not change the customer's version, which protects confirmation.
    internal async Task MarkFollowUpAsync(Guid owner,long sessionVersion,Guid project,Guid id,long version)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn,tx,owner,sessionVersion);
        await RecordContactAsync(conn,tx,owner,null,project,id,version);
        await tx.CommitAsync();
    }

    private async Task RecordContactAsync(NpgsqlConnection conn,NpgsqlTransaction tx,Guid owner,Guid? member,
        Guid project,Guid id,long version)
    {
        await using var gate=Query(conn,tx,"""
            SELECT (t.state='answered' AND t.version=$4) FROM projecthub.feedback_tickets t
            JOIN projecthub.projects p ON p.id=t.project_id AND p.owner_id=$1
            WHERE t.project_id=$2 AND t.id=$3 FOR UPDATE OF t
            """,owner,project,id,version);
        var eligible=await gate.ExecuteScalarAsync();
        if(eligible is null) throw UnknownResource();
        if(eligible is not true) throw VersionConflict();
        await using var cmd=Query(conn,tx,"""
            INSERT INTO projecthub.feedback_followups(ticket_id,reply_version,owner_id,member_id)
            VALUES($1,$2,$3,$4::uuid) ON CONFLICT(ticket_id,reply_version) DO NOTHING
            """,id,version,owner,member);
        if(await cmd.ExecuteNonQueryAsync()==1)
            await AuditAsync(conn,tx,member??owner,"feedback.followup",project,id,version);
    }
}
