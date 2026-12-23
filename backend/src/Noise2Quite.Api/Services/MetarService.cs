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
///     <see cref="VirtualNoiseComputerService"/> for the absorption of
///     sound by the air.
/// </summary>
public sealed class MetarService : IHostedService, IDisposable
{
    private readonly IHttpClientFactory         _clients;
    private readonly MetarOptions               _opts;
    private readonly AirportSwitchService       _airports;
    private readonly ILogger<MetarService>      _log;

    private Timer?             _timer;
    private static readonly Meteo NoWeather = new();
    private sealed record Report(string Icao, MetarObservation Observation, Meteo Meteo);
    private volatile Report?   _latest;

    private static readonly JsonSerializerOptions _json = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    public MetarService(
        IHttpClientFactory      clients,
        IOptions<MetarOptions>  opts,
        AirportSwitchService    airports,
        ILogger<MetarService>   log)
    {
        _clients     = clients;
        _opts     = opts.Value;
        _airports = airports;
        _log      = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>The latest report, only if it is about the active airport.</summary>
    private Report? Latest => _latest is { } r && r.Icao == _airports.Current.Icao ? r : null;

    /// <summary>Latest parsed METAR of the active airport, or null while not yet fetched.</summary>
    public MetarObservation? Current => Latest?.Observation;

    /// <summary>
    /// Temperature, humidity and pressure for the noise model. Empty when no METAR is available.
    /// </summary>
    public Meteo CurrentMeteo => Latest?.Meteo ?? NoWeather;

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
    public async Task<MetarObservation?> RefreshAsync(CancellationToken ct = default)
    {
        await FetchAsync(ct);
        return Current;
    }

    // ─── Internal fetch ───────────────────────────────────────────────────────

    private async Task FetchAsync(CancellationToken ct)
    {
        var icao = _airports.Current.Icao;

        var url = $"https://aviationweather.gov/api/data/metar" +
                  $"?ids={Uri.EscapeDataString(icao)}&format=json&hours=2";

        _log.LogDebug("[METAR] Fetching {Url}", url);

        try
        {
            var rows = await _clients.CreateClient(nameof(MetarService)).GetFromJsonAsync<List<MetarApiRow>>(url, _json, ct);
            if (rows is null || rows.Count == 0)
            {
                _log.LogWarning("[METAR] No data returned for {Icao}.", icao);
                return;
            }

            // Most recent first (aviationweather returns newest at index 0)
            var obs = MetarObservation.FromApiRow(rows[0]);

            _latest = new Report(icao, obs, obs.ToMeteo());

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

