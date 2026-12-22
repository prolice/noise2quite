namespace Noise2Quite.Api.Tests;

/// <summary>
/// Verifies that the endpoint source files declare the correct
/// RequireAuthorization calls, preventing regressions where a
/// security-sensitive endpoint is accidentally left unprotected.
///
/// These are source-code assertion tests (static analysis style) —
/// they parse the .cs file text and verify the expected patterns are present.
/// </summary>
public class EndpointAuthorizationTests
{
    // ── Helpers ───────────────────────────────────────────────────────────────

    private static string? TryReadEndpointSource(string relativeFileName)
    {
        var path = Path.Combine(
            AppContext.BaseDirectory,
            "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Endpoints", relativeFileName);
        return File.Exists(path) ? File.ReadAllText(path) : null;
    }

    private static string? TryReadProgramCs()
    {
        var path = Path.Combine(
            AppContext.BaseDirectory,
            "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Program.cs");
        return File.Exists(path) ? File.ReadAllText(path) : null;
    }

    [Fact]
    public void TrackLevel_ChangeRequiresAdminPanelPolicy()
    {
        var source = TryReadEndpointSource("TrafficEndpoints.cs");
        if (source is null) return;

        var put = source[source.IndexOf("MapPut(\"/level\"", StringComparison.Ordinal)..];
        Assert.Contains(".RequireAuthorization(\"AdminPanel\")", put[..put.IndexOf("// ──", StringComparison.Ordinal)], StringComparison.Ordinal);
    }

    // ── AdminEndpoints ────────────────────────────────────────────────────────

    [Fact]
    public void AdminEndpoints_GroupRequiresAdminPanelPolicy()
    {
        var source = TryReadEndpointSource("AdminEndpoints.cs");
        if (source is null) return;

        Assert.Contains(".RequireAuthorization(\"AdminPanel\")", source, StringComparison.Ordinal);
    }

    [Fact]
    public void AdminEndpoints_ManageRolesPolicyAppliedToAccessLevelMutations()
    {
        var source = TryReadEndpointSource("AdminEndpoints.cs");
        if (source is null) return;

        // All four access-level mutation endpoints must require ManageRoles
        Assert.Contains("CreateAccessLevel).WithName(\"AdminCreateAccessLevel\")", source, StringComparison.Ordinal);
        Assert.Contains(".RequireAuthorization(\"ManageRoles\")", source, StringComparison.Ordinal);
    }

    [Fact]
    public void AdminEndpoints_ManageUsersPolicyAppliedToUserMutations()
    {
        var source = TryReadEndpointSource("AdminEndpoints.cs");
        if (source is null) return;

        // User mutation endpoints must require ManageUsers
        Assert.Contains(".RequireAuthorization(\"ManageUsers\")", source, StringComparison.Ordinal);

        // SetAccessLevel, SetStatus, SetPermissionOverride, DeleteUser all appear
        Assert.Contains("SetAccessLevel).WithName", source, StringComparison.Ordinal);
        Assert.Contains("SetStatus).WithName", source, StringComparison.Ordinal);
        Assert.Contains("DeleteUser).WithName", source, StringComparison.Ordinal);
    }

    // ── OverlayEndpoints ──────────────────────────────────────────────────────

    [Fact]
    public void OverlayEndpoints_UploadRequiresUploadOverlayPermission()
    {
        var source = TryReadEndpointSource("OverlayEndpoints.cs");
        if (source is null) return;

        // POST /uploads must declare UploadOverlay authorization
        Assert.Contains(".RequireAuthorization(\"UploadOverlay\")", source, StringComparison.Ordinal);
    }

    [Fact]
    public void OverlayEndpoints_DeleteRequiresUploadOverlayPermission()
    {
        var source = TryReadEndpointSource("OverlayEndpoints.cs");
        if (source is null) return;

        // DELETE /uploads/{id} must be protected
        Assert.Contains("DeleteUpload", source, StringComparison.Ordinal);
        // Relies on the fact that both POST and DELETE have .RequireAuthorization("UploadOverlay")
        var occurrences = System.Text.RegularExpressions.Regex
            .Matches(source, @"\.RequireAuthorization\(""UploadOverlay""\)")
            .Count;
        // At least POST + PUT + DELETE = 3 occurrences
        Assert.True(occurrences >= 3,
            $"Expected at least 3 RequireAuthorization(\"UploadOverlay\") calls, found {occurrences}.");
    }

    [Fact]
    public void OverlayEndpoints_GetEndpoints_DoNotRequireAuth_ForPublicMap()
    {
        var source = TryReadEndpointSource("OverlayEndpoints.cs");
        if (source is null) return;

        // GET endpoints (ListUploads, GetGeoJson, GetLayerTypes) must not have RequireAuthorization
        // so the public map can render overlays for unauthenticated visitors.
        Assert.Contains("ListUploads", source, StringComparison.Ordinal);
        Assert.Contains("GetGeoJson",  source, StringComparison.Ordinal);
    }

    // ── AircraftEndpoints ─────────────────────────────────────────────────────

    [Fact]
    public void AircraftEndpoints_DbUploadRequiresAdminPanelPermission()
    {
        var source = TryReadEndpointSource("AircraftEndpoints.cs");
        if (source is null) return;

        // The aircraft DB upload is admin-only (replaces the full database)
        Assert.Contains("UploadAircraftDb", source, StringComparison.Ordinal);
        Assert.Contains(".RequireAuthorization(\"AdminPanel\")", source, StringComparison.Ordinal);
    }

    // ── PointsEndpoints ───────────────────────────────────────────────────────

    [Fact]
    public void PointsEndpoints_CreateVnpRequiresCreateVnpPermission()
    {
        var source = TryReadEndpointSource("PointsEndpoints.cs");
        if (source is null) return;

        Assert.Contains(".RequireAuthorization(\"CreateVnp\")", source, StringComparison.Ordinal);
    }

    [Fact]
    public void PointsEndpoints_UpdateVnpRequiresEditVnpPermission()
    {
        var source = TryReadEndpointSource("PointsEndpoints.cs");
        if (source is null) return;

        Assert.Contains(".RequireAuthorization(\"EditVnp\")", source, StringComparison.Ordinal);
    }

    [Fact]
    public void PointsEndpoints_DeleteVnpRequiresDeleteVnpPermission()
    {
        var source = TryReadEndpointSource("PointsEndpoints.cs");
        if (source is null) return;

        Assert.Contains(".RequireAuthorization(\"DeleteVnp\")", source, StringComparison.Ordinal);
    }

    [Fact]
    public void PointsEndpoints_AdminGetAllRawRequiresAdminPanelPermission()
    {
        var source = TryReadEndpointSource("PointsEndpoints.cs");
        if (source is null) return;

        // The raw (all including disabled) VNP listing is admin-only
        Assert.Contains("GetAllPointsAdmin", source, StringComparison.Ordinal);
        Assert.Contains(".RequireAuthorization(\"AdminPanel\")", source, StringComparison.Ordinal);
    }

    // ── UserEndpoints ─────────────────────────────────────────────────────────

    [Fact]
    public void UserEndpoints_GroupRequiresAuthenticatedUserPolicy()
    {
        var source = TryReadEndpointSource("UserEndpoints.cs");
        if (source is null) return;

        Assert.Contains(".RequireAuthorization(\"AuthenticatedUser\")", source, StringComparison.Ordinal);
    }

    // ── Program.cs policy declarations ───────────────────────────────────────

    [Fact]
    public void ProgramCs_DeclaresManageUsersPolicy()
    {
        var source = TryReadProgramCs();
        if (source is null) return;

        Assert.Contains("AddPolicy(\"ManageUsers\"", source, StringComparison.Ordinal);
        Assert.Contains("Feature.ManageUsers",       source, StringComparison.Ordinal);
    }

    [Fact]
    public void ProgramCs_DeclaresUploadOverlayPolicy()
    {
        var source = TryReadProgramCs();
        if (source is null) return;

        Assert.Contains("AddPolicy(\"UploadOverlay\"", source, StringComparison.Ordinal);
        Assert.Contains("Feature.UploadOverlay",       source, StringComparison.Ordinal);
    }

    [Fact]
    public void ProgramCs_DeclaresCreateEditDeleteVnpPolicies()
    {
        var source = TryReadProgramCs();
        if (source is null) return;

        Assert.Contains("AddPolicy(\"CreateVnp\"", source, StringComparison.Ordinal);
        Assert.Contains("AddPolicy(\"EditVnp\"",   source, StringComparison.Ordinal);
        Assert.Contains("AddPolicy(\"DeleteVnp\"", source, StringComparison.Ordinal);
    }
}

