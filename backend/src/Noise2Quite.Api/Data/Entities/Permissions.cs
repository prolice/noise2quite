namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// Compile-time mirror of the permission catalog seeded in
/// <see cref="Data.AppDbContext.SeedData"/>.
///
/// Use these constants in <c>AddPolicy</c>, <c>RequireAuthorization</c>, and
/// route <c>data: { permission: ... }</c> blocks instead of repeating the
/// magic string. A typo like <c>"Feature.AdminPanel"</c> vs
/// <c>"Feature.ViewAdminPanel"</c> would otherwise lock users out silently.
///
/// When you add a new permission to the seed list, add the matching constant
/// here in the same commit so the compiler enforces parity.
/// </summary>
public static class PermissionCodes
{
    /// <summary>What an administrator gets only once the second step of the sign-in is on.</summary>
    public static readonly IReadOnlySet<string> Administration = new HashSet<string>
    {
        ViewAdminPanel, ManageUsers, ManageRoles, ManagePermissions, ManagePublicVnp, ManageSharedConfig, SwitchAirport, UploadOverlay, DebugMode,
    };

    // ── Dashboard ────────────────────────────────────────────────────────────
    public const string ViewDashboard         = "Feature.ViewDashboard";

    // ── VNP ──────────────────────────────────────────────────────────────────
    public const string ViewVnp               = "Feature.ViewVnp";
    public const string CreateVnp             = "Feature.CreateVnp";
    public const string EditVnp               = "Feature.EditVnp";
    public const string DeleteVnp             = "Feature.DeleteVnp";
    /// <summary>Without it, a point added online disappears with the session of the person.</summary>
    public const string KeepVnp               = "Feature.KeepVnp";
    /// <summary>Create, edit and delete only concern the points of the person; this one, those that everybody sees.</summary>
    public const string ManagePublicVnp       = "Feature.ManagePublicVnp";

    // ── Config ───────────────────────────────────────────────────────────────
    public const string SavePersonalConfig    = "Feature.SavePersonalConfig";
    public const string ManageSharedConfig    = "Feature.ManageSharedConfig";

    // ── Data ─────────────────────────────────────────────────────────────────
    public const string ExportData            = "Feature.ExportData";

    // ── Premium ──────────────────────────────────────────────────────────────
    public const string AccessPremiumFeatureX = "Feature.AccessPremiumFeatureX";

    // ── Admin ────────────────────────────────────────────────────────────────
    public const string ViewAdminPanel        = "Feature.ViewAdminPanel";
    public const string ManageUsers           = "Feature.ManageUsers";
    public const string ManageRoles           = "Feature.ManageRoles";
    public const string ManagePermissions     = "Feature.ManagePermissions";
    public const string SwitchAirport         = "Feature.SwitchAirport";

    // ── Map ──────────────────────────────────────────────────────────────────
    public const string ViewMap               = "Feature.ViewMap";
    public const string UploadOverlay         = "Feature.UploadOverlay";
    public const string UseAddressSearch      = "Feature.UseAddressSearch";
    /// <summary>Named points, departure and arrival routes and approaches of the airport: their publisher restricts who may receive them.</summary>
    public const string ViewAirportProcedures = "Feature.ViewAirportProcedures";
    /// <summary>See how the flights followed the published routes, once the official charts were handed in (<c>RouteProofService</c>).</summary>
    public const string CheckAirportRoutes    = "Feature.CheckAirportRoutes";

    /// <summary>Ask which aircraft flew over an address, and count those that do.</summary>
    public const string IdentifyAircraft      = "Feature.IdentifyAircraft";
    /// <summary>See how busy each station should be in the coming hours.</summary>
    public const string ViewNoiseForecast     = "Feature.ViewNoiseForecast";

    // ── Developer ────────────────────────────────────────────────────────────
    public const string DebugMode             = "Feature.DebugMode";
}

/// <summary>
/// Authorization policy names registered in <c>AddAuthorizationBuilder</c>.
/// Use as <c>RequireAuthorization(Policies.AdminPanel)</c> for compile-time safety.
/// </summary>
public static class Policies
{
    public const string AuthenticatedUser  = "AuthenticatedUser";
    public const string AdminPanel         = "AdminPanel";
    public const string ManageUsers        = "ManageUsers";
    public const string ManageRoles        = "ManageRoles";
    public const string ManagePermissions  = "ManagePermissions";
    public const string SwitchAirport      = "SwitchAirport";
    public const string UploadOverlay      = "UploadOverlay";
    public const string ViewVnp            = "ViewVnp";
    public const string CreateVnp          = "CreateVnp";
    public const string EditVnp            = "EditVnp";
    public const string DeleteVnp          = "DeleteVnp";
    public const string ManagePublicVnp    = "ManagePublicVnp";
    public const string DebugMode          = "DebugMode";
    public const string IdentifyAircraft   = "IdentifyAircraft";
    public const string ViewNoiseForecast  = "ViewNoiseForecast";
}
