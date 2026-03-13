using Microsoft.AspNetCore.Authorization;

namespace Noise2Quite.Api.Services.Identity;

/// <summary>
/// Custom authorization requirement for feature-level permissions.
/// Works with <see cref="PermissionAuthorizationHandler"/>.
/// </summary>
public sealed class PermissionRequirement : IAuthorizationRequirement
{
    public string PermissionCode { get; }
    public PermissionRequirement(string permissionCode) => PermissionCode = permissionCode;
}

/// <summary>
/// Evaluates <see cref="PermissionRequirement"/> against the user's JWT claims.
/// Permissions are embedded as repeated "permission" claims in the access token.
/// </summary>
public sealed class PermissionAuthorizationHandler : AuthorizationHandler<PermissionRequirement>
{
    protected override Task HandleRequirementAsync(
        AuthorizationHandlerContext context,
        PermissionRequirement requirement)
    {
        var permissions = context.User.FindAll("permission").Select(c => c.Value);

        if (permissions.Contains(requirement.PermissionCode))
            context.Succeed(requirement);

        return Task.CompletedTask;
    }
}

