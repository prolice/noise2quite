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
///   • Runs as a <see cref="BackgroundService"/> loop, and asks again sooner after a failure.
///   • Forgets a report older than <see cref="MetarOptions.MaxAgeMinutes"/> minutes.
///   • Exposes the latest parsed <see cref="MetarObservation"/> via
///     <see cref="Current"/> (null until the first successful fetch).
///   • Exposes a <see cref="CurrentMeteo"/> property consumed by
///     <see cref="VirtualNoiseComputerService"/> for the absorption of
///     sound by the air.
/// </summary>
public sealed class MetarService : BackgroundService
{
    private readonly IHttpClientFactory         _clients;
    private readonly MetarOptions               _opts;
    private readonly AirportSwitchService       _airports;
    private readonly ILogger<MetarService>      _log;

    private readonly TimeProvider               _clock;

    private static readonly TimeSpan CheckInterval = TimeSpan.FromMinutes(1);
    private long               _dueTicks;   // UTC
    private int                _failures;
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
        ILogger<MetarService>   log,
        TimeProvider?           clock = null)
    {
        _clients     = clients;
        _opts     = opts.Value;
        _airports = airports;
        _log      = log;
        _clock    = clock ?? TimeProvider.System;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>The latest report, only if it is about the active airport and still recent.</summary>
    private Report? Latest => _latest is { } r && r.Icao == _airports.Current.Icao
        && _clock.GetUtcNow() - r.Observation.ObservedAtUtc <= TimeSpan.FromMinutes(_opts.MaxAgeMinutes) ? r : null;

    /// <summary>Latest parsed METAR of the active airport, or null while there is no recent one.</summary>
    public MetarObservation? Current => Latest?.Observation;

    /// <summary>
    /// Temperature, humidity and pressure for the noise model. Empty when no recent METAR is available.
    /// </summary>
    public Meteo CurrentMeteo => Latest?.Meteo ?? NoWeather;

    // ─── Background loop ──────────────────────────────────────────────────────

    /// <summary>Asks as soon as a report is due, until the application stops.</summary>
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(CheckInterval, _clock);
        try
        {
            do
            {
                if (_clock.GetUtcNow().UtcTicks >= Volatile.Read(ref _dueTicks)) await FetchAsync(stoppingToken);
            }
            while (await timer.WaitForNextTickAsync(stoppingToken));
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
    }

    /// <summary>1, 2, 4, 8 minutes after a failure, never longer than the normal interval.</summary>
    private void ScheduleNext(bool succeeded)
    {
        _failures = succeeded ? 0 : _failures + 1;
        var normal = TimeSpan.FromMinutes(_opts.RefreshIntervalMinutes);
        var wait   = succeeded ? normal : TimeSpan.FromMinutes(Math.Pow(2, Math.Min(_failures - 1, 10)));
        Volatile.Write(ref _dueTicks, (_clock.GetUtcNow() + (wait < normal ? wait : normal)).UtcTicks);
    }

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
                ScheduleNext(succeeded: false);
                return;
            }

            // The airport changed while waiting: its own request decides what comes next.
            if (icao != _airports.Current.Icao) return;

            // Most recent first (aviationweather returns newest at index 0)
            var obs = MetarObservation.FromApiRow(rows[0], _clock.GetUtcNow());

            _latest = new Report(icao, obs, obs.ToMeteo());
            ScheduleNext(succeeded: true);

            _log.LogInformation(
                "[METAR] {Icao}: {Temp}°C, wind {Wdir}° at {Wspd} kt, {Label}",
                icao, obs.Temp, obs.Wdir, obs.Wspd, obs.WeatherLabel);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[METAR] Fetch failed for {Icao}.", icao);
            ScheduleNext(succeeded: false);
        }
    }
}

