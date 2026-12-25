using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <param name="Runways">Both ends of each one, as latitude and longitude.</param>
/// <param name="Days">Complete days that can be asked, up to yesterday.</param>
public sealed record AirportReportHead(
    string Airport, string Name, string Timezone, double Lat, double Lon, IReadOnlyList<double[]> Runways,
    IReadOnlyList<DateOnly> Days, IReadOnlyList<ReportStation> Stations);
public sealed record ReportStation(string Id, string Name, double Lat, double Lon, double HalfAngleDeg, double LengthKm, StationSettings Settings);

/// <param name="Stations">Only those whose noise of this day is computed.</param>
/// <param name="Events">Flights heard at 45 dB(A) or more at one station at least.</param>
public sealed record AirportReportDay(
    DateOnly Date, double Recorded, int Flights, IReadOnlyList<StationDay> Stations, IReadOnlyList<FlightEvent> Events, NoiseDayLinks Links);

/// <param name="Energy">Sum of 10^(L/10) over the seconds of each hour of the day at the airport, 24 values.</param>
/// <param name="Seconds">Those with traffic data, heard or silent.</param>
/// <param name="Above">Passes that reach each of <see cref="AirportReportService.Thresholds"/>: day, evening, night.</param>
public sealed record StationDay(string Id, IReadOnlyList<double> Energy, IReadOnlyList<int> Seconds, double? Lmax_dB, int Passes, IReadOnlyList<int[]> Above);

/// <param name="StationId">Where it was the loudest.</param>
/// <param name="Stations">Number of stations that heard it.</param>
public sealed record FlightEvent(
    DateTime LoudestUtc, string Icao24, string? Callsign, string? Type, string? Kind, string StationId, double Lmax_dB, double Sel_dB, double Distance_m, int Stations);

/// <summary>
/// What the report of the whole airport needs, one day at a time so that nobody waits for a month
/// without a sign. It only reads what was computed in the night: nothing is computed again.
/// </summary>
public sealed class AirportReportService(
    TrackHistoryService history, INoiseDayStore noise, PointsDataService points, AirportSwitchService airports, AirportGround ground)
{
    public static readonly int[] Thresholds = [60, 65, 70, 75, 80];
    private const int Quarter = 900;

    public AirportReportHead Head()
    {
        var airport = airports.Current;
        var today   = TrackHistoryService.DateAt(airport, history.Now);
        var map     = ground.Of(airport.Icao);
        double[] Ends(Runway r)
        {
            var (a, b) = (map!.ToDegrees(r.Start), map.ToDegrees(r.At(r.Length)));
            return [a.Lat, a.Lon, b.Lat, b.Lon];
        }
        return new AirportReportHead(airport.Icao, airport.Name, airport.Timezone, airport.Lat, airport.Lon, map?.Runways.Select(Ends).ToList() ?? [],
            Enumerable.Range(1, history.MemberDays).Select(back => today.AddDays(-back)).Reverse().ToList(),
            Stations().Select(p =>
            {
                var cone = points.ConeOf(p);
                return new ReportStation(p.Id, p.Name, p.Lat, p.Lon, cone.HalfAngle_deg, cone.Length_km, p.Settings);
            }).ToList());
    }

    /// <summary>Null for a day that is not past, or no longer kept.</summary>
    public async Task<AirportReportDay?> DayAsync(DateOnly date, CancellationToken ct)
    {
        var airport = airports.Current;
        var today   = TrackHistoryService.DateAt(airport, history.Now);
        if (date >= today || date < today.AddDays(-history.MemberDays)) return null;

        var (from, to) = TrackHistoryService.PeriodOf(airport, date);
        var reading = Stations().Select(async p => (p.Id, Data: await noise.ReadDetailAsync(points.SeriesOf(airport.Icao, p), date, ct))).ToList();
        var period  = await history.ReadAsync(airport, from, to, ct);
        var known   = (await Task.WhenAll(reading)).Where(r => r.Data is not null).Select(r => PastNoiseService.Unpack(r.Data!) with { PointId = r.Id }).ToList();

        var zone    = TimeZoneInfo.FindSystemTimeZoneById(airport.Timezone.Length > 0 ? airport.Timezone : "UTC");
        int HourOf(long utc) => TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(utc), zone).Hour;
        var stations = known.Select(s => Sum(s, HourOf)).ToList();
        var lost     = period.Gaps.Sum(g => Math.Min(g.ToUtc, to) - Math.Max(g.FromUtc, from));
        var links    = NoiseLinks.Of(date, airport, period.Tracks, known);
        return new AirportReportDay(date, Math.Round(1 - lost / (double)(to - from), 4), links.Flights, stations, Events(period.Tracks, known), links);
    }

    private List<VirtualNoisePoint> Stations() => points.VisibleTo(null).Where(p => p.Enabled).ToList();

    private static StationDay Sum(StationNoise s, Func<long, int> hourOf)
    {
        var (energy, seconds) = (new double[24], new int[24]);
        // The local time moves by quarters of an hour at least.
        var length = (int)(s.ToUtc - s.FromUtc);
        var hours  = Enumerable.Range(0, (length + Quarter - 1) / Quarter).Select(q => hourOf(s.FromUtc + q * Quarter)).ToArray();
        for (var q = 0; q < hours.Length; q++)
        {
            var (a, b) = (s.FromUtc + q * Quarter, Math.Min(s.ToUtc, s.FromUtc + (q + 1) * Quarter));
            seconds[hours[q]] += (int)(b - a - s.Gaps.Sum(g => Math.Max(0, Math.Min(b, g.ToUtc) - Math.Max(a, g.FromUtc))));
        }
        double? top = null;
        foreach (var run in s.Runs)
            for (var i = 0; i < run.Lp_dB.Count; i++)
            {
                energy[hours[(run.First + i) / Quarter]] += Math.Pow(10, run.Lp_dB[i] / 10);
                if (top is null || run.Lp_dB[i] > top) top = run.Lp_dB[i];
            }
        var above = Thresholds.Select(t =>
        {
            var count = new int[3];
            foreach (var p in s.Levels.Passes.Where(p => p.Lmax_dB >= t)) count[PeriodOf(hourOf(Unix(p.LoudestUtc)))]++;
            return count;
        }).ToList();
        return new StationDay(s.PointId, energy, seconds, top, s.Levels.Passes.Count, above);
    }

    /// <summary>One flight heard at ten stations is one event.</summary>
    private static List<FlightEvent> Events(IReadOnlyList<FlightTrack> flights, IReadOnlyList<StationNoise> stations)
    {
        var flightOf = NoiseLinks.Finder(flights);
        return stations.SelectMany(s => s.Levels.Passes.Select(p => (Station: s.PointId, Pass: p, Flight: flightOf(p))))
            // Without its flight, a pass is only told from the next by the time.
            .GroupBy(x => (Icao: x.Pass.Icao24.ToLowerInvariant(), Start: x.Flight?.StartUtc ?? Unix(x.Pass.LoudestUtc) / 1800))
            .Select(g =>
            {
                var top = g.MaxBy(x => x.Pass.Lmax_dB);
                return new FlightEvent(top.Pass.LoudestUtc, top.Pass.Icao24, top.Pass.Callsign ?? top.Flight?.Callsign, top.Flight?.AircraftType, top.Flight?.Kind.ToString(),
                    top.Station, top.Pass.Lmax_dB, top.Pass.Sel_dB, top.Pass.Distance_m, g.Select(x => x.Station).Distinct().Count());
            }).OrderBy(e => e.LoudestUtc).ToList();
    }

    private static int  PeriodOf(int hour) => hour is >= 7 and < 19 ? 0 : hour is >= 19 and < 23 ? 1 : 2;
    private static long Unix(DateTime utc) => new DateTimeOffset(DateTime.SpecifyKind(utc, DateTimeKind.Utc)).ToUnixTimeSeconds();
}
