using Noise2Quite.Acoustics;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Gives the state of every noise-emitting aircraft at one instant, between two OpenSky
/// samples. With one sample every 30 s, a departure would otherwise leave a station's
/// influence radius before its second sample.
///
/// Takeoff rolls are included: on the ground, accelerating, above
/// <see cref="MinRollSpeed_mps"/>. Taxiing and landing rolls are not.
/// </summary>
public sealed class NoiseTrafficSampler
{
    /// <summary>Ground speed (m/s) above which an accelerating aircraft is taking off, not taxiing.</summary>
    public const double MinRollSpeed_mps = 30.0;

    /// <summary>
    /// No aircraft climbs faster (m/s) right after takeoff. A parked one that reports 13,788 m is
    /// not taking off: its transponder is wrong.
    /// </summary>
    private const double MaxClimb_mps = 60.0;

    /// <summary>Longest gap between two samples that is still bridged.</summary>
    private static readonly TimeSpan MaxGap = TrajectoryInterpolationService.MaxGap;

    /// <summary>How long an airborne aircraft is carried on after its last sample.</summary>
    private static readonly TimeSpan MaxExtrapolation = TrajectoryInterpolationService.MaxExtrapolation;

    private readonly TrajectoryStoreService         _store;
    private readonly TrajectoryInterpolationService _interpolator;
    private readonly VirtualNoiseComputerService    _computer;
    private readonly IRawPresenceService            _presence;
    private readonly TrafficKindService             _kinds;

    public NoiseTrafficSampler(
        TrajectoryStoreService         store,
        TrajectoryInterpolationService interpolator,
        VirtualNoiseComputerService    computer,
        IRawPresenceService            presence,
        TrafficKindService             kinds)
    {
        _store        = store;
        _interpolator = interpolator;
        _computer     = computer;
        _presence     = presence;
        _kinds        = kinds;
    }

    /// <summary>All noise-emitting aircraft at <paramref name="utc"/>.</summary>
    public IReadOnlyList<AircraftState> At(DateTime utc) => EachSecond(utc, 1)[0];

    /// <summary>
    /// One aircraft as the map shows it at <paramref name="utc"/>, null when it makes no noise that
    /// is modelled. An aircraft first heard later is shown at its first sample until then.
    /// </summary>
    public AircraftState? ShownAt(string icao24, DateTime utc)
    {
        if (_store.GetTrajectory(icao24) is not { } trajectory) return null;
        var level = _store.Level;
        lock (trajectory)
        {
            var points = trajectory.WithGround(level, DateTime.MinValue, DateTime.MaxValue);
            if (points.Count > 0 && points[0].TimestampUtc > utc) utc = points[0].TimestampUtc;
        }
        return EachSecond(trajectory.Icao24, trajectory, level, utc, 1)[0];
    }

    /// <summary>
    /// Same as <see cref="At"/> for <paramref name="seconds"/> consecutive seconds from
    /// <paramref name="fromUtc"/>. Each trajectory is read only once.
    /// </summary>
    public IReadOnlyList<IReadOnlyList<AircraftState>> EachSecond(DateTime fromUtc, int seconds)
    {
        var level  = _store.Level;
        var result = new List<AircraftState>[seconds];
        for (var s = 0; s < seconds; s++) result[s] = [];

        foreach (var (icao24, trajectory) in _store.GetAll())
        {
            var states = EachSecond(icao24, trajectory, level, fromUtc, seconds);
            for (var s = 0; s < seconds; s++)
                if (states[s] is { } state) result[s].Add(state);
        }
        return result;
    }

    private AircraftState?[] EachSecond(
        string icao24, AircraftTrajectory trajectory, PositionTier level, DateTime fromUtc, int seconds)
    {
        var states = new AircraftState?[seconds];
        IReadOnlyList<TrajectoryPoint> window;
        lock (trajectory)
        {
            // Enough neighbours on both sides for the curve interpolation.
            window = trajectory.WithGround(level, fromUtc - 2 * MaxGap, fromUtc.AddSeconds(seconds) + 2 * MaxGap);
        }
        if (window.Count == 0) return states;
        // A fast airport vehicle on the runway would count as a jet taking off.
        if (!_kinds.IsAircraft(icao24, window[^1].OnGround)) return states;

        var callsign = _presence.GetCallsign(icao24);
        var ground_m = _computer.GroundElevation_m(window[^1].Lat, window[^1].Lon);
        for (var s = 0; s < seconds; s++)
        {
            var utc   = fromUtc.AddSeconds(s);
            var state = level == PositionTier.Raw
                ? RawStateAt(icao24, window, utc)
                : StateAt(icao24, window, utc, _interpolator, altitude => AircraftHeight.AboveGround_m(altitude, ground_m));
            if (state is not null) states[s] = state with { Callsign = callsign };
        }
        return states;
    }

    /// <summary>
    /// Raw level: the last sample exactly as received, until the next one arrives.
    /// Lift-off and touchdown are not rebuilt.
    /// </summary>
    public static AircraftState? RawStateAt(
        string icao24, IReadOnlyList<TrajectoryPoint> points, DateTime utc)
    {
        var i = -1;
        while (i + 1 < points.Count && points[i + 1].TimestampUtc <= utc) i++;
        if (i < 0) return null;

        var p    = points[i];
        var next = i + 1 < points.Count && points[i + 1].TimestampUtc - p.TimestampUtc <= MaxGap ? points[i + 1] : null;
        if (next is null && utc - p.TimestampUtc > MaxExtrapolation) return null;

        var state = State(icao24, p.Lat, p.Lon, p.AltM, p.SpeedMs, p.TrackDeg, p.VerticalRateMs);
        if (!p.OnGround) return state;

        var rolling = p.SpeedMs >= MinRollSpeed_mps && next is not null
                   && (!next.OnGround || next.SpeedMs > p.SpeedMs);
        return rolling ? state with { BaroAltitude = null, OnGround = true, TakeoffRoll = true } : null;
    }

    /// <summary>
    /// State of one aircraft at <paramref name="utc"/>, or null when it makes no noise that
    /// is modelled. <paramref name="points"/> are valid samples in time order.
    /// </summary>
    public static AircraftState? StateAt(
        string                         icao24,
        IReadOnlyList<TrajectoryPoint> points,
        DateTime                       utc,
        TrajectoryInterpolationService interpolator,
        Func<double, double>           heightAboveGround_m)
    {
        var i = -1;
        while (i + 1 < points.Count && points[i + 1].TimestampUtc <= utc) i++;
        if (i < 0) return null;

        var from = points[i];
        var to   = i + 1 < points.Count ? points[i + 1] : null;
        if (to is not null && to.TimestampUtc - from.TimestampUtc > MaxGap) to = null;

        if (from.OnGround)
            return to is null ? null : Departure(icao24, from, to, utc, heightAboveGround_m);
        if (to is null && utc - from.TimestampUtc > MaxExtrapolation)
            return null;
        if (to is { OnGround: true })
            return Landing(icao24, from, to, utc, heightAboveGround_m);
        return Airborne(icao24, points, i, to is not null, utc, interpolator);
    }

    // ── In the air ────────────────────────────────────────────────────────────

    private static AircraftState? Airborne(
        string icao24, IReadOnlyList<TrajectoryPoint> points, int i, bool hasNext,
        DateTime utc, TrajectoryInterpolationService interpolator)
    {
        // Only the current flight: neither ground samples nor what lies beyond a long gap.
        bool Joined(int a) => !points[a].OnGround && !points[a + 1].OnGround
                           && points[a + 1].TimestampUtc - points[a].TimestampUtc <= MaxGap;
        var first = i;
        while (first > 0 && Joined(first - 1)) first--;
        var last = i;
        if (hasNext)
            while (last + 1 < points.Count && Joined(last)) last++;

        var flight = points.Skip(first).Take(last - first + 1).ToList();
        var second = TimeSpan.FromSeconds(1);
        var pair   = interpolator.Interpolate(flight, utc, utc + second, second);
        if (pair.Count == 0) return null;

        var here = pair[0];
        if (flight.Count == 1 || pair.Count < 2)
            return State(icao24, here.Lat, here.Lon, here.AltM, points[i].SpeedMs,
                points[i].TrackDeg, points[i].VerticalRateMs);

        var (speed, verticalRate) = Tier2SmoothCacheService.Motion(here, pair[1], []);
        var track = speed > 1
            ? Geo.BearingDeg(here.Lat, here.Lon, pair[1].Lat, pair[1].Lon)
            : points[i].TrackDeg;
        return State(icao24, here.Lat, here.Lon, here.AltM, speed, track, verticalRate) with { Acceleration = Acceleration_mps2(points, i, utc) };
    }

    /// <summary>Speeds are rounded to a knot: over a shorter time, that alone would look like an acceleration.</summary>
    private static readonly TimeSpan AccelerationWindow = TimeSpan.FromSeconds(12);

    /// <summary>No airliner gains or loses speed faster in the air (m/s²): beyond it, a sample is wrong.</summary>
    private const double MaxAcceleration_mps2 = 2.0;

    /// <summary>
    /// Change of the ground speed at <paramref name="utc"/>: slope of the line through the samples up to
    /// 12 s away, else through the two around. In the air only, and never across a gap. Null with fewer
    /// than two speeds.
    /// </summary>
    /// <param name="i">The last sample at or before <paramref name="utc"/>.</param>
    public static double? Acceleration_mps2(IReadOnlyList<TrajectoryPoint> points, int i, DateTime utc)
    {
        var near = new List<(double T, double Speed)>();
        void Walk(int from, int step)
        {
            for (var n = from; n >= 0 && n < points.Count && !points[n].OnGround; n += step)
            {
                if (n != from && (points[n].TimestampUtc - points[n - step].TimestampUtc).Duration() > MaxGap) return;
                // The first one on each side counts even when it is further away.
                if (n != from && (points[n].TimestampUtc - utc).Duration() > AccelerationWindow) return;
                if (points[n].SpeedMs is { } speed) near.Add(((points[n].TimestampUtc - utc).TotalSeconds, speed));
            }
        }
        Walk(i, -1);
        if (i + 1 < points.Count && points[i + 1].TimestampUtc - points[i].TimestampUtc <= MaxGap) Walk(i + 1, 1);
        if (near.Count < 2) return null;

        var (time, mean) = (near.Average(p => p.T), near.Average(p => p.Speed));
        var spread = near.Sum(p => (p.T - time) * (p.T - time));
        if (spread < 1) return null;
        return Math.Clamp(near.Sum(p => (p.T - time) * (p.Speed - mean)) / spread, -MaxAcceleration_mps2, MaxAcceleration_mps2);
    }

    // ── Between ground and air ────────────────────────────────────────────────

    private static AircraftState? Departure(
        string icao24, TrajectoryPoint from, TrajectoryPoint to, DateTime utc,
        Func<double, double> heightAboveGround_m)
    {
        var (lat, lon, speed, track) = AlongSegment(from, to, utc);

        if (!to.OnGround)
        {
            // Climb back from the first airborne sample at its own rate to find lift-off.
            var span  = (to.TimestampUtc - from.TimestampUtc).TotalSeconds;
            if (to.AltM is { } height && heightAboveGround_m(height) > MaxClimb_mps * Math.Max(span, 1)) return null;
            var climb = to.VerticalRateMs is > 0.5 and { } rate
                ? rate
                : to.AltM is { } reached ? heightAboveGround_m(reached) / span : 0;
            var drop  = climb * (to.TimestampUtc - utc).TotalSeconds;
            if (to.AltM is { } altitude && heightAboveGround_m(altitude) - drop > AircraftHeight.Min_m)
                return State(icao24, lat, lon, altitude - drop, speed, track, climb);
        }

        var accelerating = !to.OnGround || to.SpeedMs > from.SpeedMs;
        return accelerating && speed >= MinRollSpeed_mps
            ? State(icao24, lat, lon, null, speed, track, 0) with { OnGround = true, TakeoffRoll = true }
            : null;
    }

    private static AircraftState? Landing(
        string icao24, TrajectoryPoint from, TrajectoryPoint to, DateTime utc,
        Func<double, double> heightAboveGround_m)
    {
        if (from.AltM is not { } altitude) return null;

        var height  = heightAboveGround_m(altitude);
        var span    = (to.TimestampUtc - from.TimestampUtc).TotalSeconds;
        var descent = from.VerticalRateMs is < -0.5 and { } rate ? -rate : height / span;
        var drop    = descent * (utc - from.TimestampUtc).TotalSeconds;
        if (height - drop <= 0) return null;   // touched down

        var (lat, lon, speed, track) = AlongSegment(from, to, utc);
        return State(icao24, lat, lon, altitude - drop, speed, track, -descent);
    }

    /// <summary>Position and speed on a segment, at constant acceleration when speeds are known.</summary>
    private static (double Lat, double Lon, double Speed, double? Track) AlongSegment(
        TrajectoryPoint from, TrajectoryPoint to, DateTime utc)
    {
        var span  = (to.TimestampUtc - from.TimestampUtc).TotalSeconds;
        var t     = (utc - from.TimestampUtc).TotalSeconds / span;
        var metres = Geo.HaversineM(from.Lat, from.Lon, to.Lat, to.Lon);

        var fraction = t;
        var speed    = metres / span;
        if (from.SpeedMs is { } v0 && to.SpeedMs is { } v1)
        {
            speed = v0 + t * (v1 - v0);
            if (v0 + v1 > 0) fraction = (v0 * t + (v1 - v0) * t * t / 2) / ((v0 + v1) / 2);
        }

        return (from.Lat + fraction * (to.Lat - from.Lat),
                from.Lon + fraction * (to.Lon - from.Lon),
                speed,
                metres > 30 ? Geo.BearingDeg(from.Lat, from.Lon, to.Lat, to.Lon) : from.TrackDeg);
    }

    private static AircraftState State(
        string icao24, double lat, double lon, double? altitude, double? speed, double? track, double? verticalRate)
        => new(icao24, null, null, lon, lat, altitude, speed, track, OnGround: false, verticalRate);
}
