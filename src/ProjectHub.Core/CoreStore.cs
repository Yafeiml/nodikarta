using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Npgsql;

namespace ProjectHub.Core;

public sealed record AdminIdentity(Guid Id, string Username, long SessionVersion);
public sealed record ProjectEntry(Guid ProjectId, string Name, long Version);
public sealed class ProjectRequestConflictException() : InvalidOperationException("同一请求标识已经用于其他项目名称。");

public sealed partial class CoreStore(NpgsqlDataSource db, IHttpContextAccessor? requests = null,
    IDataProtectionProvider? protection = null)
{
    private static readonly PasswordHasher<string> Hasher = new();
    private static readonly string DummyHash = Hasher.HashPassword("", Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
    // Password reset can run without the host. Never issue a recoverable key without its key ring.
    private readonly IDataProtector? connectorProtector = protection?.CreateProtector("ProjectHub.Core.ConnectorToken.v1");
    private IDataProtector ConnectorProtector => connectorProtector
        ?? throw new InvalidOperationException("Connector secrets require the host data protection provider.");

    public static bool IsValidPassword(string? password) => password is { Length: >= 12 and <= 128 };
    public static bool IsValidUsername(string? name) => IsValidName(name, 64);
    public static bool IsValidProjectName(string? name) => IsValidName(name, 120);

    internal static bool IsValidName(string? value, int maxLength) =>
        value is not null && value.Trim().Length is > 0 && value.Trim().Length <= maxLength && !value.Any(char.IsControl);

    private static byte[] TokenDigest(string token) => SHA256.HashData(Encoding.UTF8.GetBytes(token));

    private static async Task RequireOwnerSessionAsync(NpgsqlConnection conn, NpgsqlTransaction tx, Guid ownerId, long sessionVersion)
    {
        await using var cmd = new NpgsqlCommand("""
            SELECT id FROM projecthub.owner_account WHERE id = $1 AND session_version = $2 FOR SHARE
            """, conn, tx);
        cmd.Parameters.AddWithValue(ownerId);
        cmd.Parameters.AddWithValue(sessionVersion);
        if (await cmd.ExecuteScalarAsync() is null)
            throw new UnauthorizedAccessException("管理会话已失效。");
    }

    public async Task InitializeAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        // Serialize schema creation even when two fresh processes start against an empty database.
        await using var prepare = new NpgsqlCommand("""
            SELECT pg_advisory_xact_lock(1346917704, 1);
            CREATE SCHEMA IF NOT EXISTS projecthub;
            CREATE TABLE IF NOT EXISTS projecthub.schema_version(version integer PRIMARY KEY);
            """, conn, tx);
        await prepare.ExecuteNonQueryAsync();
        await using var read = new NpgsqlCommand("SELECT coalesce(max(version), 0) FROM projecthub.schema_version", conn, tx);
        var version = (int)(await read.ExecuteScalarAsync())!;
        if (version > 21)
            throw new InvalidOperationException("数据库版本高于当前 Core 支持的版本。");
        if (version == 0)
        {
            await using var migrate = new NpgsqlCommand("""
                CREATE TABLE projecthub.bootstrap (
                    singleton boolean PRIMARY KEY CHECK (singleton),
                    code_digest bytea,
                    expires_at timestamptz
                );
                INSERT INTO projecthub.bootstrap(singleton) VALUES (true);
                CREATE TABLE projecthub.owner_account (
                    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
                    id uuid NOT NULL UNIQUE,
                    username varchar(64) NOT NULL,
                    password_hash text NOT NULL,
                    session_version bigint NOT NULL DEFAULT 1
                );
                CREATE TABLE projecthub.projects (
                    id uuid PRIMARY KEY,
                    owner_id uuid NOT NULL REFERENCES projecthub.owner_account(id),
                    name varchar(120) NOT NULL,
                    version bigint NOT NULL DEFAULT 1,
                    request_id uuid NOT NULL,
                    created_at timestamptz NOT NULL DEFAULT now(),
                    UNIQUE (owner_id, request_id)
                );
                CREATE TABLE projecthub.audit_log (
                    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
                    actor_id uuid,
                    action text NOT NULL,
                    project_id uuid
                );
                INSERT INTO projecthub.schema_version(version) VALUES (1);
                """, conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 2)
        {
            await using var migrate = new NpgsqlCommand("ALTER TABLE projecthub.audit_log ADD COLUMN device_id uuid;", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 3)
        {
            await using var migrate = new NpgsqlCommand(CollaborationSchemaSql +
                "INSERT INTO projecthub.schema_version(version) VALUES (3);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 5)
        {
            await using var migrate = new NpgsqlCommand(AssetSchemaSql +
                "INSERT INTO projecthub.schema_version(version) VALUES (5);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 6)
        {
            await using var migrate = new NpgsqlCommand(KnowledgeAssetSchemaSql +
                "INSERT INTO projecthub.schema_version(version) VALUES (6);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 7)
        {
            await using var migrate = new NpgsqlCommand(KnowledgeValiditySchemaSql +
                "INSERT INTO projecthub.schema_version(version) VALUES (7);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 9)
        {
            await using var migrate = new NpgsqlCommand(ActivitySchemaSql +
                "INSERT INTO projecthub.schema_version(version) VALUES (9);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 10)
        {
            await using var migrate = new NpgsqlCommand("""
                CREATE TABLE projecthub.login_challenges (
                    id uuid PRIMARY KEY, browser_id uuid NOT NULL, answer_digest bytea NOT NULL,
                    expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes'
                );
                CREATE INDEX login_challenge_expiry ON projecthub.login_challenges(expires_at);
                INSERT INTO projecthub.schema_version(version) VALUES (10);
                """, conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 11)
        {
            await using var migrate = new NpgsqlCommand(ConnectorSchema + KnowledgeSearchSchema +
                ConnectorKnowledgeSchema + MemoryCheckSchema +
                "INSERT INTO projecthub.schema_version(version) VALUES (11);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 12)
        {
            await using var migrate = new NpgsqlCommand(HandoffSchema + ProposalSchema + SemanticSchema + ReviewJobSchema +
                "INSERT INTO projecthub.schema_version(version) VALUES (12);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 13)
        {
            await using var migrate = new NpgsqlCommand(ProjectKeysSchema +
                "INSERT INTO projecthub.schema_version(version) VALUES (13);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 14)
        {
            await using var migrate = new NpgsqlCommand("""
                ALTER TABLE projecthub.connectors ADD COLUMN audience text NOT NULL DEFAULT 'internal'
                    CHECK (audience IN ('internal','published','support')),
                    ADD CONSTRAINT restricted_keys_are_read_only CHECK (audience='internal' OR access_mode='readOnly');
                """ + TeamSchema + PublicationSchema + FeedbackSchema + ApiCatalogSchema +
                "INSERT INTO projecthub.schema_version(version) VALUES (14);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 15)
        {
            await using var migrate = new NpgsqlCommand(GroupsSchema + FeedbackNextSchema +
                "INSERT INTO projecthub.schema_version(version) VALUES (15);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 16)
        {
            await using var migrate = new NpgsqlCommand(TrustedFeedbackSchema + DelegationSchema +
                "INSERT INTO projecthub.schema_version(version) VALUES (16);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 17)
        {
            await using var migrate = new NpgsqlCommand("""
                ALTER TABLE projecthub.connector_keys ADD COLUMN IF NOT EXISTS protected_token text;
                INSERT INTO projecthub.schema_version(version) VALUES (17);
                """, conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 18)
        {
            await using var migrate = new NpgsqlCommand("""
                ALTER TABLE projecthub.projects
                    ADD COLUMN IF NOT EXISTS api_approval text NOT NULL DEFAULT 'manual' CHECK (api_approval IN ('manual','auto')),
                    ADD COLUMN IF NOT EXISTS publication_approval text NOT NULL DEFAULT 'manual' CHECK (publication_approval IN ('manual','auto'));
                INSERT INTO projecthub.schema_version(version) VALUES (18);
                """, conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 19)
        {
            await using var migrate = new NpgsqlCommand("""
                DROP INDEX IF EXISTS projecthub.publication_live;
                CREATE UNIQUE INDEX publication_live ON projecthub.publication_drafts(project_id,item_id,lower(btrim(title)))
                    WHERE state='live';
                INSERT INTO projecthub.schema_version(version) VALUES (19);
                """, conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 20)
        {
            await using var migrate = new NpgsqlCommand("""
                ALTER TABLE projecthub.publication_drafts
                    ADD COLUMN IF NOT EXISTS similar_questions text[] NOT NULL DEFAULT '{}';
                INSERT INTO projecthub.schema_version(version) VALUES (20);
                """, conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        if (version < 21)
        {
            await using var migrate = new NpgsqlCommand(EmbeddingSettingsSchema +
                "INSERT INTO projecthub.schema_version(version) VALUES (21);", conn, tx);
            await migrate.ExecuteNonQueryAsync();
        }
        // Preserve attribution for older imports without requiring any client tables on a fresh install.
        await using var sources = new NpgsqlCommand("""
            DO $sources$
            BEGIN
                IF to_regclass('projecthub.historical_sources') IS NULL THEN
                    CREATE TABLE projecthub.historical_sources (
                        id uuid PRIMARY KEY, owner_id uuid NOT NULL, label text NOT NULL, replaces_device_id uuid UNIQUE
                    );
                    IF to_regclass('projecthub.devices') IS NOT NULL THEN
                        INSERT INTO projecthub.historical_sources(id,owner_id,label,replaces_device_id)
                        SELECT id,owner_id,label,(to_jsonb(d)->>'replaces_device_id')::uuid FROM projecthub.devices d;
                    END IF;
                END IF;
            END
            $sources$;
            """, conn, tx);
        await sources.ExecuteNonQueryAsync();
        await tx.CommitAsync();
    }

    public async Task<(string Code, DateTimeOffset ExpiresAt)?> IssueSetupCodeAsync()
    {
        var code = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        // Check ownership in a fresh snapshot after any concurrent installation has committed.
        await using var gate = new NpgsqlCommand("SELECT singleton FROM projecthub.bootstrap FOR UPDATE", conn, tx);
        await gate.ExecuteScalarAsync();
        await using var issue = new NpgsqlCommand("""
            UPDATE projecthub.bootstrap SET code_digest = $1, expires_at = clock_timestamp() + interval '30 minutes'
            WHERE NOT EXISTS (SELECT 1 FROM projecthub.owner_account) RETURNING expires_at
            """, conn, tx);
        issue.Parameters.AddWithValue(SHA256.HashData(Encoding.UTF8.GetBytes(code)));
        var result = await issue.ExecuteScalarAsync();
        await tx.CommitAsync();
        return result is DateTime expiry ? (code, new DateTimeOffset(expiry)) : null;
    }

    public async Task<bool> IsInstalledAsync()
    {
        await using var cmd = db.CreateCommand("SELECT EXISTS(SELECT 1 FROM projecthub.owner_account)");
        return (bool)(await cmd.ExecuteScalarAsync())!;
    }

    public async Task<bool> SetupAsync(string code, string username, string password)
    {
        if (!IsValidUsername(username) || !IsValidPassword(password) || code?.Trim().Length != 32)
            return false;
        username = username.Trim();
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await using var claim = new NpgsqlCommand("""
            UPDATE projecthub.bootstrap SET code_digest = NULL, expires_at = NULL
            WHERE code_digest = $1 AND expires_at > clock_timestamp()
            """, conn, tx);
        claim.Parameters.AddWithValue(SHA256.HashData(Encoding.UTF8.GetBytes(code.Trim().ToUpperInvariant())));
        if (await claim.ExecuteNonQueryAsync() != 1)
            return false;
        var ownerId = Guid.NewGuid();
        await using var create = new NpgsqlCommand("""
            INSERT INTO projecthub.owner_account(id, username, password_hash) VALUES ($1, $2, $3)
            """, conn, tx);
        create.Parameters.AddWithValue(ownerId);
        create.Parameters.AddWithValue(username);
        create.Parameters.AddWithValue(Hasher.HashPassword(username, password));
        await create.ExecuteNonQueryAsync();
        await AuditAsync(conn, tx, ownerId, "owner.created");
        await tx.CommitAsync();
        return true;
    }

    public async Task<AdminIdentity?> LoginAsync(string username, string password)
    {
        if (!IsValidUsername(username) || !IsValidPassword(password))
            return null;
        username = username.Trim();
        AdminIdentity? owner = null;
        var hash = DummyHash;
        await using (var find = db.CreateCommand("""
            SELECT id, username, session_version, password_hash FROM projecthub.owner_account WHERE username = $1
            """))
        {
            find.Parameters.AddWithValue(username);
            await using var reader = await find.ExecuteReaderAsync();
            if (await reader.ReadAsync())
            {
                owner = new(reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2));
                hash = reader.GetString(3);
            }
        }
        if (Hasher.VerifyHashedPassword(username, hash, password) == PasswordVerificationResult.Failed || owner is null)
            return null;
        await using var login = db.CreateCommand("""
            INSERT INTO projecthub.audit_log(actor_id, action)
            SELECT id, 'owner.login' FROM projecthub.owner_account WHERE id = $1 AND session_version = $2
            """);
        login.Parameters.AddWithValue(owner.Id);
        login.Parameters.AddWithValue(owner.SessionVersion);
        return await login.ExecuteNonQueryAsync() == 1 ? owner : null;
    }

    public async Task<bool> SessionValidAsync(Guid ownerId, long sessionVersion)
    {
        await using var cmd = db.CreateCommand("""
            SELECT EXISTS(SELECT 1 FROM projecthub.owner_account WHERE id = $1 AND session_version = $2)
            """);
        cmd.Parameters.AddWithValue(ownerId);
        cmd.Parameters.AddWithValue(sessionVersion);
        return (bool)(await cmd.ExecuteScalarAsync())!;
    }

    public async Task<bool> ResetPasswordAsync(string newPassword)
    {
        if (!IsValidPassword(newPassword))
            return false;
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await using var reset = new NpgsqlCommand("""
            UPDATE projecthub.owner_account SET password_hash = $1, session_version = session_version + 1 RETURNING id
            """, conn, tx);
        reset.Parameters.AddWithValue(Hasher.HashPassword("", newPassword));
        if (await reset.ExecuteScalarAsync() is not Guid ownerId)
            return false;
        await AuditAsync(conn, tx, ownerId, "owner.password_reset");
        await tx.CommitAsync();
        return true;
    }

    public async Task<bool> ChangePasswordAsync(Guid ownerId, long sessionVersion, string current, string replacement)
    {
        if (!IsValidPassword(current) || !IsValidPassword(replacement) || current == replacement)
            return false;
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await using var find = new NpgsqlCommand("""
            SELECT password_hash FROM projecthub.owner_account WHERE id = $1 AND session_version = $2 FOR UPDATE
            """, conn, tx);
        find.Parameters.AddWithValue(ownerId);
        find.Parameters.AddWithValue(sessionVersion);
        if (await find.ExecuteScalarAsync() is not string hash ||
            Hasher.VerifyHashedPassword("", hash, current) == PasswordVerificationResult.Failed)
            return false;
        await using var update = new NpgsqlCommand("""
            UPDATE projecthub.owner_account SET password_hash = $1, session_version = session_version + 1 WHERE id = $2
            """, conn, tx);
        update.Parameters.AddWithValue(Hasher.HashPassword("", replacement));
        update.Parameters.AddWithValue(ownerId);
        await update.ExecuteNonQueryAsync();
        await AuditAsync(conn, tx, ownerId, "owner.password_changed");
        await tx.CommitAsync();
        return true;
    }

    public async Task<IReadOnlyList<ProjectEntry>> ListProjectsAsync(Guid ownerId)
    {
        await using var cmd = db.CreateCommand("""
            SELECT id, name, version FROM projecthub.projects WHERE owner_id = $1 ORDER BY created_at DESC, id
            """);
        cmd.Parameters.AddWithValue(ownerId);
        await using var reader = await cmd.ExecuteReaderAsync();
        var projects = new List<ProjectEntry>();
        while (await reader.ReadAsync())
            projects.Add(new(reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2)));
        return projects;
    }

    public async Task<ProjectEntry> CreateProjectAsync(Guid ownerId, long sessionVersion, string name, Guid requestId)
    {
        if (!IsValidProjectName(name) || requestId == Guid.Empty)
            throw new ArgumentException("项目名称或请求标识无效。");
        name = name.Trim();
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await RequireOwnerSessionAsync(conn, tx, ownerId, sessionVersion);
        var projectId = Guid.NewGuid();
        await using var insert = new NpgsqlCommand("""
            INSERT INTO projecthub.projects(id, owner_id, name, request_id) VALUES ($1, $2, $3, $4)
            ON CONFLICT (owner_id, request_id) DO NOTHING
            """, conn, tx);
        insert.Parameters.AddWithValue(projectId);
        insert.Parameters.AddWithValue(ownerId);
        insert.Parameters.AddWithValue(name);
        insert.Parameters.AddWithValue(requestId);
        if (await insert.ExecuteNonQueryAsync() == 1)
        {
            await AuditAsync(conn, tx, ownerId, "project.created", projectId);
            await tx.CommitAsync();
            return new(projectId, name, 1);
        }
        await using var replay = new NpgsqlCommand("""
            SELECT id, name, version FROM projecthub.projects WHERE owner_id = $1 AND request_id = $2
            """, conn, tx);
        replay.Parameters.AddWithValue(ownerId);
        replay.Parameters.AddWithValue(requestId);
        await using var reader = await replay.ExecuteReaderAsync();
        if (!await reader.ReadAsync())
            throw new InvalidOperationException("无法找到创建项目的原始请求记录。");
        if (reader.GetString(1) != name)
            throw new ProjectRequestConflictException();
        return new(reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2));
    }

}
