using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Proxies the OpenSky Network REST API.
///
/// Responsibilities:
///   1. Acquire an OAuth2 Bearer token via the client_credentials flow.
///   2. Cache the token until it expires (with a 30-second safety margin).
///   3. Fetch aircraft states for a given bounding box.
///   4. Fall back to unauthenticated requests if credentials are not configured.
///   5. Track the X-Rate-Limit-Remaining / X-Rate-Limit-Retry-After-Seconds
///      response headers and gate all outgoing requests when rate-limited.
/// </summary>
public sealed class OpenSkyService
{
    private readonly HttpClient      _http;
    private readonly OpenSkyOptions  _opts;
    private readonly ILogger<OpenSkyService> _log;

    // ─── Token cache ──────────────────────────────────────────────────────────
    private string?        _cachedToken;
    private DateTimeOffset _tokenExpiresAt = DateTimeOffset.MinValue;
    private readonly SemaphoreSlim _tokenLock = new(1, 1);

    private long _lastPollUtcTicks      = 0;
    private int  _lastAircraftCount     = 0;
    private long _totalPollCount        = 0;

    // Richer last-poll snapshot (written atomically via Interlocked on a reference)
    private volatile LastPollDetails? _lastPollDetails;

    // ─── Public stats ─────────────────────────────────────────────────────────

    /// <summary>Credits for the positions of the aircraft.</summary>
    public OpenSkyQuota StatesQuota   { get; }

    /// <summary>Credits for the details of a flight.</summary>
    public OpenSkyQuota FlightsQuota  { get; }

    /// <summary>Limits on the description of an aircraft.</summary>
    public OpenSkyQuota MetadataQuota { get; }

    /// <summary>Credits OpenSky gives per day: far fewer without an account.</summary>
    public int DailyCredits => HasCredentials ? 4000 : 400;

    private bool HasCredentials
        => !string.IsNullOrWhiteSpace(_opts.ClientId)
        && !string.IsNullOrWhiteSpace(_opts.ClientSecret)
        && _opts.ClientId != "YOUR_CLIENT_ID";

    /// <summary>UTC time of the last successful OpenSky poll (null = never polled).</summary>
    public DateTime? LastPollUtc
        => _lastPollUtcTicks == 0 ? null
         : new DateTime(Interlocked.Read(ref _lastPollUtcTicks), DateTimeKind.Utc);

    /// <summary>Number of aircraft in the last successful poll.</summary>
    public int LastAircraftCount => Volatile.Read(ref _lastAircraftCount);

    /// <summary>Total number of successful polls since startup.</summary>
    public long TotalPollCount => Interlocked.Read(ref _totalPollCount);

    /// <summary>Detailed stats of the most recent successful poll.</summary>
    public LastPollDetails? LastPoll => _lastPollDetails;

    private static readonly JsonSerializerOptions _jsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    public OpenSkyService(
        IHttpClientFactory       httpFactory,
        IOptions<OpenSkyOptions> opts,
        ILogger<OpenSkyService>  log)
    {
        _http = httpFactory.CreateClient("OpenSkyService");
        _opts = opts.Value;
        _log  = log;
        StatesQuota   = new("States", log);
        FlightsQuota  = new("Flights", log);
        MetadataQuota = new("Metadata", log);
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Returns all aircraft states visible inside the given bounding box.
    /// </summary>
    public async Task<TrafficResponse?> GetStatesAsync(
        double lamin, double lomin, double lamax, double lomax,
        CancellationToken ct = default)
    {
        await StatesQuota.WaitAsync(ct);

        // Use InvariantCulture (R = round-trip) to guarantee dot-decimal formatting.
        // Without this, a French/Belgian OS culture would produce "50,302" which
        // OpenSky rejects with a 400 NumberFormatException.
        var url = string.Format(
            System.Globalization.CultureInfo.InvariantCulture,
            "{0}/states/all?lamin={1:R}&lomin={2:R}&lamax={3:R}&lomax={4:R}&extended=1",
            _opts.ApiBaseUrl.TrimEnd('/'), lamin, lomin, lamax, lomax);

        using var request = new HttpRequestMessage(HttpMethod.Get, url);

        // Attach Bearer token if credentials are configured
        var token = await TryGetTokenAsync(ct);
        if (token is not null)
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        else
            _log.LogDebug("[OpenSky] No token – attempting unauthenticated request.");

        HttpResponseMessage response;
        try
        {
            response = await _http.SendAsync(request, ct);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[OpenSky] HTTP request failed.");
            return null;
        }

        StatesQuota.Record(response);

        if (!response.IsSuccessStatusCode)
        {
            var body = await response.Content.ReadAsStringAsync(ct);
            _log.LogWarning("[OpenSky] API returned {Status}: {Body}", response.StatusCode, body);
            return null;
        }

        OpenSkyStatesResponse? raw;
        try
        {
            raw = await response.Content.ReadFromJsonAsync<OpenSkyStatesResponse>(_jsonOpts, ct);
        }
        catch (Exception ex)
        {
            _log.LogError(ex, "[OpenSky] Failed to deserialize response.");
            return null;
        }

        if (raw is null) return null;

        var aircraft = (raw.States ?? [])
            .Select(AircraftState.TryParse)
            .Where(a => a is not null && a.Latitude.HasValue && a.Longitude.HasValue)
            .Cast<AircraftState>()
            .ToList();

        // Record poll stats
        var polledAt = DateTime.UtcNow;
        Interlocked.Exchange(ref _lastPollUtcTicks, polledAt.Ticks);
        Volatile.Write(ref _lastAircraftCount, aircraft.Count);
        Interlocked.Increment(ref _totalPollCount);

        _lastPollDetails = new LastPollDetails(
            PollUtc:              polledAt,
            RawAircraftCount:     aircraft.Count,
            Lamin: lamin, Lomin: lomin, Lamax: lamax, Lomax: lomax,
            DurationMs:           0   // filled below if needed, left 0 for now
        );

        return new TrafficResponse(
            Timestamp: raw.Time ?? (int)DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            Aircraft:  aircraft
        );
    }

    // ─── Token acquisition ────────────────────────────────────────────────────

    /// <summary>
    /// Returns a valid Bearer token, refreshing it when expired.
    /// Returns null if credentials are not configured or the request fails.
    /// Internal so sibling services (e.g. OpenSkyFlightInfoService) can reuse the cache.
    /// </summary>
    internal async Task<string?> TryGetTokenAsync(CancellationToken ct)
    {
        if (!HasCredentials)
        {
            return null; // credentials not configured
        }

        // Fast path – return cached token if still valid
        if (_cachedToken is not null && DateTimeOffset.UtcNow < _tokenExpiresAt)
            return _cachedToken;

        await _tokenLock.WaitAsync(ct);
        try
        {
            // Double-checked locking
            if (_cachedToken is not null && DateTimeOffset.UtcNow < _tokenExpiresAt)
                return _cachedToken;

            _log.LogDebug("[OpenSky] Requesting new access token.");

            var form = new Dictionary<string, string>
            {
                ["grant_type"]    = "client_credentials",
                ["client_id"]     = _opts.ClientId,
                ["client_secret"] = _opts.ClientSecret,
            };

            using var tokenRequest = new HttpRequestMessage(HttpMethod.Post, _opts.TokenUrl)
            {
                Content = new FormUrlEncodedContent(form),
            };

            HttpResponseMessage tokenResponse;
            try
            {
                tokenResponse = await _http.SendAsync(tokenRequest, ct);
            }
            catch (Exception ex)
            {
                _log.LogError(ex, "[OpenSky] Token request failed.");
                return null;
            }

            if (!tokenResponse.IsSuccessStatusCode)
            {
                var err = await tokenResponse.Content.ReadAsStringAsync(ct);
                _log.LogWarning("[OpenSky] Token endpoint returned {Status}: {Err}",
                    tokenResponse.StatusCode, err);
                return null;
            }

            using var doc = await JsonDocument.ParseAsync(
                await tokenResponse.Content.ReadAsStreamAsync(ct), cancellationToken: ct);

            var root = doc.RootElement;
            _cachedToken = root.GetProperty("access_token").GetString();

            var expiresIn = root.TryGetProperty("expires_in", out var expEl)
                ? expEl.GetInt32()
                : 300; // default 5 min if not provided

            // Subtract 30-second safety margin
            _tokenExpiresAt = DateTimeOffset.UtcNow.AddSeconds(expiresIn - 30);

            _log.LogInformation("[OpenSky] Token acquired, expires in {Sec}s.", expiresIn);
            return _cachedToken;
        }
        finally
        {
            _tokenLock.Release();
        }
    }

    /// <summary>
    /// Called by <see cref="TrafficPollerService"/> after trajectory filtering
    /// to enrich the last-poll snapshot with valid/outlier counts.
    /// </summary>
    public void RecordValidCounts(int validAirborne, int outliers)
    {
        var current = _lastPollDetails;
        if (current is not null)
            _lastPollDetails = current with
            {
                ValidAirborneCount = validAirborne,
                OutlierCount       = outliers,
            };
    }
}

/// <summary>Snapshot of one completed OpenSky poll, exposed via /api/traffic/stats.</summary>
public sealed record LastPollDetails(
    DateTime PollUtc,
    int      RawAircraftCount,
    double   Lamin, double Lomin, double Lamax, double Lomax,
    long     DurationMs)
{
    /// <summary>Updated by TrafficPollerService after outlier filtering.</summary>
    public int ValidAirborneCount { get; init; } = -1;
    /// <summary>Updated by TrafficPollerService after outlier filtering.</summary>
    public int OutlierCount       { get; init; } = -1;
}

