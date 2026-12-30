using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>
/// What an administrator may do to others: nothing to an account or a level above their own,
/// nothing that hands out a permission they lack, nothing that removes the last super
/// administrator. Rights are read from the database, since a token can be 15 minutes old.
/// Every change and every refusal goes to the audit log.
/// </summary>
public sealed class AdminGuard(
    AppDbContext db, PermissionService permissions, IHttpContextAccessor http, ILoggerFactory loggers)
{
    /// <summary>Log category, kept at Information whatever the default level is.</summary>
    public const string AuditCategory = "Noise2Quite.Audit";

    private const string AboveYou    = "This account or level is above yours.";
    private const string NotYours    = "You cannot give a permission that you do not have.";
    private const string LastOne     = "This is the last active super administrator.";
    private const string LevelLocked = "The super administrator level keeps its permissions and its rank.";

    private readonly ILogger _audit = loggers.CreateLogger(AuditCategory);

    private sealed record Actor(string Id, int Rank, IReadOnlySet<string> Permissions);
    private Actor? _actor;

    /// <summary>
    /// False when the rights in the token are no longer those of the account. The answer is then
    /// 401, on which the browser asks for a new token and tries again.
    /// </summary>
    public async Task<bool> TokenIsCurrentAsync()
        => (await ActorAsync()).Permissions.IsSupersetOf(
            http.HttpContext!.User.FindAll("permission").Select(c => c.Value));

    // ── Checks: null when allowed ─────────────────────────────────────────────

    /// <summary>Any change to this account.</summary>
    public async Task<IResult?> ActOnAsync(AppUser target, string action)
        => await RankAsync(target.AccessLevelId) > (await ActorAsync()).Rank ? Refuse(action, target.Id, AboveYou) : null;

    /// <summary>Taking control of this account, which may hold more permissions than its level.</summary>
    public async Task<IResult?> TakeOverAsync(AppUser target, string action)
    {
        if (await ActOnAsync(target, action) is { } refused) return refused;
        var held = await permissions.GetHeldPermissionsAsync(target.Id);   // those it waits for too
        return (await ActorAsync()).Permissions.IsSupersetOf(held) ? null : Refuse(action, target.Id, NotYours);
    }

    /// <summary>Moving an account to this level.</summary>
    public async Task<IResult?> AssignAsync(AppUser target, AccessLevel level, string action)
    {
        if (await ActOnAsync(target, action) is { } refused) return refused;
        if (level.SortOrder > (await ActorAsync()).Rank) return Refuse(action, target.Id, AboveYou);

        var given = await db.AccessLevelPermissions
            .Where(p => p.AccessLevelId == level.Id).Select(p => p.PermissionId).ToListAsync();
        if (await GiveAsync(given, target.Id, action) is { } lacking) return lacking;
        return level.Id == AccessLevel.SuperAdminId ? null : await KeepASuperAdminAsync(target, action);
    }

    /// <summary>Handing out these permissions.</summary>
    public async Task<IResult?> GiveAsync(IEnumerable<int> permissionIds, string target, string action)
    {
        var ids   = permissionIds.ToList();
        var codes = await db.Permissions.Where(p => ids.Contains(p.Id)).Select(p => p.Code).ToListAsync();
        return (await ActorAsync()).Permissions.IsSupersetOf(codes) ? null : Refuse(action, target, NotYours);
    }

    /// <summary>Disabling, demoting, deleting or restricting this account.</summary>
    public async Task<IResult?> KeepASuperAdminAsync(AppUser target, string action)
    {
        if (target.AccessLevelId != AccessLevel.SuperAdminId || target.AccountStatus != AccountStatus.Active) return null;
        var another = await db.Users.AnyAsync(u =>
            u.Id != target.Id && u.AccessLevelId == AccessLevel.SuperAdminId && u.AccountStatus == AccountStatus.Active);
        return another ? null : Refuse(action, target.Id, LastOne, StatusCodes.Status409Conflict);
    }

    /// <summary>Creating or changing a level that has, or will have, this rank.</summary>
    public async Task<IResult?> EditLevelAsync(int rank, string target, string action)
        => rank > (await ActorAsync()).Rank ? Refuse(action, target, AboveYou) : null;

    /// <summary>Taking a permission or the rank away from a level.</summary>
    public IResult? KeepSuperAdminLevel(int levelId, string action)
        => levelId == AccessLevel.SuperAdminId ? Refuse(action, $"level {levelId}", LevelLocked, StatusCodes.Status409Conflict) : null;

    // ── Audit ─────────────────────────────────────────────────────────────────

    /// <summary>Records a change that has been made.</summary>
    public void Done(string action, string target, string detail = "")
        => _audit.LogInformation("[Audit] {Actor} {Action} on {Target} {Detail}", ActorId, action, target, detail);

    private IResult Refuse(string action, string target, string reason, int status = StatusCodes.Status403Forbidden)
    {
        _audit.LogWarning("[Audit] REFUSED {Actor} {Action} on {Target}: {Reason}", ActorId, action, target, reason);
        return Results.Json(new { error = reason }, statusCode: status);
    }

    // ── Actor ─────────────────────────────────────────────────────────────────

    public string? ActorId
        => http.HttpContext?.User.FindFirstValue(ClaimTypes.NameIdentifier) ?? http.HttpContext?.User.FindFirstValue("sub");

    private Task<int> RankAsync(int levelId)
        => db.AccessLevels.Where(l => l.Id == levelId).Select(l => l.SortOrder).SingleAsync();

    private async Task<Actor> ActorAsync()
    {
        if (_actor is not null) return _actor;
        var user = await db.Users.AsNoTracking()
            .FirstOrDefaultAsync(u => u.Id == ActorId && u.AccountStatus == AccountStatus.Active);

        // Account deleted or disabled since the token was issued: below everybody.
        return _actor = user is null
            ? new Actor(string.Empty, int.MinValue, new HashSet<string>())
            : new Actor(user.Id, await RankAsync(user.AccessLevelId),
                (await permissions.GetEffectivePermissionsAsync(user.Id)).ToHashSet());
    }
}
