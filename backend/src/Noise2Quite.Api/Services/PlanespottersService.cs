using Microsoft.Extensions.Caching.Memory;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Server-side proxy for the Planespotters public photo API.
///
/// Benefits of proxying server-side:
///   • No CORS issues for the browser.
///   • In-memory cache avoids hammering the upstream API for the same ICAO.
///   • Single point to add rate-limiting or a fallback in future.
///
/// Endpoint: GET https://api.planespotters.net/pub/photos/hex/{ICAO24}
/// </summary>
public sealed class PlanespottersService
{
    private readonly IHttpClientFactory                      _clients;
    private readonly ILogger<PlanespottersService>          _log;

    /// <summary>icao24 (upper) → photo, or null when there is none.</summary>
    private readonly MemoryCache _cache = new(new MemoryCacheOptions { SizeLimit = 2000 });

    private static readonly JsonSerializerOptions _json = new()
    {
        PropertyNameCaseInsensitive = true,
        // Planespotters uses snake_case
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public PlanespottersService(IHttpClientFactory clients, ILogger<PlanespottersService> log)
    {
        _clients = clients;
        _log  = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Returns the first available photo for the given ICAO24 hex code,
    /// or <c>null</c> when no photo is found or the request fails.
    /// Kept for a day, or for an hour when there is no photo.
    /// </summary>
    public async Task<PlanePhotoResponse?> GetPhotoAsync(
        string icao24, CancellationToken ct = default)
    {
        var key = icao24.ToUpperInvariant();

        if (_cache.TryGetValue(key, out PlanePhotoResponse? cached))
        {
            _log.LogDebug("[Planespotters] Cache hit for {Icao24}.", key);
            return cached;
        }

        var url = $"https://api.planespotters.net/pub/photos/hex/{key}";
        PlanespottersResponse? raw;

        try
        {
            raw = await _clients.CreateClient(nameof(PlanespottersService)).GetFromJsonAsync<PlanespottersResponse>(url, _json, ct);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Planespotters] Request failed for {Icao24}.", key);
            return null;   // do NOT cache failures – allow retry on next request
        }

        var first = raw?.Photos?.FirstOrDefault();
        if (first is null)
        {
            _log.LogDebug("[Planespotters] No photo found for {Icao24}.", key);
            Keep(key, null, TimeSpan.FromHours(1));
            return null;
        }

        var photo = new PlanePhotoResponse(
            ThumbnailSrc: first.ThumbnailLarge?.Src
                       ?? first.Thumbnail?.Src
                       ?? string.Empty,
            Link:         first.Link
                       ?? $"https://www.planespotters.net/search?q={key}",
            Photographer: first.Photographer ?? "Unknown",
            AircraftReg:  first.Aircraft?.Reg,
            AircraftType: first.Aircraft?.Type?.Icao,
            Airline:      first.Airline?.Name
        );

        Keep(key, photo, TimeSpan.FromDays(1));
        _log.LogInformation(
            "[Planespotters] Photo fetched for {Icao24} – {Reg} by {Photographer}.",
            key, photo.AircraftReg ?? "?", photo.Photographer);

        return photo;
    }

    private void Keep(string key, PlanePhotoResponse? photo, TimeSpan duration)
        => _cache.Set(key, photo, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = duration });
}
