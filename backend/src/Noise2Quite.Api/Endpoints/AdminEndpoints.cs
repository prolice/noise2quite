using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Admin endpoints – manage users, access levels, and permissions.
/// All require the Feature.ViewAdminPanel permission.
/// </summary>
public static class AdminEndpoints
{
    public static IEndpointRouteBuilder MapAdminEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/admin")
                       .WithTags("Admin")
                       .RequireAuthorization("AdminPanel")
                       .AddEndpointFilter(async (context, next) =>
                           await context.HttpContext.RequestServices.GetRequiredService<AdminGuard>().TokenIsCurrentAsync()
                               ? await next(context)
                               : Results.Unauthorized());

        // ── Users ─────────────────────────────────────────────────────────────
        group.MapGet("users",                         ListUsers).WithName("AdminListUsers")
             .RequireAuthorization("ManageUsers");
        group.MapGet("users/{id}",                    GetUser).WithName("AdminGetUser")
             .RequireAuthorization("ManageUsers");
        group.MapPut("users/{id}/access-level",       SetAccessLevel).WithName("AdminSetAccessLevel")
             .RequireAuthorization("ManageUsers");
        group.MapPut("users/{id}/status",             SetStatus).WithName("AdminSetStatus")
             .RequireAuthorization("ManageUsers");
        group.MapGet("users/{id}/permissions",        GetUserOverrides).WithName("AdminGetUserPermOverrides")
             .RequireAuthorization("ManageUsers");
        group.MapPost("users/{id}/permissions",       SetPermissionOverride).WithName("AdminSetPermOverride")
             .RequireAuthorization("ManagePermissions");
        group.MapDelete("users/{id}/permissions/{pid}", RemovePermissionOverride).WithName("AdminRemovePermOverride")
             .RequireAuthorization("ManagePermissions");
        group.MapPost("users/{id}/reset-password",    TriggerPasswordReset).WithName("AdminResetPassword")
             .RequireAuthorization("ManageUsers");
        group.MapDelete("users/{id}/two-factor",      ResetTwoFactor).WithName("AdminResetTwoFactor")
             .RequireAuthorization("ManageUsers");
        group.MapDelete("users/{id}",                 DeleteUser).WithName("AdminDeleteUser")
             .RequireAuthorization("ManageUsers");

        // ── Access levels ─────────────────────────────────────────────────────
        group.MapGet("access-levels",                             ListAccessLevels).WithName("AdminListAccessLevels");
        group.MapPost("access-levels",                            CreateAccessLevel).WithName("AdminCreateAccessLevel")
             .RequireAuthorization("ManageRoles");
        group.MapPut("access-levels/{id}",                        UpdateAccessLevel).WithName("AdminUpdateAccessLevel")
             .RequireAuthorization("ManageRoles");
        group.MapPost("access-levels/{id}/permissions/{pid}",     AddAccessLevelPermission).WithName("AdminAddAccessLevelPermission")
             .RequireAuthorization("ManageRoles");
        group.MapDelete("access-levels/{id}/permissions/{pid}",   RemoveAccessLevelPermission).WithName("AdminRemoveAccessLevelPermission")
             .RequireAuthorization("ManageRoles");

        // ── Permissions catalog ───────────────────────────────────────────────
        group.MapGet("permissions",                   ListPermissions).WithName("AdminListPermissions");

        // ── Settings ──────────────────────────────────────────────────────────
        group.MapGet("private-points", (PointsDataService points) => Results.Ok(new PrivatePointsLimit(points.MaxPerUser)))
             .WithName("AdminGetPrivatePointsLimit");
        group.MapPut("private-points", SetPrivatePointsLimit).WithName("AdminSetPrivatePointsLimit")
             .RequireAuthorization(Policies.ManagePublicVnp);

        return app;
    }

    /// <summary>How many private noise points one person may have.</summary>
    public sealed record PrivatePointsLimit(int MaxPerUser);

    private static IResult SetPrivatePointsLimit(PrivatePointsLimit limit, PointsDataService points, AdminGuard guard)
    {
        if (limit.MaxPerUser is < 0 or > PointsDataService.HighestMaxPerUser)
            return Results.BadRequest(new { error = $"Give a number from 0 to {PointsDataService.HighestMaxPerUser}." });
        var previous = points.MaxPerUser;
        points.MaxPerUser = limit.MaxPerUser;
        guard.Done("SetPrivatePointsLimit", "settings", $"{previous} -> {limit.MaxPerUser}");
        return Results.NoContent();
    }

    // ── Users ─────────────────────────────────────────────────────────────────

    private static async Task<IResult> ListUsers(
        [AsParameters] AdminUserQuery query,
        AppDbContext db,
        UserManager<AppUser> userManager)
    {
        var q = db.Users.Include(u => u.AccessLevel).AsNoTracking().AsQueryable();

        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var s = query.Search.ToLowerInvariant();
            q = q.Where(u =>
                (u.UserName != null && u.UserName.ToLower().Contains(s)) ||
                (u.Email != null && u.Email.ToLower().Contains(s)) ||
                (u.DisplayName != null && u.DisplayName.ToLower().Contains(s)));
        }

        if (query.AccessLevelId.HasValue)
            q = q.Where(u => u.AccessLevelId == query.AccessLevelId.Value);

        if (!string.IsNullOrWhiteSpace(query.Status) && Enum.TryParse<AccountStatus>(query.Status, true, out var status))
            q = q.Where(u => u.AccountStatus == status);

        var page     = Math.Max(1, query.Page);
        var pageSize = Math.Clamp(query.PageSize, 1, 100);

        // Get total via SQL COUNT(*) — doesn't trigger the DateTimeOffset
        // ordering issue and stays cheap as the user table grows.
        var totalCount = await q.CountAsync();

        // SQLite cannot ORDER BY DateTimeOffset directly (see
        // SqliteDateTimeOffsetOrderingTests) so we must materialise then sort
        // in memory. To keep this safe as the table grows, cap the working set
        // size — if more than MaxMaterialiseForSort rows match, the caller must
        // refine the filter. The cap is high enough to be invisible until the
        // F1 plan is well outside its scale envelope.
        const int MaxMaterialiseForSort = 10_000;

        if (totalCount > MaxMaterialiseForSort)
        {
            return Results.Problem(
                title:      "Too many results to sort in memory",
                detail:     $"{totalCount} users matched the filter. Refine the search " +
                            $"(by access level, status, or name) to fewer than {MaxMaterialiseForSort} matches.",
                statusCode: StatusCodes.Status400BadRequest);
        }

        var allFiltered = await q.ToListAsync();

        var users = allFiltered
            .OrderByDescending(u => u.CreatedAt)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToList();

        var items = new List<UserListItemDto>();
        foreach (var u in users)
        {
            var logins = await userManager.GetLoginsAsync(u);
            var providers = logins.Select(l => l.LoginProvider).ToList();
            if (await userManager.HasPasswordAsync(u))
                providers.Insert(0, "Local");

            items.Add(new UserListItemDto(
                Id:            u.Id,
                Username:      u.UserName ?? string.Empty,
                Email:         u.Email ?? string.Empty,
                DisplayName:   u.DisplayName,
                AccountStatus: u.AccountStatus.ToString(),
                AccessLevel:   u.AccessLevel.Name,
                AccessLevelId: u.AccessLevelId,
                CreatedAt:     u.CreatedAt,
                LastLoginAt:   u.LastLoginAt,
                Providers:     providers,
                IsSystemAccount: u.IsSystemAccount
            ));
        }

        return Results.Ok(new PaginatedResult<UserListItemDto>(items, totalCount, page, pageSize));
    }

    private static async Task<IResult> GetUser(
        string id,
        AppDbContext db,
        UserManager<AppUser> userManager,
        PermissionService permissionService)
    {
        var user = await db.Users
            .Include(u => u.AccessLevel)
            .FirstOrDefaultAsync(u => u.Id == id);

        if (user is null) return Results.NotFound();

        var effectivePerms = await permissionService.GetEffectivePermissionsAsync(id);
        var logins = await userManager.GetLoginsAsync(user);
        var providers = logins.Select(l => new ExternalProviderDto(l.LoginProvider, l.ProviderKey)).ToList();

        var grants = await db.UserPermissionGrants
            .Where(g => g.UserId == id)
            .Include(g => g.Permission)
            .Select(g => new PermissionOverrideDto(g.PermissionId, g.Permission.Code, "Grant"))
            .ToListAsync();

        var denies = await db.UserPermissionDenies
            .Where(d => d.UserId == id)
            .Include(d => d.Permission)
            .Select(d => new PermissionOverrideDto(d.PermissionId, d.Permission.Code, "Deny"))
            .ToListAsync();

        var overrides = grants.Concat(denies).ToList();

        return Results.Ok(new AdminUserDetailDto(
            Id:                  user.Id,
            Username:            user.UserName ?? string.Empty,
            Email:               user.Email ?? string.Empty,
            FirstName:           user.FirstName,
            LastName:            user.LastName,
            DisplayName:         user.DisplayName,
            Phone:               user.PhoneNumber,
            AvatarUrl:           user.AvatarUrl,
            AccountStatus:       user.AccountStatus.ToString(),
            AccessLevel:         user.AccessLevel.Name,
            AccessLevelId:       user.AccessLevelId,
            IsSystemAccount:     user.IsSystemAccount,
            CreatedAt:           user.CreatedAt,
            UpdatedAt:           user.UpdatedAt,
            LastLoginAt:         user.LastLoginAt,
            ExternalProviders:   providers,
            EffectivePermissions: effectivePerms,
            PermissionOverrides: overrides,
            TwoFactorEnabled:    user.TwoFactorEnabled
        ));
    }

    private static async Task<IResult> SetAccessLevel(
        string id,
        SetAccessLevelRequest req,
        AdminGuard guard,
        TokenService tokens,
        SessionCheck sessions,
        AppDbContext db)
    {
        var user = await db.Users.FindAsync(id);
        if (user is null) return Results.NotFound();

        var level = await db.AccessLevels.FindAsync(req.AccessLevelId);
        if (level is null)
            return Results.BadRequest(new { error = "Invalid access level ID." });
        if (await guard.AssignAsync(user, level, "SetAccessLevel") is { } refused) return refused;

        var previous = user.AccessLevelId;
        // The token in hand still carries the rights of before: a lower level signs the person out everywhere.
        var lowered = level.SortOrder < await db.AccessLevels.Where(l => l.Id == previous).Select(l => l.SortOrder).SingleAsync();
        user.AccessLevelId = req.AccessLevelId;
        user.UpdatedAt     = DateTimeOffset.UtcNow;
        if (lowered) user.SecurityStamp = Guid.NewGuid().ToString("N");
        await db.SaveChangesAsync();
        if (lowered) await tokens.RevokeAllAsync(id);
        sessions.Forget(id);   // the rights given are known at once
        guard.Done("SetAccessLevel", id, $"{previous} -> {level.Id}");

        return Results.NoContent();
    }

    private static async Task<IResult> SetStatus(
        string id,
        SetAccountStatusRequest req,
        AdminGuard guard,
        TokenService tokens,
        SessionCheck sessions,
        AppDbContext db)
    {
        if (!Enum.TryParse<AccountStatus>(req.Status, true, out var status))
            return Results.BadRequest(new { error = "Invalid status. Use: Active, Disabled, Pending, Locked." });

        var user = await db.Users.FindAsync(id);
        if (user is null) return Results.NotFound();

        // Block disabling/locking system accounts
        if (user.IsSystemAccount && status != AccountStatus.Active)
            return Results.BadRequest(new { error = "System accounts cannot be disabled or locked." });

        if (await guard.ActOnAsync(user, "SetStatus") is { } refused) return refused;
        if (status != AccountStatus.Active && await guard.KeepASuperAdminAsync(user, "SetStatus") is { } last) return last;

        var previous = user.AccountStatus;
        user.AccountStatus = status;
        user.UpdatedAt     = DateTimeOffset.UtcNow;
        // The tokens of before stay refused, even once the account is active again.
        if (status != AccountStatus.Active) user.SecurityStamp = Guid.NewGuid().ToString("N");
        await db.SaveChangesAsync();
        if (status != AccountStatus.Active) await tokens.RevokeAllAsync(id);
        sessions.Forget(id);   // an account active again can be used at once
        guard.Done("SetStatus", id, $"{previous} -> {status}");

        return Results.NoContent();
    }

    // ── Second step of the sign-in ────────────────────────────────────────────

    /// <summary>For somebody who lost both phone and recovery codes. Their password alone opens the account again.</summary>
    private static async Task<IResult> ResetTwoFactor(
        string id,
        UserManager<AppUser> userManager,
        TwoFactor twoFactor,
        TokenService tokens,
        AdminGuard guard)
    {
        if (await userManager.FindByIdAsync(id) is not { } user) return Results.NotFound();
        // In one's own account a code is asked: an open session is not enough.
        if (id == guard.ActorId) return Results.BadRequest(new { error = "Turn off your own second step in My Account." });
        if (await guard.TakeOverAsync(user, "ResetTwoFactor") is { } refused) return refused;

        await twoFactor.DisableAsync(user);
        await tokens.RevokeAllAsync(id);
        guard.Done("ResetTwoFactor", id);
        return Results.NoContent();
    }

    // ── Delete user ───────────────────────────────────────────────────────────

    private static async Task<IResult> DeleteUser(
        string id,
        AccountRemoval removal,
        AdminGuard guard,
        AppDbContext db)
    {
        var user = await db.Users.FindAsync(id);
        if (user is null) return Results.NotFound();

        if (user.IsSystemAccount)
            return Results.BadRequest(new { error = "System accounts cannot be deleted." });
        if (await guard.ActOnAsync(user, "DeleteUser") is { } refused) return refused;
        if (await guard.KeepASuperAdminAsync(user, "DeleteUser") is { } last) return last;

        var result = await removal.RemoveAsync(user);
        if (!result.Succeeded)
        {
            var errors = string.Join("; ", result.Errors.Select(e => e.Description));
            return Results.BadRequest(new { error = $"Failed to delete user: {errors}" });
        }
        guard.Done("DeleteUser", id, $"level {user.AccessLevelId}");

        return Results.NoContent();
    }

    // ── Permission overrides ──────────────────────────────────────────────────

    private static async Task<IResult> GetUserOverrides(
        string id,
        AppDbContext db)
    {
        var grants = await db.UserPermissionGrants
            .Where(g => g.UserId == id)
            .Include(g => g.Permission)
            .Select(g => new PermissionOverrideDto(g.PermissionId, g.Permission.Code, "Grant"))
            .ToListAsync();

        var denies = await db.UserPermissionDenies
            .Where(d => d.UserId == id)
            .Include(d => d.Permission)
            .Select(d => new PermissionOverrideDto(d.PermissionId, d.Permission.Code, "Deny"))
            .ToListAsync();

        return Results.Ok(grants.Concat(denies).ToList());
    }

    private static async Task<IResult> SetPermissionOverride(
        string id,
        SetPermissionOverrideRequest req,
        AdminGuard guard,
        TokenService tokens,
        SessionCheck sessions,
        AppDbContext db)
    {
        var perm = await db.Permissions.FindAsync(req.PermissionId);
        if (perm is null) return Results.BadRequest(new { error = "Unknown permission ID." });

        var grant = req.Type.Equals("Grant", StringComparison.OrdinalIgnoreCase);
        if (!grant && !req.Type.Equals("Deny", StringComparison.OrdinalIgnoreCase))
            return Results.BadRequest(new { error = "Type must be 'Grant' or 'Deny'." });

        var user = await db.Users.FindAsync(id);
        if (user is null) return Results.NotFound();

        if (await guard.ActOnAsync(user, "SetPermission") is { } refused) return refused;
        if ((grant ? await guard.GiveAsync([perm.Id], id, "SetPermission")
                   : await guard.KeepASuperAdminAsync(user, "SetPermission")) is { } notAllowed) return notAllowed;

        var adminId = guard.ActorId;

        // Remove any existing override
        var existingGrant = await db.UserPermissionGrants
            .FirstOrDefaultAsync(g => g.UserId == id && g.PermissionId == req.PermissionId);
        if (existingGrant is not null) db.UserPermissionGrants.Remove(existingGrant);

        var existingDeny = await db.UserPermissionDenies
            .FirstOrDefaultAsync(d => d.UserId == id && d.PermissionId == req.PermissionId);
        if (existingDeny is not null) db.UserPermissionDenies.Remove(existingDeny);

        // Add new override
        if (grant)
        {
            db.UserPermissionGrants.Add(new UserPermissionGrant
            {
                UserId       = id,
                PermissionId = req.PermissionId,
                GrantedBy    = adminId,
            });
        }
        else
        {
            db.UserPermissionDenies.Add(new UserPermissionDeny
            {
                UserId       = id,
                PermissionId = req.PermissionId,
                DeniedBy     = adminId,
            });
        }

        // A right taken away: the token in hand still carries it.
        if (!grant) user.SecurityStamp = Guid.NewGuid().ToString("N");
        await db.SaveChangesAsync();
        if (!grant) await tokens.RevokeAllAsync(id);
        sessions.Forget(id);
        guard.Done("SetPermission", id, $"{(grant ? "Grant" : "Deny")} {perm.Code}");
        return Results.NoContent();
    }

    private static async Task<IResult> RemovePermissionOverride(
        string id,
        int pid,
        AdminGuard guard,
        TokenService tokens,
        SessionCheck sessions,
        AppDbContext db)
    {
        var user = await db.Users.FindAsync(id);
        if (user is null) return Results.NotFound();
        if (await guard.ActOnAsync(user, "ClearPermission") is { } refused) return refused;

        var grant = await db.UserPermissionGrants
            .FirstOrDefaultAsync(g => g.UserId == id && g.PermissionId == pid);
        if (grant is not null) { db.UserPermissionGrants.Remove(grant); user.SecurityStamp = Guid.NewGuid().ToString("N"); }   // a right taken away

        var deny = await db.UserPermissionDenies
            .FirstOrDefaultAsync(d => d.UserId == id && d.PermissionId == pid);
        if (deny is not null)
        {
            // Lifting a deny gives the permission back.
            if (await guard.GiveAsync([pid], id, "ClearPermission") is { } notAllowed) return notAllowed;
            db.UserPermissionDenies.Remove(deny);
        }

        await db.SaveChangesAsync();
        if (grant is not null) await tokens.RevokeAllAsync(id);
        sessions.Forget(id);
        guard.Done("ClearPermission", id, $"permission {pid}");
        return Results.NoContent();
    }

    // ── Password reset trigger ────────────────────────────────────────────────

    private static async Task<IResult> TriggerPasswordReset(
        string id,
        UserManager<AppUser> userManager,
        PasswordResetMailer mailer,
        AdminGuard guard)
    {
        var user = await userManager.FindByIdAsync(id);
        if (user is null) return Results.NotFound();
        if (await guard.TakeOverAsync(user, "ResetPassword") is { } refused) return refused;
        if (!mailer.Enabled) return AuthEndpoints.MailUnavailable;

        // Only the owner of the address receives the link, never the administrator.
        if (!await mailer.SendAsync(user, await userManager.GeneratePasswordResetTokenAsync(user)))
            return Results.Json(new { error = "The email could not be sent. Please try again later." }, statusCode: StatusCodes.Status502BadGateway);

        guard.Done("ResetPassword", id);
        return Results.NoContent();
    }

    // ── Access levels ─────────────────────────────────────────────────────────

    private static async Task<IResult> ListAccessLevels(AppDbContext db)
    {
        var levels = await db.AccessLevels
            .Include(al => al.AccessLevelPermissions)
            .ThenInclude(alp => alp.Permission)
            .OrderBy(al => al.SortOrder)
            .AsNoTracking()
            .ToListAsync();

        var dtos = levels.Select(al => new AccessLevelDto(
            Id:          al.Id,
            Name:        al.Name,
            Description: al.Description,
            IsDefault:   al.IsDefault,
            SortOrder:   al.SortOrder,
            Permissions: al.AccessLevelPermissions
                .Select(alp => new PermissionDto(
                    alp.Permission.Id,
                    alp.Permission.Code,
                    alp.Permission.DisplayName,
                    alp.Permission.Description,
                    alp.Permission.Category))
                .ToList()
        )).ToList();

        return Results.Ok(dtos);
    }

    private static async Task<IResult> CreateAccessLevel(
        CreateAccessLevelRequest req,
        AdminGuard guard,
        AppDbContext db)
    {
        if (await guard.EditLevelAsync(req.SortOrder, "a new level", "CreateLevel") is { } refused) return refused;
        if (await guard.GiveAsync(req.PermissionIds, "a new level", "CreateLevel") is { } notAllowed) return notAllowed;

        if (await db.AccessLevels.AnyAsync(al => al.Name == req.Name))
            return Results.Conflict(new { error = "An access level with this name already exists." });

        var level = new AccessLevel
        {
            Name        = req.Name,
            Description = req.Description,
            SortOrder   = req.SortOrder,
        };
        db.AccessLevels.Add(level);
        await db.SaveChangesAsync();

        // Add permissions
        foreach (var pid in req.PermissionIds.Distinct())
        {
            if (await db.Permissions.AnyAsync(p => p.Id == pid))
            {
                db.AccessLevelPermissions.Add(new AccessLevelPermission
                {
                    AccessLevelId = level.Id,
                    PermissionId  = pid,
                });
            }
        }
        await db.SaveChangesAsync();
        guard.Done("CreateLevel", $"level {level.Id}", $"rank {level.SortOrder}, permissions {string.Join(',', req.PermissionIds)}");

        return Results.Created($"/api/admin/access-levels", new { id = level.Id });
    }

    private static async Task<IResult> UpdateAccessLevel(
        int id,
        UpdateAccessLevelRequest req,
        AdminGuard guard,
        SessionCheck sessions,
        AppDbContext db)
    {
        var level = await db.AccessLevels.FindAsync(id);
        if (level is null) return Results.NotFound();

        var existing = await db.AccessLevelPermissions
            .Where(alp => alp.AccessLevelId == id)
            .ToListAsync();
        var current = existing.Select(alp => alp.PermissionId).ToHashSet();
        var wanted  = req.PermissionIds?.ToHashSet() ?? current;
        var rank    = req.SortOrder ?? level.SortOrder;

        var target = $"level {id}";
        if (await guard.EditLevelAsync(Math.Max(level.SortOrder, rank), target, "UpdateLevel") is { } refused) return refused;
        if (await guard.GiveAsync(wanted.Except(current), target, "UpdateLevel") is { } notAllowed) return notAllowed;
        if ((rank != level.SortOrder || !wanted.IsSupersetOf(current))
            && guard.KeepSuperAdminLevel(id, "UpdateLevel") is { } locked) return locked;

        if (req.Name is not null)        level.Name        = req.Name;
        if (req.Description is not null) level.Description = req.Description;
        if (req.SortOrder.HasValue)      level.SortOrder   = req.SortOrder.Value;

        if (req.PermissionIds is not null)
        {
            db.AccessLevelPermissions.RemoveRange(existing.Where(alp => !wanted.Contains(alp.PermissionId)));

            foreach (var pid in wanted.Except(current))
            {
                if (await db.Permissions.AnyAsync(p => p.Id == pid))
                {
                    db.AccessLevelPermissions.Add(new AccessLevelPermission
                    {
                        AccessLevelId = id,
                        PermissionId  = pid,
                    });
                }
            }
        }

        await db.SaveChangesAsync();
        await ForgetLevelAsync(id, sessions, db);
        guard.Done("UpdateLevel", target, $"rank {rank}, permissions {string.Join(',', wanted.Order())}");
        return Results.NoContent();
    }

    // ── Permissions catalog ───────────────────────────────────────────────────

    private static async Task<IResult> ListPermissions(AppDbContext db)
    {
        var perms = await db.Permissions
            .AsNoTracking()
            .OrderBy(p => p.Category)
            .ThenBy(p => p.Code)
            .Select(p => new PermissionDto(p.Id, p.Code, p.DisplayName, p.Description, p.Category))
            .ToListAsync();

        return Results.Ok(perms);
    }

    // ── Access level individual permission management ─────────────────────────

    private static async Task<IResult> AddAccessLevelPermission(
        int id, int pid, AdminGuard guard, SessionCheck sessions, AppDbContext db)
    {
        var level = await db.AccessLevels.FindAsync(id);
        if (level is null) return Results.NotFound(new { error = "Access level not found." });

        var perm = await db.Permissions.FindAsync(pid);
        if (perm is null) return Results.NotFound(new { error = "Permission not found." });

        if (await guard.EditLevelAsync(level.SortOrder, $"level {id}", "AddLevelPermission") is { } refused) return refused;
        if (await guard.GiveAsync([pid], $"level {id}", "AddLevelPermission") is { } notAllowed) return notAllowed;

        var exists = await db.AccessLevelPermissions
            .AnyAsync(alp => alp.AccessLevelId == id && alp.PermissionId == pid);

        if (!exists)
        {
            db.AccessLevelPermissions.Add(new AccessLevelPermission
            {
                AccessLevelId = id,
                PermissionId  = pid,
            });
            await db.SaveChangesAsync();
            await ForgetLevelAsync(id, sessions, db);
            guard.Done("AddLevelPermission", $"level {id}", perm.Code);
        }

        return Results.NoContent();
    }

    /// <summary>The rights of a level have changed: those of its members are read again at their next request.</summary>
    private static async Task ForgetLevelAsync(int levelId, SessionCheck sessions, AppDbContext db)
    {
        foreach (var user in await db.Users.Where(u => u.AccessLevelId == levelId).Select(u => u.Id).ToListAsync())
            sessions.Forget(user);
    }

    private static async Task<IResult> RemoveAccessLevelPermission(
        int id, int pid, AdminGuard guard, SessionCheck sessions, AppDbContext db)
    {
        var level = await db.AccessLevels.FindAsync(id);
        if (level is null) return Results.NotFound(new { error = "Access level not found." });
        if (await guard.EditLevelAsync(level.SortOrder, $"level {id}", "RemoveLevelPermission") is { } refused) return refused;
        if (guard.KeepSuperAdminLevel(id, "RemoveLevelPermission") is { } locked) return locked;

        var existing = await db.AccessLevelPermissions
            .FirstOrDefaultAsync(alp => alp.AccessLevelId == id && alp.PermissionId == pid);

        if (existing is null) return Results.NoContent(); // Idempotent

        db.AccessLevelPermissions.Remove(existing);
        await db.SaveChangesAsync();
        await ForgetLevelAsync(id, sessions, db);
        guard.Done("RemoveLevelPermission", $"level {id}", $"permission {pid}");

        return Results.NoContent();
    }
}

