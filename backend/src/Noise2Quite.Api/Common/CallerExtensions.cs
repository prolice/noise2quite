using System.Security.Claims;

namespace Noise2Quite.Api;

public static class CallerExtensions
{
    /// <summary>Account that makes the request, null for a visitor.</summary>
    public static string? Id(this ClaimsPrincipal user)
        => user.Identity?.IsAuthenticated == true
            ? user.FindFirstValue(ClaimTypes.NameIdentifier) ?? user.FindFirstValue("sub") : null;
}
