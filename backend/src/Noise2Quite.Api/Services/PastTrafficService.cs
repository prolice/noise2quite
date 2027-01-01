using Noise2Quite.Acoustics;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>A recorded flight with altitudes above sea level.</summary>
/// <param name="Points">In time order: the estimated climb from the runway, the record, the estimated landing.</param>
/// <param name="Before">How many of them, at the start, are estimated.</param>
/// <param name="After">How many of them, at the end, are estimated.</param>
public sealed record PastFlight(FlightTrack Track, IReadOnlyList<TrajectoryPoint> Points, int Before, int After);

/// <summary>
/// Where the recorded aircraft were at any instant: the replay and its noise use the same points.
///
/// The receivers lose the aircraft about 180 m above the runway, 50 s before the landing. The
/// missing part is added up to the stand (<see cref="FlightEndEstimator"/>): the stations under the
/// approach would otherwise never hear their loudest seconds. As in Live, a takeoff roll makes
/// noise; braking and taxiing are not modelled.
///
/// The positions are those received. The map can show them smoothed; the noise never uses that.
/// </summary>
public sealed class PastTrafficService(
    AltitudeService altitudes, VirtualNoiseComputerService computer, TrajectoryInterpolationService interpolator, TrafficKindService kinds,
    AirportGround grounds)
{
    /// <summary>Without a position for longer than this, the place is unknown. The same on the map.</summary>
    public const double MaxGapSeconds = 60;

    /// <summary>Only an aircraft this close to the ground is taken down to it.</summary>
    private const double MaxEstimatedHeight_m = 400, MaxEstimatedSeconds = 90;
    private const double Step = 10;

    public PastFlight Of(FlightTrack track, IReadOnlyList<WeatherReport> weather)
    {
        var points = TrackPoints.Read(track.Points, track.StartUtc).Zip(altitudes.OfPast(track, weather), (p, altitude) => new TrajectoryPoint(
            DateTime.UnixEpoch.AddSeconds(p.Utc), p.Lat, p.Lon, altitude, p.SpeedKt * 0.514444, p.TrackDeg,
            OnGround: false, IsOutlier: false, VerticalRateMs: p.VerticalRateFtMin * 0.00508)).ToList();
        if (points.Count == 0) return new PastFlight(track, points, 0, 0);

        var before = track.Kind is TrackKind.Departure or TrackKind.Local ? Missing(track, points, -1) : [];
        var after  = track.Kind is TrackKind.Arrival   or TrackKind.Local ? Missing(track, points, 1) : [];
        before.Reverse();
        return new PastFlight(track, [.. before, .. points, .. after], before.Count, after.Count);
    }

    /// <summary>After the last point (1) or before the first one (-1), up to the stand when it can be told.</summary>
    private List<TrajectoryPoint> Missing(FlightTrack track, List<TrajectoryPoint> points, int direction)
    {
        var end  = WithMotion(points, direction);
        var kind = kinds.Of(track.Icao24, onGround: false);
        if (kind is not (TrafficKind.Helicopter or TrafficKind.Balloon) && TrafficKindService.IsAircraft(kind) && grounds.Of(track.Airport) is { } map)
        {
            var airliner = kind <= TrafficKind.RegionalJet || kind is TrafficKind.QuadPropeller or TrafficKind.LargePropeller;
            var added = FlightEndEstimator.ToStand(end, direction, map, map.StandOf(track.Icao24, airliner), computer.GroundElevation_m(end.Lat, end.Lon));
            if (added.Count > 0) return added;
        }
        return ToGround(end, direction);
    }

    /// <summary>The end of the record. Its first point often has no speed nor track: the next ones tell them.</summary>
    private static TrajectoryPoint WithMotion(List<TrajectoryPoint> points, int direction)
    {
        var end = direction > 0 ? points[^1] : points[0];
        if (end is { SpeedMs: not null, TrackDeg: not null, VerticalRateMs: not null }) return end;
        var near  = (direction > 0 ? Enumerable.Reverse(points) : points).Skip(1).TakeWhile(p => Math.Abs((p.TimestampUtc - end.TimestampUtc).TotalSeconds) <= 30).ToList();
        return end with
        {
            SpeedMs        = end.SpeedMs        ?? near.FirstOrDefault(p => p.SpeedMs is not null)?.SpeedMs,
            TrackDeg       = end.TrackDeg       ?? near.FirstOrDefault(p => p.TrackDeg is not null)?.TrackDeg ?? Bearing(near.LastOrDefault()),
            VerticalRateMs = end.VerticalRateMs ?? near.FirstOrDefault(p => p.VerticalRateMs is not null)?.VerticalRateMs,
        };

        double? Bearing(TrajectoryPoint? p) => p is null ? null
            : direction > 0 ? Geo.BearingDeg(p.Lat, p.Lon, end.Lat, end.Lon) : Geo.BearingDeg(end.Lat, end.Lon, p.Lat, p.Lon);
    }

    /// <summary>From this point straight to the ground, forwards (1) or backwards (-1) in time.</summary>
    private List<TrajectoryPoint> ToGround(TrajectoryPoint p, int direction)
    {
        if (p is not { AltM: { } altitude, SpeedMs: { } speed, TrackDeg: { } track, VerticalRateMs: { } rate }) return [];
        var height  = altitude - computer.GroundElevation_m(p.Lat, p.Lon);
        var seconds = height / (-rate * direction);
        if (height is <= 0 or > MaxEstimatedHeight_m || seconds is <= 1 or > MaxEstimatedSeconds) return [];

        var north = speed * Math.Cos(track * Math.PI / 180) / 111_195;
        var east  = speed * Math.Sin(track * Math.PI / 180) / 111_195 / Math.Cos(p.Lat * Math.PI / 180);
        var added = new List<TrajectoryPoint>();
        for (var s = Math.Min(Step, seconds); ; s = Math.Min(s + Step, seconds))
        {
            var t = s * direction;
            added.Add(p with { TimestampUtc = p.TimestampUtc.AddSeconds(t), Lat = p.Lat + north * t, Lon = p.Lon + east * t, AltM = altitude + rate * t });
            if (s >= seconds) return added;
        }
    }

    /// <summary>The aircraft of each of these seconds.</summary>
    /// <param name="near">Only where one of these places may hear it. Null: everywhere. Most of the flights of a day are far from one place.</param>
    public IReadOnlyList<IReadOnlyList<AircraftState>> EachSecond(IEnumerable<PastFlight> flights, DateTime fromUtc, int seconds,
        IReadOnlyList<(double Lat, double Lon, double Reach_m)>? near = null)
    {
        var result = new List<AircraftState>[seconds];
        for (var s = 0; s < seconds; s++) result[s] = [];
        foreach (var flight in flights)
        {
            var points = flight.Points;
            if (points.Count == 0 || !kinds.IsAircraft(flight.Track.Icao24, onGround: false)) continue;
            var first = Math.Max(0, (int)Math.Ceiling((points[0].TimestampUtc - fromUtc).TotalSeconds));
            var last  = Math.Min(seconds - 1, (int)Math.Floor((points[^1].TimestampUtc - fromUtc).TotalSeconds));
            if (first > last) continue;
            double? ground = null;
            for (int s = first, i = 0, asked = -1, within = 0; s <= last; s++)
            {
                var utc = fromUtc.AddSeconds(s);
                while (i + 1 < points.Count && points[i + 1].TimestampUtc <= utc) i++;
                if (near is not null)
                {
                    if (asked != i) (asked, within) = (i, MayHear(points[i], points[Math.Min(i + 1, points.Count - 1)], near) ? 1 : 0);
                    if (within == 0) continue;
                }
                var ground_m = ground ??= computer.GroundElevation_m(points[^1].Lat, points[^1].Lon);
                if (StateAt(flight, i, utc, ground_m) is { } state) result[s].Add(state);
            }
        }
        return result;
    }

    /// <summary>False when the curve between these two positions is surely out of reach: it strays from them by less than twice their distance.</summary>
    private static bool MayHear(TrajectoryPoint a, TrajectoryPoint b, IReadOnlyList<(double Lat, double Lon, double Reach_m)> near)
    {
        var stray = 2 * Geo.HaversineM(a.Lat, a.Lon, b.Lat, b.Lon) + 500;
        foreach (var (lat, lon, reach) in near)
            if (Math.Min(Geo.HaversineM(a.Lat, a.Lon, lat, lon), Geo.HaversineM(b.Lat, b.Lon, lat, lon)) - stray <= reach) return true;
        return false;
    }

    /// <summary>The aircraft of this flight at one instant, null when its place is unknown.</summary>
    public AircraftState? At(PastFlight flight, DateTime utc)
        => EachSecond([flight], utc, 1)[0].FirstOrDefault();

    private AircraftState? StateAt(PastFlight flight, int i, DateTime utc, double ground_m)
    {
        var points = flight.Points;
        if (i + 1 < points.Count && (points[i + 1].TimestampUtc - points[i].TimestampUtc).TotalSeconds > MaxGapSeconds
            && utc > points[i].TimestampUtc) return null;
        // The curve only needs the neighbours.
        var from = Math.Max(0, i - 2);
        var near = new List<TrajectoryPoint>(6);
        for (var n = from; n < Math.Min(points.Count, i + 4); n++) near.Add(points[n]);
        if (NoiseTrafficSampler.StateAt(flight.Track.Icao24, near, utc, interpolator, altitude => AircraftHeight.AboveGround_m(altitude, ground_m))
            is not { } state) return null;

        // Altitudes come in steps of 25 ft, a few seconds apart: their difference would give a climb
        // that jumps, and with it the thrust. The aircraft sends its speed and vertical rate.
        var (a, b) = (points[i], points[Math.Min(i + 1, points.Count - 1)]);
        var span   = (b.TimestampUtc - a.TimestampUtc).TotalSeconds;
        var t      = span > 0 ? (utc - a.TimestampUtc).TotalSeconds / span : 0;
        double? Between(double? from, double? to) => from is { } x && to is { } y ? x + (y - x) * t : from ?? to;
        return state with
        {
            Callsign     = flight.Track.Callsign,
            Velocity     = Between(a.SpeedMs, b.SpeedMs) ?? state.Velocity,
            VerticalRate = state.OnGround ? 0 : Between(a.VerticalRateMs, b.VerticalRateMs) ?? AverageRate(points, i),
            Acceleration = state.OnGround ? null : NoiseTrafficSampler.Acceleration_mps2(points, i, utc),
        };
    }

    /// <summary>Climb over about 30 s, for an aircraft that does not send it.</summary>
    private static double? AverageRate(IReadOnlyList<TrajectoryPoint> points, int i)
    {
        int first = i, last = i;
        while (first > 0 && (points[i].TimestampUtc - points[first].TimestampUtc).TotalSeconds < 15) first--;
        while (last + 1 < points.Count && (points[last].TimestampUtc - points[i].TimestampUtc).TotalSeconds < 15) last++;
        return last > first ? (points[last].AltM - points[first].AltM) / (points[last].TimestampUtc - points[first].TimestampUtc).TotalSeconds : null;
    }
}
