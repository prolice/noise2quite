using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>
/// Refuses an access token as soon as its account is disabled or deleted, or its password changed:
/// a token carries the mark of the security stamp it was given under. A token that carries a permission
/// taken away since, from the account or from its level, is refused too: the browser asks for a new one
/// with its refresh token, and nobody is signed out.
/// </summary>
public sealed class SessionCheck(IServiceScopeFactory scopes, IMemoryCache cache)
{
    public const string ClaimType = "session_mark";

    /// <summary>How long a change made without <see cref="Forget"/> can go unseen.</summary>
    private static readonly TimeSpan Kept = TimeSpan.FromSeconds(30);

    /// <summary>A digest: the stamp itself does not leave the server.</summary>
    public static string MarkOf(AppUser user) => MarkOf(user.SecurityStamp);

    private static string MarkOf(string? stamp)
        => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(stamp ?? string.Empty)).AsSpan(0, 12));

    public void Forget(string userId) => cache.Remove(Key(userId));

    public async Task ValidateAsync(TokenValidatedContext context)
    {
        var id   = context.Principal?.FindFirstValue(ClaimTypes.NameIdentifier) ?? context.Principal?.FindFirstValue("sub");
        var mark = context.Principal?.FindFirstValue(ClaimType);
        if (id is null || mark is null || await CurrentAsync(id) is not { } now || mark != now.Mark)
            context.Fail("This session has ended.");
        else if (!now.Permissions.IsSupersetOf(context.Principal!.FindAll("permission").Select(c => c.Value)))
            context.Fail("A permission was withdrawn.");
    }

    private sealed record Current(string Mark, IReadOnlySet<string> Permissions);

    /// <summary>Null when the account may not be used.</summary>
    private Task<Current?> CurrentAsync(string id) => cache.GetOrCreateAsync(Key(id), async entry =>
    {
        entry.AbsoluteExpirationRelativeToNow = Kept;
        await using var scope = scopes.CreateAsyncScope();
        var user = await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users
            .Where(u => u.Id == id && u.AccountStatus == AccountStatus.Active)
            .Select(u => new { u.SecurityStamp }).FirstOrDefaultAsync();
        return user is null ? null : new Current(MarkOf(user.SecurityStamp),
            (await scope.ServiceProvider.GetRequiredService<PermissionService>().GetEffectivePermissionsAsync(id)).ToHashSet());
    });

    private static string Key(string id) => $"session:{id}";
}

/// <summary>Once a day, and at startup: deletes the refresh tokens and sign-in codes that have expired.</summary>
public sealed class SessionCleanupService(IServiceScopeFactory scopes, ILogger<SessionCleanupService> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var day = new PeriodicTimer(TimeSpan.FromDays(1));
        do
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var gone = await PurgeAsync(scope.ServiceProvider.GetRequiredService<AppDbContext>(), DateTimeOffset.UtcNow, stoppingToken);
                if (gone > 0) log.LogInformation("[Token] {Count} expired tokens and codes deleted", gone);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                log.LogWarning(ex, "[Token] Expired tokens not deleted, next try tomorrow");
            }
        }
        while (await day.WaitForNextTickAsync(stoppingToken));
    }

    /// <summary>A revoked token stays until it expires: its reuse tells that it was stolen.</summary>
    /// <remarks>In SQL: EF does not translate the comparison of dates stored as text (all in UTC, same format).</remarks>
    public static async Task<int> PurgeAsync(AppDbContext db, DateTimeOffset now, CancellationToken ct = default)
        => await db.Database.ExecuteSqlAsync($"DELETE FROM RefreshTokens WHERE ExpiresAt < {now}", ct)
         + await db.Database.ExecuteSqlAsync($"DELETE FROM ExternalAuthCodes WHERE ExpiresAt < {now}", ct);
}
