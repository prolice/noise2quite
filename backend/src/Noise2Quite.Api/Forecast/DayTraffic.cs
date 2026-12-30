using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Forecast;

/// <summary>Wind of one hour: from where it blows, as a vector, so that hours can be averaged (kt).</summary>
/// <param name="East">Part that comes from the east. Zero, like the other, for a variable wind.</param>
public sealed record HourWind(double East, double North)
{
    public static HourWind? Of(double? fromDeg, double? speedKt, bool variable)
        => speedKt is not { } kt ? null
         : variable || kt == 0 ? new(0, 0)
         : fromDeg is { } d ? new(kt * Math.Sin(d * Math.PI / 180), kt * Math.Cos(d * Math.PI / 180)) : null;

    /// <summary>What an aircraft that takes off in this direction has in the face (kt). Negative: in the back.</summary>
    public double Along(double runwayDeg) => East * Math.Sin(runwayDeg * Math.PI / 180) + North * Math.Cos(runwayDeg * Math.PI / 180);
}

/// <summary>What one station heard: the passes by flow (see <see cref="DayTraffic"/>), and by hour.</summary>
/// <param name="Series">Of the station as it was: at another place, or with other settings, the past says nothing.</param>
public sealed record StationTraffic(string Series, int[] Flows, int[] Hours, int[] OtherHours);

/// <summary>
/// What a past day says for the forecast. Hours are those of the airport, 0 to 23.
/// A flow is a kind of movement in one runway direction: 0 and 1, arrivals and departures of the first direction; 2 and 3, of the other.
/// </summary>
/// <param name="Known">The traffic of the whole hour was received.</param>
/// <param name="Moves">Movements by hour, then by flow.</param>
public sealed record DayTraffic(bool[] Known, int[][] Moves, HourWind?[] Wind, Dictionary<string, StationTraffic> Stations)
{
    public const int Flows = 4;
    public static int Flow(bool departure, int end) => 2 * end + (departure ? 1 : 0);

    /// <param name="runway">The main one. Traffic of the others counts for the nearest direction.</param>
    public static DayTraffic Of(ActiveAirport airport, DateOnly date, HistoryPeriod period, Runway runway, IEnumerable<(string Series, StationNoise Noise)> stations)
    {
        var (from, to) = TrackHistoryService.PeriodOf(airport, date);
        var zone  = TrackHistoryService.Zone(airport);
        int HourOf(long utc) => TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(utc), zone).Hour;
        static long Unix(DateTime utc) => new DateTimeOffset(DateTime.SpecifyKind(utc, DateTimeKind.Utc)).ToUnixTimeSeconds();

        var known = Enumerable.Repeat(true, 24).ToArray();
        for (var at = from; at < to; at += 900)
            if (period.Gaps.Any(g => g.FromUtc < at + 900 && g.ToUtc > at)) known[HourOf(at)] = false;

        var flows = new Dictionary<FlightTrack, int>();
        var moves = Enumerable.Range(0, 24).Select(_ => new int[Flows]).ToArray();
        foreach (var t in period.Tracks)
        {
            if (FlowOf(t, runway) is not { } flow) continue;
            flows[t] = flow;
            // On the runway: when an arrival ends, when a departure starts.
            var utc = t.Kind == TrackKind.Departure ? t.StartUtc : t.EndUtc;
            if (utc >= from && utc < to) moves[HourOf(utc)][flow]++;
        }

        var wind = new HourWind?[24];
        foreach (var hour in PastWeather.Observe(airport.Icao, period.Weather)
                     .Select(o => (Utc: o.ObservedAtUtc.ToUnixTimeSeconds(), Wind: HourWind.Of(o.Wdir, o.Wspd, o.WdirVariable)))
                     .Where(o => o.Wind is not null && o.Utc >= from && o.Utc < to).GroupBy(o => HourOf(o.Utc)))
            wind[hour.Key] = new(hour.Average(o => o.Wind!.East), hour.Average(o => o.Wind!.North));

        var flightOf = NoiseLinks.Finder(period.Tracks);
        var heard    = new Dictionary<string, StationTraffic>();
        foreach (var (series, noise) in stations)
        {
            var of = new StationTraffic(series, new int[Flows], new int[24], new int[24]);
            foreach (var pass in noise.Levels.Passes)
            {
                var hour = HourOf(Unix(pass.LoudestUtc));
                of.Hours[hour]++;
                if (flightOf(pass) is { } flight && flows.TryGetValue(flight, out var flow)) of.Flows[flow]++; else of.OtherHours[hour]++;
            }
            heard[noise.PointId] = of;
        }
        return new DayTraffic(known, moves, wind, heard);
    }

    /// <summary>Null for a flight that is neither an arrival nor a departure, or that does not say its direction near the runway.</summary>
    private static int? FlowOf(FlightTrack t, Runway runway)
    {
        if (t.Kind is not (TrackKind.Arrival or TrackKind.Departure)) return null;
        var points = TrackPoints.Read(t.Points, t.StartUtc);
        var near   = t.Kind == TrackKind.Departure ? points.Take(5) : points.TakeLast(5);
        double east = 0, north = 0;
        foreach (var p in near)
            if (p.TrackDeg is { } d) { east += Math.Sin(d * Math.PI / 180); north += Math.Cos(d * Math.PI / 180); }
        if (east == 0 && north == 0) return null;
        return Flow(t.Kind == TrackKind.Departure, east * runway.Along.X + north * runway.Along.Y >= 0 ? 0 : 1);
    }
}
