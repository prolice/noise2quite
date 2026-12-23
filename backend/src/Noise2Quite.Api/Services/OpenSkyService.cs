using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Requests to the OpenSky Network, with the account when there is one. Nothing waits for new
/// credits: a request that would be refused is not sent and gives no answer.
/// </summary>
public sealed class OpenSkyService
{
    private readonly IHttpClientFactory      _clients;
    private readonly OpenSkyOptions          _opts;
    private readonly ILogger<OpenSkyService> _log;

    private string?        _cachedToken;
    private DateTimeOffset _tokenExpiresAt = DateTimeOffset.MinValue;
    private readonly SemaphoreSlim _tokenLock = new(1, 1);

    public OpenSkyService(IHttpClientFactory clients, IOptions<OpenSkyOptions> opts, ILogger<OpenSkyService> log)
    {
        _clients = clients;
        _opts    = opts.Value;
        _log     = log;
        StatesQuota  = new("OpenSky states", log);
        FlightsQuota = new("OpenSky flights", log);
    }

    /// <summary>Credits for the positions of the aircraft.</summary>
    public RequestQuota StatesQuota  { get; }

    /// <summary>Credits for the details of a flight.</summary>
    public RequestQuota FlightsQuota { get; }

    /// <summary>Credits OpenSky gives per day: far fewer without an account.</summary>
    public int DailyCredits => HasCredentials ? 4000 : 400;

    private bool HasCredentials
        => !string.IsNullOrWhiteSpace(_opts.ClientId)
        && !string.IsNullOrWhiteSpace(_opts.ClientSecret)
        && _opts.ClientId != "YOUR_CLIENT_ID";

    /// <summary>Aircraft inside the box, or null when OpenSky does not answer.</summary>
    public async Task<IReadOnlyList<AircraftState>?> GetStatesAsync(
        double lamin, double lomin, double lamax, double lomax, CancellationToken ct = default)
    {
        // Invariant culture: OpenSky refuses "50,302".
        var raw = await GetAsync<OpenSkyStatesResponse>(string.Create(CultureInfo.InvariantCulture,
            $"/states/all?lamin={lamin:R}&lomin={lomin:R}&lamax={lamax:R}&lomax={lomax:R}&extended=1"), StatesQuota, ct);

        return raw is null ? null : (raw.States ?? [])
            .Select(AircraftState.TryParse)
            .OfType<AircraftState>()
            .Where(a => a.Latitude.HasValue && a.Longitude.HasValue)
            .ToList();
    }

    /// <summary>The answer to a request, or null when there is none for any reason.</summary>
    internal async Task<T?> GetAsync<T>(string path, RequestQuota quota, CancellationToken ct) where T : class
    {
        if (quota.IsLimited) return null;
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, _opts.ApiBaseUrl.TrimEnd('/') + path);
            if (HasCredentials)
            {
                // Not without the account: the few anonymous credits would be spent unnoticed.
                if (await TokenAsync(ct) is not { } token) return null;
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            }

            using var response = await _clients.CreateClient(nameof(OpenSkyService)).SendAsync(request, ct);
            quota.Record(response);
            if (response.IsSuccessStatusCode) return await response.Content.ReadFromJsonAsync<T>(ct);

            if (response.StatusCode == HttpStatusCode.Unauthorized) _cachedToken = null;
            _log.LogWarning("[OpenSky] {Path} returned {Status}.", path.Split('?')[0], response.StatusCode);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            _log.LogError(ex, "[OpenSky] {Path} failed.", path.Split('?')[0]);
        }
        return null;
    }

    /// <summary>The access token, renewed when it expires. Null when OpenSky refuses to give one.</summary>
    private async Task<string?> TokenAsync(CancellationToken ct)
    {
        await _tokenLock.WaitAsync(ct);
        try
        {
            if (_cachedToken is not null && DateTimeOffset.UtcNow < _tokenExpiresAt) return _cachedToken;

            using var form = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"]    = "client_credentials",
                ["client_id"]     = _opts.ClientId,
                ["client_secret"] = _opts.ClientSecret,
            });
            using var response = await _clients.CreateClient(nameof(OpenSkyService)).PostAsync(_opts.TokenUrl, form, ct);
            if (!response.IsSuccessStatusCode)
            {
                _log.LogError("[OpenSky] The account was refused ({Status}).", response.StatusCode);
                return null;
            }

            using var doc = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
            var seconds   = doc.RootElement.TryGetProperty("expires_in", out var e) ? e.GetInt32() : 300;
            _cachedToken    = doc.RootElement.GetProperty("access_token").GetString();
            _tokenExpiresAt = DateTimeOffset.UtcNow.AddSeconds(seconds - 30);
            return _cachedToken;
        }
        finally
        {
            _tokenLock.Release();
        }
    }
}
