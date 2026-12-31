using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// The part of a flight that the receivers do not hear: from the last position to the runway,
/// along it, then to a stand by the taxiways; the same backwards for a departure.
///
/// The descent goes on along its own slope, and ends on the centre line. The rest is what usually
/// happens: normal braking or acceleration, the first exit that can be taken, a constant taxi
/// speed. Neither the exit nor the stand is known.
/// </summary>
public static class FlightEndEstimator
{
    private const double MaxHeight_m = 700, MaxDistance_m = 12_000, MaxAngle_deg = 45, SameDirection_deg = 10;
    /// <summary>Slopes for an aircraft that does not send its vertical rate, or an impossible one.</summary>
    private const double UsualDescent = 0.052, UsualClimb = 0.12, MinSlope = 0.025, MaxSlope = 0.3;
    private const double Braking = 1.7, Acceleration = 1.5;     // m/s²
    private const double Taxi_mps = 10, MinFlight_mps = 20;
    /// <summary>An exit this far from the axis is that of another runway.</summary>
    private const double OnRunway_m = 60;
    private const double AirStep_s = 5, RollStep_s = 4, TaxiStep_m = 80;

    /// <summary>
    /// The points after <paramref name="p"/> for a landing (<paramref name="direction"/> 1), or
    /// before it for a takeoff (-1), going away from it. Empty when it does not fly along a runway.
    /// </summary>
    public static List<TrajectoryPoint> ToStand(TrajectoryPoint p, int direction, GroundMap map, int? stand, double ground_m)
    {
        if (p is not { AltM: { } altitude, SpeedMs: { } speed and >= MinFlight_mps, TrackDeg: { } track }) return [];
        var height = altitude - ground_m;
        if (height is <= 0 or > MaxHeight_m) return [];

        var heading = (X: Math.Sin(track * Math.PI / 180), Y: Math.Cos(track * Math.PI / 180));
        var here    = map.ToMetres(p.Lat, p.Lon);
        double Cos(Runway r) => r.Along.X * heading.X + r.Along.Y * heading.Y;
        var ways = map.Runways.SelectMany(r => new[] { r, r.Reversed }).ToList();
        var best = ways.Max(Cos);
        if (best < Math.Cos(MaxAngle_deg * Math.PI / 180)) return [];
        // Runways side by side have the same direction: the one whose axis is the nearest.
        var turned = Math.Acos(Math.Min(best, 1)) + SameDirection_deg * Math.PI / 180;
        var runway = ways.Where(r => Cos(r) >= Math.Cos(turned)).MinBy(r => r.AsideOf(here))!;

        // Where the wheels touch or leave the ground
        var slope = p.VerticalRateMs is { } rate ? -rate * direction / speed : 0;
        if (slope is < MinSlope or > MaxSlope) slope = direction > 0 ? UsualDescent : UsualClimb;
        var from  = runway.DistanceOf(here);
        var wheel = direction > 0
            ? Math.Clamp(from + height / slope, 100, runway.Length * 0.6)
            : Math.Clamp(from - height / slope, 300, runway.Length - 100);
        var ahead = (wheel - from) * direction;
        var place = runway.At(wheel);
        var far   = GroundMap.Distance(here, place);
        if (ahead < 100 || far > MaxDistance_m || ahead < 0.7 * far) return [];

        var points = new List<TrajectoryPoint>();
        var utc    = p.TimestampUtc;
        void Add((double X, double Y) at, double seconds, double mps, (double X, double Y) along, double alt, double climb, bool onGround)
        {
            utc = utc.AddSeconds(seconds * direction);
            var (lat, lon) = map.ToDegrees(at);
            points.Add(new TrajectoryPoint(utc, lat, lon, alt, mps, (Math.Atan2(along.X, along.Y) * 180 / Math.PI + 360) % 360,
                OnGround: onGround, IsOutlier: false, VerticalRateMs: climb));
        }

        // In the air: from its own track to that of the runway
        var time  = far / speed;
        var climb = -height / time * direction;
        var steps = Math.Max(1, (int)Math.Ceiling(time / AirStep_s));
        for (var i = 1; i <= steps; i++)
        {
            double t = (double)i / steps, t2 = t * t, t3 = t2 * t, reach = far * direction;
            double Place(double a, double b, double u, double v) => (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * u + (3 * t2 - 2 * t3) * b + (t3 - t2) * v;
            double Slope(double a, double b, double u, double v) => (6 * t2 - 6 * t) * (a - b) + (3 * t2 - 4 * t + 1) * u + (3 * t2 - 2 * t) * v;
            (double, double) Both(Func<double, double, double, double, double> f)
                => (f(here.X, place.X, heading.X * reach, runway.Along.X * reach), f(here.Y, place.Y, heading.Y * reach, runway.Along.Y * reach));
            var (dx, dy) = Both(Slope);
            Add(Both(Place), time / steps, speed, (dx * direction, dy * direction), ground_m + height * (1 - t), climb, onGround: i == steps);
        }

        // On the runway, up to the taxi speed
        var exits = map.Exits.Where(n => runway.AsideOf(map[n]) <= OnRunway_m).Select(n => (Node: n, At: runway.DistanceOf(map[n]))).Where(e => e.At >= -50 && e.At <= runway.Length + 50).ToList();
        var needed = (speed * speed - Taxi_mps * Taxi_mps) / 2 / (direction > 0 ? Braking : Acceleration);
        var end = direction > 0 ? Math.Min(wheel + needed, runway.Length) : Math.Max(wheel - needed, 0);
        // The first exit past that place; when there is none, the last one of the runway.
        var past = exits.Where(e => (e.At - end) * direction >= -1).ToList();
        var exit = past.Count > 0 ? past.MinBy(e => Math.Abs(e.At - end)) : exits.Count > 0 ? exits.MaxBy(e => e.At * direction) : (Node: -1, At: end);
        if (direction > 0) end = Math.Max(exit.At, wheel + 100);          // a departure starts where it needs to
        var roll    = Math.Abs(end - wheel);
        var seconds = 2 * roll / (speed + Taxi_mps);
        steps = Math.Max(1, (int)Math.Ceiling(seconds / RollStep_s));
        for (var i = 1; i <= steps; i++)
        {
            var t    = seconds * i / steps;
            var lost = (speed - Taxi_mps) / seconds;
            Add(runway.At(wheel + direction * (speed * t - lost * t * t / 2)), seconds / steps, speed - lost * t, runway.Along, ground_m, 0, onGround: true);
        }
        if (stand is not { } target || exit.Node < 0) return points;

        // By the taxiways
        var route = new List<(double X, double Y)> { runway.At(end) };
        foreach (var corner in map.Route(exit.Node, target))
        {
            var last   = route[^1];
            var length = GroundMap.Distance(last, corner);
            var parts  = (int)Math.Ceiling(length / TaxiStep_m);
            if (length < 1) continue;
            for (var i = 1; i <= parts; i++)
                route.Add((last.X + (corner.X - last.X) * i / parts, last.Y + (corner.Y - last.Y) * i / parts));
        }
        for (var i = 1; i < route.Count; i++)
        {
            var (a, b) = (route[i - 1], route[Math.Min(i + 1, route.Count - 1)]);
            Add(route[i], GroundMap.Distance(route[i - 1], route[i]) / Taxi_mps, Taxi_mps,
                ((b.X - a.X) * direction, (b.Y - a.Y) * direction), ground_m, 0, onGround: true);
        }
        return points;
    }
}
