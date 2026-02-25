using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Fetches the METAR observation for the active airport every
/// <see cref="MetarOptions.RefreshIntervalMinutes"/> minutes from
/// aviationweather.gov and makes it available to the rest of the application.
///
/// This service:
///   • Runs as an <see cref="IHostedService"/> background loop.
///   • Exposes the latest parsed <see cref="MetarObservation"/> via
///     <see cref="Current"/> (null until the first successful fetch).
///   • Exposes a <see cref="CurrentMeteo"/> property consumed by
///     <see cref="VirtualNoiseComputerService"/> to inject wind into the
///     acoustic propagation model.
/// </summary>
public sealed class MetarService : IHostedService, IDisposable
{
    private readonly HttpClient                 _http;
    private readonly MetarOptions               _opts;
    private readonly AirportSwitchService       _airports;
    private readonly ILogger<MetarService>      _log;

    private Timer?             _timer;
    private MetarObservation?  _current;
    private readonly SemaphoreSlim _lock = new(1, 1);

    private static readonly JsonSerializerOptions _json = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    public MetarService(
        HttpClient              http,
        IOptions<MetarOptions>  opts,
        AirportSwitchService    airports,
        ILogger<MetarService>   log)
    {
        _http     = http;
        _opts     = opts.Value;
        _airports = airports;
        _log      = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>Latest parsed METAR observation, or null while not yet fetched.</summary>
    public MetarObservation? Current => _current;

    /// <summary>
    /// Latest wind conditions ready for injection into the noise model.
    /// Returns a zero-wind meteo when no METAR is available.
    /// </summary>
    public Meteo CurrentMeteo => _current?.ToMeteo() ?? new Meteo();

    // ─── IHostedService ───────────────────────────────────────────────────────

    public Task StartAsync(CancellationToken ct)
    {
        var intervalMs = (int)TimeSpan.FromMinutes(_opts.RefreshIntervalMinutes).TotalMilliseconds;
        // Fetch immediately on startup (dueTime = 0), then repeat every N minutes.
        _timer = new Timer(
            state => { _ = FetchAsync(CancellationToken.None); },
            null,
            dueTime:  0,
            period:   intervalMs);
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken ct)
    {
        _timer?.Change(Timeout.Infinite, 0);
        return Task.CompletedTask;
    }

    public void Dispose() => _timer?.Dispose();

    // ─── Manual refresh ───────────────────────────────────────────────────────

    /// <summary>
    /// Forces an immediate refresh (e.g. after an airport switch).
    /// Returns the new observation, or null on failure.
    /// </summary>
    public async Task<MetarObservation?> RefreshAsync(string? icaoOverride = null, CancellationToken ct = default)
    {
        await FetchAsync(ct, icaoOverride);
        return _current;
    }

    // ─── Internal fetch ───────────────────────────────────────────────────────

    private async Task FetchAsync(CancellationToken ct, string? icaoOverride = null)
    {
        // Resolve ICAO: override > config default > active airport
        var icao = (!string.IsNullOrWhiteSpace(icaoOverride) ? icaoOverride
                  : !string.IsNullOrWhiteSpace(_opts.DefaultIcao) ? _opts.DefaultIcao
                  : _airports.Current?.Icao)
                  ?.Trim().ToUpperInvariant();

        if (string.IsNullOrWhiteSpace(icao))
        {
            _log.LogDebug("[METAR] No ICAO configured – skipping fetch.");
            return;
        }

        var url = $"https://aviationweather.gov/api/data/metar" +
                  $"?ids={Uri.EscapeDataString(icao)}&format=json&hours=2";

        _log.LogDebug("[METAR] Fetching {Url}", url);

        try
        {
            var rows = await _http.GetFromJsonAsync<List<MetarApiRow>>(url, _json, ct);
            if (rows is null || rows.Count == 0)
            {
                _log.LogWarning("[METAR] No data returned for {Icao}.", icao);
                return;
            }

            // Most recent first (aviationweather returns newest at index 0)
            var obs = MetarObservation.FromApiRow(rows[0]);

            await _lock.WaitAsync(ct);
            try { _current = obs; }
            finally { _lock.Release(); }

            _log.LogInformation(
                "[METAR] {Icao}: {Temp}°C, wind {Wdir}° at {Wspd} kt, {Label}",
                icao, obs.Temp, obs.Wdir, obs.Wspd, obs.WeatherLabel);
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[METAR] Fetch failed for {Icao}.", icao);
        }
    }
}

