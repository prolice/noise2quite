using System.Security.Claims;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// An account shows that it fetched the official charts of the airport itself, and an administrator says
/// which charts are asked for. See <see cref="RouteProofService"/>.
/// </summary>
public static class RouteProofEndpoints
{
    public sealed record DocumentsAsked(string? SourcePage, List<RouteDocument>? Documents);

    public static void MapRouteProofEndpoints(this IEndpointRouteBuilder app)
    {
        var mine = app.MapGroup("/api/user/route-proof").WithTags("User").RequireAuthorization("AuthenticatedUser");

        mine.MapGet("", async (RouteProofService proofs, AirportSwitchService airports, ClaimsPrincipal user, HttpContext http, CancellationToken ct) =>
            {
                http.Response.Headers.CacheControl = "private, no-store";
                return Results.Ok(await proofs.StateAsync(user.Id()!, airports.Current.Icao, ct));
            })
            .WithName("GetRouteProof").WithSummary("The charts asked for at the airport, and those this account already handed in.");

        mine.MapPost("", async (HttpRequest request, string? name, RouteProofService proofs, AirportSwitchService airports, ClaimsPrincipal user, CancellationToken ct) =>
            {
                if (request.ContentLength is > RouteProofService.MaxBytes) return Results.Json(new { error = "The file is too large." }, statusCode: 413);
                using var body = new MemoryStream();
                var buffer = new byte[65_536];
                for (int read; (read = await request.Body.ReadAsync(buffer, ct)) > 0;)
                {
                    if (body.Length + read > RouteProofService.MaxBytes) return Results.Json(new { error = "The file is too large." }, statusCode: 413);
                    body.Write(buffer, 0, read);
                }
                var (document, error) = await proofs.SubmitAsync(user.Id()!, airports.Current.Icao, body.ToArray(), name, DateTimeOffset.UtcNow, ct);
                return document is null
                    ? Results.BadRequest(new { error })
                    : Results.Ok(new { document, state = await proofs.StateAsync(user.Id()!, airports.Current.Icao, ct) });
            })
            .WithName("SendRouteProof").RequireRateLimiting(RateLimits.Expensive).Accepts<IFormFile>("application/pdf")
            .WithSummary("Hand in one chart, as the body of the request. It is recognised by its content and is not kept.");

        mine.MapDelete("", async (RouteProofService proofs, AirportSwitchService airports, ClaimsPrincipal user, CancellationToken ct) =>
            {
                await proofs.ForgetAsync(user.Id()!, airports.Current.Icao, ct);
                return Results.NoContent();
            })
            .WithName("ForgetRouteProof").WithSummary("Erase the receipts of this account: its access closes.");

        var admin = app.MapGroup("/api/admin/route-documents").WithTags("Admin").RequireAuthorization(Policies.AdminPanel)
            .AddEndpointFilter(async (context, next) =>
                await context.HttpContext.RequestServices.GetRequiredService<AdminGuard>().TokenIsCurrentAsync() ? await next(context) : Results.Unauthorized());

        admin.MapGet("", async (RouteProofService proofs, AirportSwitchService airports, CancellationToken ct) =>
            {
                var icao = airports.Current.Icao;
                var asked = await proofs.DocumentsAsync(icao, ct);
                return Results.Ok(new { airport = icao, asked?.SourcePage, documents = asked?.Documents ?? [], asked?.SetUtc, accounts = await proofs.AccountsAsync(icao, ct) });
            })
            .WithName("AdminRouteDocuments").WithSummary("The charts asked for at the airport, and how many accounts handed them all in.");

        admin.MapPut("", async (DocumentsAsked asked, RouteProofService proofs, AirportSwitchService airports, AdminGuard guard, CancellationToken ct) =>
            {
                if (RouteProofService.Clean(asked.SourcePage, asked.Documents, DateTimeOffset.UtcNow, out var error) is not { } clean) return Results.BadRequest(new { error });
                await proofs.SetDocumentsAsync(airports.Current.Icao, clean, ct);
                guard.Done("SetRouteDocuments", airports.Current.Icao, string.Join(' ', clean.Documents.Select(d => $"{d.Id}:{d.Sha256[..12]}")));
                return Results.Ok(new { accounts = await proofs.AccountsAsync(airports.Current.Icao, ct) });
            })
            .WithName("SetRouteDocuments").WithSummary("Say which charts an account must hand in. A changed fingerprint closes the access of those who sent the former file.");

        admin.MapDelete("", async (RouteProofService proofs, AirportSwitchService airports, AdminGuard guard, CancellationToken ct) =>
            {
                if (!await proofs.RemoveDocumentsAsync(airports.Current.Icao, ct)) return Results.NotFound();
                guard.Done("RemoveRouteDocuments", airports.Current.Icao);
                return Results.NoContent();
            })
            .WithName("RemoveRouteDocuments").WithSummary("Ask for no chart any more: the check closes for the accounts that needed them.");
    }
}
