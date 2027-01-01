using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Corridors;

/// <summary>
/// The runway a flight took off from, read in its first positions, or landed on, read in its last ones. Routes of runways side by
/// side look alike, and a flight compared with those of the other one would be outside its corridor by mistake.
/// </summary>
public static class RunwayUsed
{
    /// <summary>A departure is looked at from the start of the runway up to this far after its end (NM).</summary>
    private const double AfterNm = 1.5;
    /// <summary>A landing, from this far before the threshold: some receivers lose the aircraft 2 NM before it.</summary>
    private const double BeforeNm = 4;
    /// <summary>Farther than this from the axis (NM), on average, it did not use it.</summary>
    private const double AsideNm = 0.15;
    private const double TurnedDeg = 20;
    /// <summary>The positions nearest to the runway in time: aircraft turn soon after it, or may change runway shortly before.</summary>
    private const int Nearest = 8;
    private const double StepNm = 0.1;
    private const double MetresPerNm = 1852;

    /// <returns>Name of the end where the takeoff began, or where the landing came in: "25R". Null when the flight does not say it.</returns>
    public static string? Of(IReadOnlyList<FlightSample> flight, bool departure, IReadOnlyList<AirportRunway> runways, (double Lat, double Lon) reference)
    {
        // From the runway outwards, one place every tenth of a mile: an aircraft that hardly moves seems to go back and forth.
        var places = new List<(double X, double Y)>();
        foreach (var sample in departure ? flight : flight.Reverse())
        {
            var place = RouteLine.Flat(sample.Lat, sample.Lon, reference);
            if (places.Count == 0 || Math.Sqrt(Math.Pow(place.X - places[^1].X, 2) + Math.Pow(place.Y - places[^1].Y, 2)) >= StepNm) places.Add(place);
        }

        (string Id, double Aside)? best = null;
        foreach (var runway in runways)
            foreach (var end in runway.Ends)
            {
                var start = RouteLine.Flat(end.Lat, end.Lon, reference);
                var (ux, uy) = (Math.Sin(end.Bearing * Math.PI / 180), Math.Cos(end.Bearing * Math.PI / 180));
                var (sum, count) = (0.0, 0);
                for (var i = 0; i + 1 < places.Count && count < Nearest; i++)
                {
                    var (p, q) = departure ? (places[i], places[i + 1]) : (places[i + 1], places[i]);
                    var (dx, dy, x, y) = (q.X - p.X, q.Y - p.Y, p.X - start.X, p.Y - start.Y);
                    var along = x * ux + y * uy;
                    if (along < (departure ? -0.2 : -BeforeNm) || along > runway.LengthM / MetresPerNm + (departure ? AfterNm : 0)) continue;
                    if (dx * ux + dy * uy < Math.Sqrt(dx * dx + dy * dy) * Math.Cos(TurnedDeg * Math.PI / 180)) continue;
                    sum += Math.Abs(x * uy - y * ux);
                    count++;
                }
                if (count > 0 && sum / count <= AsideNm && (best is not { } b || sum / count < b.Aside)) best = (end.Id, sum / count);
            }
        return best?.Id;
    }

    /// <summary>The departure routes, or the approaches, of this runway. Those of every runway when it is not known, or has none.</summary>
    public static IReadOnlyList<PublishedRoute> Routes(IReadOnlyList<PublishedRoute> routes, bool departure, string? runway)
    {
        var all = routes.Where(r => r.Kind == (departure ? "SID" : "APP")).ToList();
        var own = runway is null ? [] : all.Where(r => Serves(r.Runway, runway)).ToList();
        return own.Count > 0 ? own : all;
    }

    /// <summary>"04L/R" is both 04L and 04R; a route without a runway serves them all.</summary>
    public static bool Serves(string routeRunway, string end)
    {
        if (routeRunway.Length == 0) return true;
        var number = new string([.. routeRunway.TakeWhile(char.IsAsciiDigit)]);
        return routeRunway.Split('/').Any(part => (part.Length > 0 && char.IsAsciiDigit(part[0]) ? part : number + part) == end);
    }

    /// <summary>True when runways side by side have their own routes (25L and 25R): only there does the runway change a verdict.</summary>
    public static bool Matters(IReadOnlyList<PublishedRoute> routes)
        => routes.Where(r => r.Runway.Length > 2).Select(r => (r.Kind, r.Runway)).Distinct().GroupBy(r => (r.Kind, r.Runway[..2])).Any(g => g.Count() > 1);
}
