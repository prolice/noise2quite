using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Corridors;

/// <summary>
/// The runway a departure took off from, read from its first positions. Routes of runways side by side look alike and the
/// nearest one may be that of the other runway: the flight would then start outside its corridor.
/// </summary>
public static class RunwayLeft
{
    /// <summary>A flight is looked at from the start of the runway up to this far after its end (NM).</summary>
    private const double AfterNm = 1.5;
    /// <summary>Farther than this from the axis (NM), on average, it did not leave from there.</summary>
    private const double AsideNm = 0.15;
    private const double TurnedDeg = 20;
    /// <summary>The first positions only: aircraft turn soon after the runway.</summary>
    private const int First = 8;
    private const double MetresPerNm = 1852;

    /// <returns>Name of the end where the takeoff began, "25R". Null when the flight does not say it.</returns>
    public static string? Of(IReadOnlyList<FlightSample> flight, IReadOnlyList<AirportRunway> runways, (double Lat, double Lon) reference)
    {
        (string Id, double Aside)? best = null;
        foreach (var runway in runways)
            foreach (var end in runway.Ends)
            {
                var start = RouteLine.Flat(end.Lat, end.Lon, reference);
                var (ux, uy) = (Math.Sin(end.Bearing * Math.PI / 180), Math.Cos(end.Bearing * Math.PI / 180));
                var (sum, count) = (0.0, 0);
                for (var i = 0; i + 1 < flight.Count && count < First; i++)
                {
                    var (p, q) = (RouteLine.Flat(flight[i].Lat, flight[i].Lon, reference), RouteLine.Flat(flight[i + 1].Lat, flight[i + 1].Lon, reference));
                    var (dx, dy, x, y) = (q.X - p.X, q.Y - p.Y, p.X - start.X, p.Y - start.Y);
                    var along = x * ux + y * uy;
                    if (along < -0.2 || along > runway.LengthM / MetresPerNm + AfterNm) continue;
                    if (dx * ux + dy * uy < Math.Sqrt(dx * dx + dy * dy) * Math.Cos(TurnedDeg * Math.PI / 180)) continue;
                    sum += Math.Abs(x * uy - y * ux);
                    count++;
                }
                if (count > 0 && sum / count <= AsideNm && (best is not { } b || sum / count < b.Aside)) best = (end.Id, sum / count);
            }
        return best?.Id;
    }

    /// <summary>The departure routes of this runway, with every approach. All of them when the runway is not known, or has no route.</summary>
    public static IReadOnlyList<PublishedRoute> Routes(IReadOnlyList<PublishedRoute> routes, string? runway)
    {
        if (runway is null || !routes.Any(r => r.Kind == "SID" && Serves(r.Runway, runway))) return routes;
        return [.. routes.Where(r => r.Kind != "SID" || Serves(r.Runway, runway))];
    }

    /// <summary>"04L/R" is both 04L and 04R; a route without a runway serves them all.</summary>
    public static bool Serves(string routeRunway, string end)
    {
        if (routeRunway.Length == 0) return true;
        var number = new string([.. routeRunway.TakeWhile(char.IsAsciiDigit)]);
        return routeRunway.Split('/').Any(part => (part.Length > 0 && char.IsAsciiDigit(part[0]) ? part : number + part) == end);
    }

    /// <summary>True when departures of runways side by side have their own routes (25L and 25R): only there does the runway change a verdict.</summary>
    public static bool Matters(IReadOnlyList<PublishedRoute> routes)
        => routes.Where(r => r.Kind == "SID" && r.Runway.Length > 2).Select(r => r.Runway).Distinct().GroupBy(r => r[..2]).Any(g => g.Count() > 1);
}
