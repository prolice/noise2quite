using System.Collections.Concurrent;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// The indicators of directive 2002/49/EC, from the aircraft noise recorded in the last 365 days.
///
/// Lden = 10·log₁₀[(12·10^(Lday/10) + 4·10^((Levening+5)/10) + 8·10^((Lnight+10)/10)) / 24], with the
/// day from 7 to 19 h, the evening from 19 to 23 h and the night from 23 to 7 h, local time.
/// Each level is a mean over the seconds that have data: time without data is unknown, not silent.
/// </summary>
public sealed class NoiseIndicatorService(
    PointsDataService points, AirportSwitchService airports, NoiseHistoryService history,
    ILogger<NoiseIndicatorService> log, INoiseArchive? archive = null, TimeProvider? time = null)
{
    private const int    PeriodDays     = 365;
    private const double MinDaysForYear = 330;
    private const int    PassesShown    = 20;
    private static readonly TimeSpan KeepArchive = TimeSpan.FromMinutes(30);

    private readonly TimeProvider _clock = time ?? TimeProvider.System;
    private readonly ConcurrentDictionary<string, (DateTimeOffset At, IReadOnlyList<NoiseHourTotal> Hours)> _archived = new();

    /// <summary>Null when there is no such point.</summary>
    public async Task<NoiseIndicators?> GetAsync(string pointId, CancellationToken ct)
    {
        var point = points.GetAllRaw().FirstOrDefault(p => p.Enabled && string.Equals(p.Id, pointId, StringComparison.OrdinalIgnoreCase));
        if (point is null) return null;

        var airport = airports.Current;
        var series  = NoiseSeries.Of(airport.Icao, point, points.ConeOf(point));
        var now     = _clock.GetUtcNow().UtcDateTime;
        var (recent, passes) = history.GetRecent(series, now);

        // The hours in memory are more recent than those saved, except just after a start.
        var hours = (await ArchivedAsync(series, now, ct)).Concat(recent)
            .GroupBy(h => h.StartUtc).Select(g => g.MaxBy(h => h.Seconds));

        return Compute(point.Id, airport, hours) with
        {
            Durable   = archive is not null,
            PassCount = passes.Count,
            Passes    = passes.OrderByDescending(p => p.StartUtc).Take(PassesShown).ToList(),
        };
    }

    private async Task<IReadOnlyList<NoiseHourTotal>> ArchivedAsync(string series, DateTime now, CancellationToken ct)
    {
        if (archive is null) return [];
        if (_archived.TryGetValue(series, out var kept) && _clock.GetUtcNow() - kept.At < KeepArchive) return kept.Hours;
        try
        {
            var hours = await archive.GetTotalsAsync(series, now.AddDays(-PeriodDays), ct);
            _archived[series] = (_clock.GetUtcNow(), hours);
            return hours;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            log.LogWarning(ex, "[NoiseIndicators] The storage does not answer; what is in memory is shown.");
            return kept.Hours ?? [];
        }
    }

    public static NoiseIndicators Compute(string pointId, ActiveAirport airport, IEnumerable<NoiseHourTotal> hours)
    {
        var zone = airport.Timezone.Length > 0 && TimeZoneInfo.TryFindSystemTimeZoneById(airport.Timezone, out var found)
            ? found : TimeZoneInfo.Utc;
        Span<double> energy  = stackalloc double[3];
        Span<double> seconds = stackalloc double[3];
        foreach (var h in hours)
        {
            // Middle of the hour: right for zones shifted by a half hour as well, to within that half hour.
            var period = TimeZoneInfo.ConvertTimeFromUtc(h.StartUtc.AddMinutes(30), zone).Hour switch
            {
                >= 7 and < 19  => 0,
                >= 19 and < 23 => 1,
                _              => 2,
            };
            energy[period]  += h.Energy;
            seconds[period] += h.Seconds;
        }

        double? lden = null;
        if (seconds[0] > 0 && seconds[1] > 0 && seconds[2] > 0)
            lden = Level((12 * energy[0] / seconds[0]
                         + 4 * energy[1] / seconds[1] * Math.Pow(10, 0.5)
                         + 8 * energy[2] / seconds[2] * 10) / 24);
        var days = (seconds[0] + seconds[1] + seconds[2]) / 86_400;

        return new NoiseIndicators(pointId, lden, WalloonZone(airport.Icao, lden),
            Period(energy[0], seconds[0]), Period(energy[1], seconds[1]), Period(energy[2], seconds[2]),
            Math.Round(days, 2), Partial: days < MinDaysForYear, Durable: false, PassCount: 0, Passes: []);
    }

    private static NoisePeriodLevel Period(double energy, double seconds)
        => new(seconds > 0 ? Level(energy / seconds) : null, Math.Round(seconds / 3600, 1));

    private static double? Level(double meanEnergy) => meanEnergy > 0 ? Math.Round(10 * Math.Log10(meanEnergy), 1) : null;

    /// <summary>
    /// Zones of the noise exposure plans of Charleroi and Liège, set by the Walloon law on noise abatement.
    /// The official ones come from a forecast over ten years, not from this value.
    /// </summary>
    public static string? WalloonZone(string icao, double? lden) => icao is not ("EBCI" or "EBLG") ? null : lden switch
    {
        null  => null,
        >= 70 => "A'",
        >= 66 => "B'",
        >= 61 => "C'",
        >= 56 => "D'",
        _     => "",
    };
}
