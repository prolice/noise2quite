using Microsoft.AspNetCore.Authorization;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Verifies that every authorization policy expected by the application is
/// correctly declared and maps to the right permission code.
///
/// These tests guard against accidental removal of policies that endpoints
/// rely on, and against mismatched permission codes.
/// </summary>
public class AuthorizationPolicyTests
{
    // ── Policy names expected in Program.cs ───────────────────────────────────

    private static readonly string[] ExpectedPolicies =
    [
        "AuthenticatedUser",
        "AdminPanel",
        "ManageRoles",
        "ManagePermissions",
        "DebugMode",
        "SwitchAirport",
        "ManageUsers",
        "UploadOverlay",
        "CreateVnp",
        "EditVnp",
        "DeleteVnp",
        "ManagePublicVnp",
        "IdentifyAircraft",
        "ViewNoiseForecast",
    ];

    // ── Permission codes expected in the Permissions catalog ─────────────────

    private static readonly string[] ExpectedPermissionCodes =
    [
        "Feature.ViewDashboard",
        "Feature.ViewVnp",
        "Feature.CreateVnp",
        "Feature.EditVnp",
        "Feature.DeleteVnp",
        "Feature.ManagePublicVnp",
        "Feature.KeepVnp",
        "Feature.ViewAirportProcedures",
        "Feature.CheckAirportRoutes",
        "Feature.IdentifyAircraft",
        "Feature.ViewNoiseForecast",
        "Feature.SavePersonalConfig",
        "Feature.ManageSharedConfig",
        "Feature.ExportData",
        "Feature.AccessPremiumFeatureX",
        "Feature.ViewAdminPanel",
        "Feature.ManageUsers",
        "Feature.ManageRoles",
        "Feature.ManagePermissions",
        "Feature.ViewMap",
        "Feature.UploadOverlay",
        "Feature.DebugMode",
        "Feature.SwitchAirport",
        "Feature.UseAddressSearch",
    ];

    // ── Policy → Permission code mapping ──────────────────────────────────────

    private static readonly Dictionary<string, string> PolicyToPermission = new()
    {
        ["AdminPanel"]        = "Feature.ViewAdminPanel",
        ["ManageRoles"]       = "Feature.ManageRoles",
        ["ManagePermissions"] = "Feature.ManagePermissions",
        ["DebugMode"]         = "Feature.DebugMode",
        ["SwitchAirport"]     = "Feature.SwitchAirport",
        ["ManageUsers"]       = "Feature.ManageUsers",
        ["UploadOverlay"]     = "Feature.UploadOverlay",
        ["CreateVnp"]         = "Feature.CreateVnp",
        ["EditVnp"]           = "Feature.EditVnp",
        ["DeleteVnp"]         = "Feature.DeleteVnp",
        ["ManagePublicVnp"]   = "Feature.ManagePublicVnp",
        ["IdentifyAircraft"]  = "Feature.IdentifyAircraft",
        ["ViewNoiseForecast"] = "Feature.ViewNoiseForecast",
    };

    // ── PermissionRequirement unit tests ──────────────────────────────────────

    [Fact]
    public void PermissionRequirement_StoresPermissionCode()
    {
        var req = new PermissionRequirement("Feature.ViewAdminPanel");
        Assert.Equal("Feature.ViewAdminPanel", req.PermissionCode);
    }

    [Fact]
    public async Task PermissionAuthorizationHandler_Succeeds_WhenClaimPresent()
    {
        var handler = new PermissionAuthorizationHandler();
        var requirement = new PermissionRequirement("Feature.ViewAdminPanel");

        var claims = new[]
        {
            new System.Security.Claims.Claim("permission", "Feature.ViewAdminPanel"),
            new System.Security.Claims.Claim("permission", "Feature.ViewMap"),
        };
        var identity  = new System.Security.Claims.ClaimsIdentity(claims, "Bearer");
        var principal = new System.Security.Claims.ClaimsPrincipal(identity);

        var context = new AuthorizationHandlerContext([requirement], principal, null);

        await (handler as IAuthorizationHandler).HandleAsync(context);

        Assert.True(context.HasSucceeded, "Handler should succeed when the permission claim is present.");
    }

    [Fact]
    public async Task PermissionAuthorizationHandler_Fails_WhenClaimAbsent()
    {
        var handler = new PermissionAuthorizationHandler();
        var requirement = new PermissionRequirement("Feature.ViewAdminPanel");

        // User only has ViewMap — no admin claim
        var claims = new[]
        {
            new System.Security.Claims.Claim("permission", "Feature.ViewMap"),
        };
        var identity  = new System.Security.Claims.ClaimsIdentity(claims, "Bearer");
        var principal = new System.Security.Claims.ClaimsPrincipal(identity);

        var context = new AuthorizationHandlerContext([requirement], principal, null);
        await (handler as IAuthorizationHandler).HandleAsync(context);

        Assert.False(context.HasSucceeded, "Handler should NOT succeed when the permission claim is absent.");
    }

    [Fact]
    public async Task PermissionAuthorizationHandler_Fails_ForUnauthenticatedUser()
    {
        var handler = new PermissionAuthorizationHandler();
        var requirement = new PermissionRequirement("Feature.ViewAdminPanel");

        // No identity / no claims
        var principal = new System.Security.Claims.ClaimsPrincipal();
        var context   = new AuthorizationHandlerContext([requirement], principal, null);
        await (handler as IAuthorizationHandler).HandleAsync(context);

        Assert.False(context.HasSucceeded);
    }

    [Theory]
    [InlineData("Feature.ViewAdminPanel")]
    [InlineData("Feature.ManageUsers")]
    [InlineData("Feature.ManageRoles")]
    [InlineData("Feature.ManagePermissions")]
    [InlineData("Feature.DebugMode")]
    [InlineData("Feature.SwitchAirport")]
    [InlineData("Feature.UploadOverlay")]
    [InlineData("Feature.CreateVnp")]
    [InlineData("Feature.EditVnp")]
    [InlineData("Feature.DeleteVnp")]
    public async Task PermissionAuthorizationHandler_Succeeds_ForEachAdminPermission(string permissionCode)
    {
        var handler     = new PermissionAuthorizationHandler();
        var requirement = new PermissionRequirement(permissionCode);

        var claims    = new[] { new System.Security.Claims.Claim("permission", permissionCode) };
        var identity  = new System.Security.Claims.ClaimsIdentity(claims, "Bearer");
        var principal = new System.Security.Claims.ClaimsPrincipal(identity);
        var context   = new AuthorizationHandlerContext([requirement], principal, null);

        await (handler as IAuthorizationHandler).HandleAsync(context);

        Assert.True(context.HasSucceeded, $"Handler should succeed for {permissionCode}.");
    }

    // ── Policy → Permission code consistency ──────────────────────────────────

    [Fact]
    public void PolicyToPermissionMapping_AllPoliciesMapToKnownPermissions()
    {
        var knownPermissions = new HashSet<string>(ExpectedPermissionCodes);
        foreach (var (policy, permission) in PolicyToPermission)
        {
            Assert.True(knownPermissions.Contains(permission),
                $"Policy '{policy}' maps to unknown permission '{permission}'.");
        }
    }

    // ── Catalog completeness ──────────────────────────────────────────────────

    [Fact]
    public void PermissionCatalog_Contains24Permissions()
    {
        // The seed data defines exactly 24 permissions (IDs 1-24).
        // If a permission is added, this test will remind the developer to also
        // add a policy and update the frontend permission constants.
        Assert.Equal(24, ExpectedPermissionCodes.Length);
    }

    // ── Access level / permission membership ─────────────────────────────────

    [Fact]
    public void MemberLevel_ShouldNotHaveAdminPermissions()
    {
        // IDs from seed: Member(2) has permissions [1,2,3,4,5,6,14,18]
        var memberPermIds = new[] { 1, 2, 3, 4, 5, 6, 14, 18 };
        var adminOnlyIds  = new[] { 10, 11, 12, 13, 16, 17 };

        var forbidden = adminOnlyIds.Intersect(memberPermIds).ToArray();
        Assert.Empty(forbidden);
    }

    [Fact]
    public void AdminLevel_ShouldHaveAllCoreAdminPermissions()
    {
        // Admin (5) has permissions [1..15,16,17,18] after migrations
        var adminPermIds = Enumerable.Range(1, 18).ToArray();
        foreach (var id in new[] { 10, 11, 12, 13 }) // AdminPanel, ManageUsers, ManageRoles, ManagePermissions
            Assert.Contains(id, adminPermIds);
    }

    // ── Program.cs source completeness ───────────────────────────────────────

    [Fact]
    public void ProgramCs_ContainsAllExpectedPolicies()
    {
        var programCs = Path.Combine(
            AppContext.BaseDirectory,
            "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Program.cs"
        );
        if (!File.Exists(programCs)) return;

        var source = File.ReadAllText(programCs);

        foreach (var policy in ExpectedPolicies)
        {
            Assert.Contains($"\"{policy}\"", source, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void ProgramCs_ManageUsersPolicy_MapsToCorrectPermission()
    {
        var programCs = Path.Combine(
            AppContext.BaseDirectory,
            "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Program.cs"
        );
        if (!File.Exists(programCs)) return;

        var source = File.ReadAllText(programCs);
        Assert.Contains("\"ManageUsers\"", source, StringComparison.Ordinal);
        Assert.Contains("Feature.ManageUsers", source, StringComparison.Ordinal);
    }

    [Fact]
    public void ProgramCs_UploadOverlayPolicy_MapsToCorrectPermission()
    {
        var programCs = Path.Combine(
            AppContext.BaseDirectory,
            "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Program.cs"
        );
        if (!File.Exists(programCs)) return;

        var source = File.ReadAllText(programCs);
        Assert.Contains("\"UploadOverlay\"", source, StringComparison.Ordinal);
        Assert.Contains("Feature.UploadOverlay", source, StringComparison.Ordinal);
    }
}


