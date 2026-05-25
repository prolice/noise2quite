using System.Security.Claims;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models.Auth;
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
                       .WithOpenApi()
                       .RequireAuthorization("AdminPanel");

        // ── Users ─────────────────────────────────────────────────────────────
        group.MapGet("users",                         ListUsers).WithName("AdminListUsers");
        group.MapGet("users/{id}",                    GetUser).WithName("AdminGetUser");
        group.MapPut("users/{id}/access-level",       SetAccessLevel).WithName("AdminSetAccessLevel")
             .RequireAuthorization("ManageUsers");
        group.MapPut("users/{id}/status",             SetStatus).WithName("AdminSetStatus")
             .RequireAuthorization("ManageUsers");
        group.MapGet("users/{id}/permissions",        GetUserOverrides).WithName("AdminGetUserPermOverrides");
        group.MapPost("users/{id}/permissions",       SetPermissionOverride).WithName("AdminSetPermOverride")
             .RequireAuthorization("ManageUsers");
        group.MapDelete("users/{id}/permissions/{pid}", RemovePermissionOverride).WithName("AdminRemovePermOverride")
             .RequireAuthorization("ManageUsers");
        group.MapPost("users/{id}/reset-password",    TriggerPasswordReset).WithName("AdminResetPassword")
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

        return app;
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
            PermissionOverrides: overrides
        ));
    }

    private static async Task<IResult> SetAccessLevel(
        string id,
        SetAccessLevelRequest req,
        AppDbContext db)
    {
        var user = await db.Users.FindAsync(id);
        if (user is null) return Results.NotFound();

        var level = await db.AccessLevels.FindAsync(req.AccessLevelId);
        if (level is null)
            return Results.BadRequest(new { error = "Invalid access level ID." });

        user.AccessLevelId = req.AccessLevelId;
        user.UpdatedAt     = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();

        return Results.NoContent();
    }

    private static async Task<IResult> SetStatus(
        string id,
        SetAccountStatusRequest req,
        AppDbContext db)
    {
        if (!Enum.TryParse<AccountStatus>(req.Status, true, out var status))
            return Results.BadRequest(new { error = "Invalid status. Use: Active, Disabled, Pending, Locked." });

        var user = await db.Users.FindAsync(id);
        if (user is null) return Results.NotFound();

        // Block disabling/locking system accounts
        if (user.IsSystemAccount && status != AccountStatus.Active)
            return Results.BadRequest(new { error = "System accounts cannot be disabled or locked." });

        user.AccountStatus = status;
        user.UpdatedAt     = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();

        return Results.NoContent();
    }

    // ── Delete user ───────────────────────────────────────────────────────────

    private static async Task<IResult> DeleteUser(
        string id,
        UserManager<AppUser> userManager,
        AppDbContext db)
    {
        var user = await db.Users.FindAsync(id);
        if (user is null) return Results.NotFound();

        if (user.IsSystemAccount)
            return Results.BadRequest(new { error = "System accounts cannot be deleted." });

        var result = await userManager.DeleteAsync(user);
        if (!result.Succeeded)
        {
            var errors = string.Join("; ", result.Errors.Select(e => e.Description));
            return Results.BadRequest(new { error = $"Failed to delete user: {errors}" });
        }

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
        ClaimsPrincipal principal,
        AppDbContext db)
    {
        var perm = await db.Permissions.FindAsync(req.PermissionId);
        if (perm is null) return Results.BadRequest(new { error = "Unknown permission ID." });

        var adminId = principal.FindFirstValue(ClaimTypes.NameIdentifier)
                   ?? principal.FindFirstValue("sub");

        // Remove any existing override
        var existingGrant = await db.UserPermissionGrants
            .FirstOrDefaultAsync(g => g.UserId == id && g.PermissionId == req.PermissionId);
        if (existingGrant is not null) db.UserPermissionGrants.Remove(existingGrant);

        var existingDeny = await db.UserPermissionDenies
            .FirstOrDefaultAsync(d => d.UserId == id && d.PermissionId == req.PermissionId);
        if (existingDeny is not null) db.UserPermissionDenies.Remove(existingDeny);

        // Add new override
        if (req.Type.Equals("Grant", StringComparison.OrdinalIgnoreCase))
        {
            db.UserPermissionGrants.Add(new UserPermissionGrant
            {
                UserId       = id,
                PermissionId = req.PermissionId,
                GrantedBy    = adminId,
            });
        }
        else if (req.Type.Equals("Deny", StringComparison.OrdinalIgnoreCase))
        {
            db.UserPermissionDenies.Add(new UserPermissionDeny
            {
                UserId       = id,
                PermissionId = req.PermissionId,
                DeniedBy     = adminId,
            });
        }
        else
        {
            return Results.BadRequest(new { error = "Type must be 'Grant' or 'Deny'." });
        }

        await db.SaveChangesAsync();
        return Results.NoContent();
    }

    private static async Task<IResult> RemovePermissionOverride(
        string id,
        int pid,
        AppDbContext db)
    {
        var grant = await db.UserPermissionGrants
            .FirstOrDefaultAsync(g => g.UserId == id && g.PermissionId == pid);
        if (grant is not null) db.UserPermissionGrants.Remove(grant);

        var deny = await db.UserPermissionDenies
            .FirstOrDefaultAsync(d => d.UserId == id && d.PermissionId == pid);
        if (deny is not null) db.UserPermissionDenies.Remove(deny);

        await db.SaveChangesAsync();
        return Results.NoContent();
    }

    // ── Password reset trigger ────────────────────────────────────────────────

    private static async Task<IResult> TriggerPasswordReset(
        string id,
        UserManager<AppUser> userManager,
        ILogger<Program> log)
    {
        var user = await userManager.FindByIdAsync(id);
        if (user is null) return Results.NotFound();

        var token = await userManager.GeneratePasswordResetTokenAsync(user);
        // In production, send this via email. For now, return it.
        log.LogInformation("[Admin] Password reset token generated for user {Id}", id);

        return Results.Ok(new { resetToken = token });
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
        AppDbContext db)
    {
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
        foreach (var pid in req.PermissionIds)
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

        return Results.Created($"/api/admin/access-levels", new { id = level.Id });
    }

    private static async Task<IResult> UpdateAccessLevel(
        int id,
        UpdateAccessLevelRequest req,
        AppDbContext db)
    {
        var level = await db.AccessLevels.FindAsync(id);
        if (level is null) return Results.NotFound();

        if (req.Name is not null)        level.Name        = req.Name;
        if (req.Description is not null) level.Description = req.Description;
        if (req.SortOrder.HasValue)      level.SortOrder   = req.SortOrder.Value;

        if (req.PermissionIds is not null)
        {
            // Replace all permissions
            var existing = await db.AccessLevelPermissions
                .Where(alp => alp.AccessLevelId == id)
                .ToListAsync();
            db.AccessLevelPermissions.RemoveRange(existing);

            foreach (var pid in req.PermissionIds)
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
        int id, int pid, AppDbContext db)
    {
        var level = await db.AccessLevels.FindAsync(id);
        if (level is null) return Results.NotFound(new { error = "Access level not found." });

        var perm = await db.Permissions.FindAsync(pid);
        if (perm is null) return Results.NotFound(new { error = "Permission not found." });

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
        }

        return Results.NoContent();
    }

    private static async Task<IResult> RemoveAccessLevelPermission(
        int id, int pid, AppDbContext db)
    {
        var existing = await db.AccessLevelPermissions
            .FirstOrDefaultAsync(alp => alp.AccessLevelId == id && alp.PermissionId == pid);

        if (existing is null) return Results.NoContent(); // Idempotent

        db.AccessLevelPermissions.Remove(existing);
        await db.SaveChangesAsync();

        return Results.NoContent();
    }
}

