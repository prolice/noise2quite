using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Fetches aircraft metadata from OpenSky:
///   GET /api/metadata/aircraft/icao/{icao24}
/// Returns typecode, model, operator, registration, manufacturer.
/// Cached per icao24 for 1 hour. Token reused from OpenSkyService.
/// </summary>
public sealed class OpenSkyMetadataService
{
    private readonly HttpClient                      _http;
    private readonly OpenSkyService                  _openSky;
    private readonly OpenSkyOptions                  _opts;
    private readonly ILogger<OpenSkyMetadataService> _log;

    private record CacheEntry(OpenSkyAircraftMetadata? Data, DateTimeOffset ExpiresAt);
    private readonly Dictionary<string, CacheEntry> _cache = new(StringComparer.OrdinalIgnoreCase);
    private readonly SemaphoreSlim _cacheLock = new(1, 1);
    private static readonly TimeSpan CacheTtl = TimeSpan.FromHours(1);

    private static readonly JsonSerializerOptions _json = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    public OpenSkyMetadataService(
        HttpClient                      http,
        OpenSkyService                  openSky,
        IOptions<OpenSkyOptions>        opts,
        ILogger<OpenSkyMetadataService> log)
    {
        _http    = http;
        _openSky = openSky;
        _opts    = opts.Value;
        _log     = log;
    }

    public async Task<OpenSkyAircraftMetadata?> GetMetadataAsync(
        string icao24, CancellationToken ct = default)
    {
        icao24 = icao24.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(icao24)) return null;

        await _cacheLock.WaitAsync(ct);
        try
        {
            if (_cache.TryGetValue(icao24, out var cached) && DateTimeOffset.UtcNow < cached.ExpiresAt)
                return cached.Data;
        }
        finally { _cacheLock.Release(); }

        var data = await FetchAsync(icao24, ct);

        await _cacheLock.WaitAsync(ct);
        try { _cache[icao24] = new CacheEntry(data, DateTimeOffset.UtcNow.Add(CacheTtl)); }
        finally { _cacheLock.Release(); }

        return data;
    }

    private async Task<OpenSkyAircraftMetadata?> FetchAsync(string icao24, CancellationToken ct)
    {
        await _openSky.WaitIfRateLimitedAsync("[Metadata]", ct);

        var url = $"{_opts.ApiBaseUrl.TrimEnd('/')}/metadata/aircraft/icao/{Uri.EscapeDataString(icao24)}";
        _log.LogDebug("[Metadata] GET {Url}", url);

        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        var token = await _openSky.TryGetTokenAsync(ct);
        if (token is not null)
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);

        HttpResponseMessage response;
        try { response = await _http.SendAsync(request, ct); }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Metadata] HTTP failed for {Icao24}.", icao24);
            return null;
        }

        _openSky.RecordRateLimitHeaders(response, "[Metadata]");

        if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;

        if (!response.IsSuccessStatusCode)
        {
            _log.LogWarning("[Metadata] HTTP {Status} for {Icao24}.", response.StatusCode, icao24);
            return null;
        }

        try
        {
            var meta = await response.Content.ReadFromJsonAsync<OpenSkyAircraftMetadata>(_json, ct);
            if (meta is not null)
                _log.LogInformation("[Metadata] {Icao24} → typecode={T} model={M} operator={O}",
                    icao24, meta.Typecode, meta.Model, meta.Operator);
            return meta;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[Metadata] Deserialize failed for {Icao24}.", icao24);
            return null;
        }
    }
}

