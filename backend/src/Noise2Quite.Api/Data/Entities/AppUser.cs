using Microsoft.AspNetCore.Identity;

namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// Application user – extends ASP.NET Identity with profile fields,
/// access-level (tier) membership, and account status.
/// </summary>
public sealed class AppUser : IdentityUser
{
    // ── Profile ───────────────────────────────────────────────────────────────
    public string? FirstName          { get; set; }
    public string? LastName           { get; set; }
    public string? DisplayName        { get; set; }
    public string? AvatarUrl          { get; set; }
    public string? PreferredLanguage  { get; set; }
    public string? TimeZone           { get; set; }
    public string? Theme              { get; set; }

    // ── Status ────────────────────────────────────────────────────────────────
    public AccountStatus AccountStatus { get; set; } = AccountStatus.Active;

    /// <summary>
    /// When true this is a protected system account that cannot be deleted.
    /// Username and password can be changed, but deletion is blocked server-side.
    /// </summary>
    public bool IsSystemAccount { get; set; } = false;

    // ── Timestamps ────────────────────────────────────────────────────────────
    public DateTimeOffset CreatedAt    { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset UpdatedAt    { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? LastLoginAt { get; set; }

    // ── Access level / tier ───────────────────────────────────────────────────
    /// <summary>
    /// 2 = Member — the IsDefault=true tier (standard registered user).
    /// Registration always sets this explicitly; this fallback prevents
    /// accidental Guest-level access if the field is ever omitted.
    /// </summary>
    public int AccessLevelId { get; set; } = 2; // Member (IsDefault=true)
    public AccessLevel AccessLevel { get; set; } = null!;

    // ── Navigation properties ─────────────────────────────────────────────────
    public ICollection<UserPermissionGrant> PermissionGrants { get; set; } = [];
    public ICollection<UserPermissionDeny>  PermissionDenies { get; set; } = [];
    public ICollection<UserPreference>      Preferences      { get; set; } = [];
    public ICollection<UserSavedVnp>        SavedVnps        { get; set; } = [];
    public ICollection<RefreshToken>        RefreshTokens    { get; set; } = [];
}

