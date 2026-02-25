using System.Security.Claims;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// User endpoints – all require a valid Entra External ID Bearer token.
/// </summary>
public static class UserEndpoints
{
    public static IEndpointRouteBuilder MapUserEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/user")
                       .WithTags("User")
                       .WithOpenApi()
                       .RequireAuthorization("AuthenticatedUser");   // applies to ALL routes in the group

        // GET /api/user/profile
        group.MapGet("profile", GetProfile)
             .WithName("GetUserProfile")
             .WithSummary("Returns the authenticated user's basic profile claims.")
             .WithDescription(
                 "Requires a valid JWT Bearer token issued by Microsoft Entra External ID. " +
                 "Returns the sub, name, and email claims from the token. " +
                 "Use this endpoint to verify end-to-end authentication is working.")
             .Produces<UserProfileResponse>(200)
             .Produces(401);

        return app;
    }

    // ─── Handler ──────────────────────────────────────────────────────────────

    private static IResult GetProfile(ClaimsPrincipal user)
    {
        // Standard OIDC claims present in Entra External ID tokens
        var sub   = user.FindFirstValue(ClaimTypes.NameIdentifier)
                 ?? user.FindFirstValue("sub")
                 ?? "unknown";

        var name  = user.FindFirstValue(ClaimTypes.Name)
                 ?? user.FindFirstValue("name");

        var email = user.FindFirstValue(ClaimTypes.Email)
                 ?? user.FindFirstValue("email")
                 ?? user.FindFirstValue("preferred_username");

        return Results.Ok(new UserProfileResponse(
            Sub:       sub,
            Name:      name,
            Email:     email,
            IssuedAt:  DateTimeOffset.UtcNow
        ));
    }
}

/// <summary>Response body for GET /api/user/profile.</summary>
public sealed record UserProfileResponse(
    /// <summary>Subject identifier (unique user ID in Entra).</summary>
    string Sub,

    /// <summary>Display name from the token, if present.</summary>
    string? Name,

    /// <summary>Email address from the token, if present.</summary>
    string? Email,

    /// <summary>UTC timestamp of when this response was generated.</summary>
    DateTimeOffset IssuedAt
);

