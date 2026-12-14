using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using Npgsql;
using Microsoft.AspNetCore.Http.Features;

namespace ProjectHub.Core;

internal static class LauncherPackage
{
    internal static readonly string FileName = $"nodicarta-{RemoteMemory.CoreVersion}.tgz";
    private static readonly string DirectoryPath = Path.Combine(AppContext.BaseDirectory, "launcher-dist");
    private static readonly string PackagePath = Path.Combine(DirectoryPath, FileName);
    internal sealed record Digest(long Length, DateTime LastWriteTimeUtc, string Sha256);
    private static readonly Lock Gate = new();
    private static Digest? cached;

    internal static bool Available => Inspect() is not null;

    private static FileInfo? Inspect()
    {
        var directory = new DirectoryInfo(DirectoryPath);
        var file = new FileInfo(PackagePath);
        return directory.Exists && directory.LinkTarget is null &&
            (directory.Attributes & FileAttributes.ReparsePoint) == 0 &&
            file.Exists && file.LinkTarget is null &&
            (file.Attributes & (FileAttributes.Directory | FileAttributes.Device | FileAttributes.ReparsePoint)) == 0 &&
            file.Length is >= 1 and <= 10_485_760 ? file : null;
    }

    // Serve the checked handle, so a later rename cannot redirect the download.
    internal static FileStream? Open()
    {
        if (!Available) return null;
        FileStream stream;
        try
        {
            stream = File.Open(PackagePath, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
        }
        catch (IOException ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return null;
        }
        try
        {
            if (stream.CanSeek && Inspect() is { } file && stream.Length == file.Length &&
                File.GetLastWriteTimeUtc(stream.SafeFileHandle) == file.LastWriteTimeUtc) return stream;
            stream.Dispose();
            return null;
        }
        catch
        {
            stream.Dispose();
            throw;
        }
    }

    internal static Digest? GetDigest()
    {
        lock (Gate)
        {
            var file = Inspect();
            if (file is null) return cached = null;
            if (cached is not null && cached.Length == file.Length && cached.LastWriteTimeUtc == file.LastWriteTimeUtc)
                return cached;
            using var stream = Open();
            if (stream is null) return cached = null;
            return cached = new(stream.Length, File.GetLastWriteTimeUtc(stream.SafeFileHandle),
                Convert.ToHexStringLower(SHA256.HashData(stream)));
        }
    }
}

internal static class LauncherAccess
{
    internal static void MapLauncherAccess(this WebApplication app)
    {
        app.MapGet("/launcher/release", (HttpContext context) =>
        {
            if (context.Request.Headers.ContainsKey("Origin")) return Results.StatusCode(403);
            var version = RemoteMemory.CoreVersion;
            var fileName = LauncherPackage.FileName;
            return LauncherPackage.GetDigest() is { } digest
                ? Results.Json(new { version, fileName, sha256 = digest.Sha256, size = digest.Length, available = true })
                : Results.Json(new { version, fileName, available = false });
        }).AllowAnonymous();

        app.MapGet("/launcher/package", (HttpContext context) =>
        {
            if (context.Request.Headers.ContainsKey("Origin")) return Results.StatusCode(403);
            if (LauncherPackage.Open() is not { } stream) return Results.NotFound();
            context.Response.Headers.ContentDisposition = $"attachment; filename=\"{LauncherPackage.FileName}\"";
            return Results.File(stream, "application/gzip");
        }).AllowAnonymous();

        app.MapPost("/launcher/{operation}", async (HttpContext context, string operation, CoreStore store) =>
        {
            var request=context.Request;
            if (request.Headers.ContainsKey("Origin")) return Results.StatusCode(403);
            if (operation is not ("login" or "projects" or "bind" or "unbind" or "logout")) return Results.NotFound();
            if (request.Headers.Authorization.Count!=1 ||
                !AuthenticationHeaderValue.TryParse(request.Headers.Authorization,out var auth) ||
                !auth.Scheme.Equals("Bearer",StringComparison.OrdinalIgnoreCase) || auth.Parameter is not string secret)
                return Results.Unauthorized();
            if (!request.HasJsonContentType() || request.ContentLength>4096) return Results.BadRequest();
            if(context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly:false } size)
                size.MaxRequestBodySize=4096;
            try
            {
                using var doc=await JsonDocument.ParseAsync(request.Body,cancellationToken:context.RequestAborted);
                if (doc.RootElement.ValueKind!=JsonValueKind.Object) return Results.BadRequest();
                Guid? project=null,binding=null;
                foreach(var field in doc.RootElement.EnumerateObject())
                {
                    if(field.Value.ValueKind!=JsonValueKind.String || !field.Value.TryGetGuid(out var id) || id==Guid.Empty)
                        return Results.BadRequest();
                    if(field.Name=="projectId" && !project.HasValue) project=id;
                    else if(field.Name=="bindingId" && !binding.HasValue) binding=id;
                    else return Results.BadRequest();
                }
                if (project.HasValue!=(operation=="bind") || binding.HasValue!=(operation is "bind" or "unbind"))
                    return Results.BadRequest();
                return Results.Json(await store.ProvisionLauncherAsync(operation,secret,project,binding));
            }
            catch (MemoryApiError error) { return Results.Json(new {error=error.Code},statusCode:error.Status); }
            catch (JsonException) { return Results.BadRequest(); }
            catch (BadHttpRequestException ex) { return Results.StatusCode(ex.StatusCode); }
        });
    }
}

public sealed partial class CoreStore
{
    private static MemoryApiError InvalidLauncherLogin() => new(401,"unauthenticated","Sign in again.");

    // A login can list grants and request directory credentials. The MCP endpoint
    // accepts neither a launcher login nor a directory credential for another project.
    internal async Task<object> ProvisionLauncherAsync(string operation,string secret,Guid? project,Guid? binding)
    {
        await using var conn=await db.OpenConnectionAsync();
        await using var tx=await conn.BeginTransactionAsync();
        Guid key,login;
        string? loginToken=null;
        if(operation=="login")
        {
            key=(await KeyAsync(conn,tx,secret) ?? throw InvalidLauncherLogin()).Id;
            login=Guid.NewGuid();
            loginToken=NewSecret("ncl_");
            await using var create=Query(conn,tx,"""
                INSERT INTO projecthub.launcher_logins(id,key_id,token_digest) VALUES($1,$2,$3)
                """,login,key,TokenDigest(loginToken));
            await create.ExecuteNonQueryAsync();
        }
        else
        {
            if(!ValidToken(secret,"ncl_")) throw InvalidLauncherLogin();
            await using var gate=Query(conn,tx,"""
                SELECT k.id FROM projecthub.connector_keys k JOIN projecthub.launcher_logins l ON l.key_id=k.id
                WHERE l.token_digest=$1 AND k.revoked_at IS NULL FOR SHARE OF k
                """,TokenDigest(secret));
            key=await gate.ExecuteScalarAsync() is Guid keyId ? keyId : throw InvalidLauncherLogin();
            await using var lookup=Query(conn,tx,"""
                SELECT id FROM projecthub.launcher_logins WHERE key_id=$1 AND token_digest=$2 FOR UPDATE
                """,key,TokenDigest(secret));
            login=await lookup.ExecuteScalarAsync() is Guid id ? id : throw InvalidLauncherLogin();
        }

        object response;
        if(operation=="logout")
        {
            await using var logout=Query(conn,tx,"DELETE FROM projecthub.launcher_logins WHERE id=$1",login);
            await logout.ExecuteNonQueryAsync();
            response=new {ok=true};
        }
        else if(operation=="unbind")
        {
            await using var unbind=Query(conn,tx,"""
                DELETE FROM projecthub.launcher_bindings WHERE login_id=$1 AND binding_id=$2
                """,login,binding);
            await unbind.ExecuteNonQueryAsync();
            response=new {ok=true};
        }
        else
        {
            var grants=await ActiveGrantsAsync(conn,tx,key);
            if(grants.Count==0) throw InvalidLauncherLogin();
            if(operation=="bind")
            {
                var grant=grants.SingleOrDefault(g=>g.ProjectId==project)
                    ?? throw new MemoryApiError(403,"forbidden","Project not authorized.");
                var token=NewSecret("ncm_");
                await using var add=Query(conn,tx,"""
                    INSERT INTO projecthub.launcher_bindings(login_id,binding_id,connector_id,token_digest)
                    VALUES($1,$2,$3,$4) ON CONFLICT(login_id,binding_id) DO NOTHING
                    """,login,binding,grant.ConnectorId,TokenDigest(token));
                if(await add.ExecuteNonQueryAsync()!=1)
                    throw new MemoryApiError(409,"binding_conflict","Choose a new binding ID.");
                response=grant.Audience=="internal"
                    ? new {token,grant.ProjectId,name=grant.ProjectName,grant.AccessMode}
                    : new {token,grant.ProjectId,name=grant.ProjectName,grant.AccessMode,grant.Audience};
            }
            else
            {
                var items=grants.Select(g=>g.ProjectInfo()).ToArray();
                // This is the stable parent key shown in the console. Neither a
                // per-project grant nor a local launcher ID identifies the key.
                var keyName=grants[0].Name;
                response=loginToken==null
                    ? new {keyId=key,keyName,items}
                    : new {keyId=key,keyName,loginToken,items};
            }
        }
        await tx.CommitAsync();
        return response;
    }
}
