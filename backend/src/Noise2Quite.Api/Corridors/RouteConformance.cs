namespace Noise2Quite.Api.Corridors;

/// <summary>The corridor given to a published route, and what counts as leaving it. Distances in nautical miles, heights in feet.</summary>
public sealed record CorridorSettings
{
    public const string Section = "RouteCorridors";

    /// <summary>Greatest half-width of the corridor. 1 NM: what RNP 1 asks of the aircraft.</summary>
    public double HalfWidthNm { get; init; } = 1;
    /// <summary>Added on each side for what our own tracks are worth: spaced positions, rebuilt turns.</summary>
    public double MarginNm { get; init; } = 0.15;
    /// <summary>A shorter stay outside is not kept: one position does not make a deviation.</summary>
    public double MinSeconds { get; init; } = 10;
    /// <summary>A departure is judged up to this height above the runway, or to the end of its route: higher, radar vectors are the rule.</summary>
    public double CeilingFt { get; init; } = 5000;
    /// <summary>
    /// An aircraft does not fly back along its route, but near a corner its nearest point of the route may be a little behind the
    /// farthest one it reached: it is looked for this far back (NM), not farther, so that a route that comes back on itself is not mixed up.
    /// </summary>
    public double BackNm { get; init; } = 1.5;
    /// <summary>
    /// An approach is judged from this distance before the threshold. Further out, radar vectors bring the aircraft to
    /// the axis from the side: on a day of December 2026 they joined it 7 to 9 NM out, and judging from 10 NM marked
    /// three landings in four.
    /// </summary>
    public double ApproachNm { get; init; } = 6;

    /// <summary>Departure: half-width at the end of the runway, and how much it opens per mile.</summary>
    public double StartHalfWidthNm { get; init; } = 0.25;
    public double Splay { get; init; } = 0.15;
    /// <summary>Approach: half-angle of the cone around the axis, and its half-width at the threshold.</summary>
    public double ConeDeg { get; init; } = 3;
    public double ConeBaseNm { get; init; } = 0.08;

    /// <summary>Departure: the least climb allowed, 3.3 %, from 35 ft over the end of the runway; and what the altitude we have is worth.</summary>
    public double FloorFtPerNm { get; init; } = 200;
    public double FloorStartFt { get; init; } = 35;
    /// <summary>The floor is a gradient for the first climb: it is no longer judged once it has reached this height, where aircraft are often held level.</summary>
    public double FloorUntilFt { get; init; } = 3000;
    public double FloorSlackFt { get; init; } = 100;
    /// <summary>Approach: the slope, the height over the threshold, and the tolerance around it (the larger of the two).</summary>
    public double SlopeDeg { get; init; } = 3;
    public double ThresholdHeightFt { get; init; } = 50;
    public double SlopeToleranceFt { get; init; } = 150;
    public double SlopeToleranceShare { get; init; } = 0.12;
    /// <summary>The last stretch before the threshold is the flare, and the first one after lift-off is over the runway: not judged.</summary>
    public double SkipNm { get; init; } = 0.25;

    /// <summary>No position for longer than this: that stretch is not judged.</summary>
    public double GapSeconds { get; init; } = 20;
    /// <summary>More than this share of the stretch judged without a position: the flight cannot be assessed.</summary>
    public double GapShare { get; init; } = 0.25;
    /// <summary>Routes whose mean distance to the flight differs by less cannot be told apart.</summary>
    public double SameRouteNm { get; init; } = 0.15;
    /// <summary>The least share of the miles flown that must be inside the corridor of a route for the flight to be given that route.</summary>
    public double AssignMinShare { get; init; } = 0.3;
    /// <summary>Routes whose shares differ by less are as good as each other: the one with the nearest axis is taken.</summary>
    public double AssignShareStep { get; init; } = 0.05;
    /// <summary>One position counts for this much at most in the mean distance, so that a late direct does not hide a route followed until then.</summary>
    public double AssignCapNm { get; init; } = 5;
    /// <summary>Departure routes are told apart over the first miles flown, this many: further, most flights are sent direct.</summary>
    public double AssignNm { get; init; } = 30;
    /// <summary>Radius within which the corners of a route are rounded.</summary>
    public double TurnRadiusNm { get; init; } = 1.2;
    /// <summary>A departure cannot start a turn sharper than this (degrees) before its point: it flies over the point, then turns.</summary>
    public double FlyOverFromDeg { get; init; } = 120;
    /// <summary>Radius of that turn (NM): about 220 kt with 25° of bank.</summary>
    public double FlyOverRadiusNm { get; init; } = 1.7;
    /// <summary>Fewer positions inside the stretch judged: nothing can be said.</summary>
    public int MinPositions { get; init; } = 5;
}

/// <param name="Kind">SID or APP.</param>
public sealed record PublishedRoute(string Id, string Kind, string Runway, IReadOnlyList<(double Lat, double Lon)> Path);

/// <param name="HeightFt">Above the runway.</param>
public readonly record struct FlightSample(double Utc, double Lat, double Lon, double HeightFt);

/// <summary>
/// What is drawn of a corridor: places as latitude and longitude. Axis: from the runway outwards.
/// LowFt, HighFt: at each place of the axis, the heights above the airport between which a flight is inside.
/// </summary>
public sealed record CorridorShape(string Id, string Kind, string Runway, double LengthNm, IReadOnlyList<(double Lat, double Lon)> Axis, IReadOnlyList<(double Lat, double Lon)> Ring,
    IReadOnlyList<double> LowFt, IReadOnlyList<double> HighFt);

public enum RouteVerdict
{
    /// <summary>Inside the corridor wherever it was judged.</summary>
    Followed,
    /// <summary>Outside for long enough, at least once. A fact, not a fault: air traffic control often gives another heading.</summary>
    Deviated,
    /// <summary>Too much of the stretch has no position.</summary>
    NotAssessable,
    /// <summary>No published route to compare this movement with.</summary>
    NoRoute,
}

/// <summary>One stay outside the corridor.</summary>
/// <param name="Vertical">False: to the side of the route. True: under the climb floor, or off the approach slope.</param>
/// <param name="Max">Farthest from the axis (NM), or from the floor or the slope (ft).</param>
/// <param name="Over">How far beyond the limit, in the same unit.</param>
/// <param name="Side">To the side: +1 right, −1 left. Vertical: +1 above, −1 below.</param>
/// <param name="Kept">Long enough to count.</param>
/// <param name="Lat">Where it was the farthest.</param>
/// <param name="Entry">Where the flight went through the wall, the floor or the top of the corridor.</param>
/// <param name="Exit">Where it came back inside. Null when it did not, as far as it is judged.</param>
public sealed record Excursion(bool Vertical, double FromUtc, double ToUtc, double Seconds, double FromNm, double ToNm,
    double Max, double Over, int Side, double HeightFt, double Lat, double Lon, bool Kept, Crossing Entry, Crossing? Exit);

/// <summary>
/// The place where a flight goes through a limit of its corridor, between the last position on one side and the first on the other.
/// </summary>
/// <param name="Limit">The limit there: half-width of the corridor (NM), or allowed gap to the floor or the slope (ft).</param>
/// <param name="OutDeg">Compass bearing from the route to the flight there: which wall it is (north, east, south or west).</param>
/// <param name="Exact">False when no position is known on the other side (the record starts or ends outside, or after a hole): this is then that position itself.</param>
public sealed record Crossing(double Utc, double Lat, double Lon, double HeightFt, double AlongNm, double Limit, bool Exact, double OutDeg);

public sealed record DataGap(double FromUtc, double ToUtc, double FromNm, double ToNm);

/// <summary>One position against the corridor. AlongNm: from the end of the runway (departure) or to the threshold (approach).</summary>
/// <param name="OutDeg">Compass bearing from the route to the aircraft: on which side of the corridor it is.</param>
public readonly record struct JudgedPosition(double Utc, double Lat, double Lon, double HeightFt, double AlongNm, double OffsetNm,
    double LimitNm, double? VerticalFt, double? VerticalLimitFt, bool Outside, double OutDeg = 0);

/// <param name="MeanOffsetNm">Mean distance to the axis over the stretch that is judged.</param>
/// <param name="TrackOffsetNm">The same over everything recorded along the route, above the ceiling too: what tells routes apart.</param>
/// <param name="TrackNm">How far along the route the recorded flight goes.</param>
/// <param name="Share">Share of the miles flown that are inside its corridor, 0 to 1: the first ones of a departure, the last ones of a landing.</param>
public sealed record RouteCandidate(string Id, string Runway, double MeanOffsetNm, int Positions, double TrackOffsetNm = 0, int TrackPositions = 0, double TrackNm = 0, double Share = 0);

/// <summary>
/// The route a flight is taken to have flown: the one whose corridor holds the most of its miles. The clearance is not public, so this
/// is a deduction, given with what it rests on.
/// </summary>
/// <param name="OffsetNm">Mean distance to its axis.</param>
/// <param name="Confidence">0 to 1: inside its corridor, and much less inside the next one or much farther from it.</param>
/// <param name="Same">Other routes that cannot be told from it on what was recorded.</param>
/// <param name="Share">Share of the miles flown that are inside its corridor.</param>
/// <param name="NextId">The best route that differs, with its mean distance.</param>
public sealed record RouteAssignment(string RouteId, string Runway, double OffsetNm, double Confidence, IReadOnlyList<string> Same,
    string? NextId, double? NextOffsetNm, double TrackNm, int Positions, double Share);

public sealed record RouteCheck(RouteVerdict Verdict, string? RouteId, string? Runway, IReadOnlyList<RouteCandidate> Candidates,
    IReadOnlyList<Excursion> Excursions, IReadOnlyList<DataGap> Gaps, double GapShare, IReadOnlyList<JudgedPosition> Positions)
{
    public RouteAssignment? Assignment { get; init; }
    /// <summary>The verdict comes from another route than the assigned one: the flight left that one, and stayed inside this one.</summary>
    public bool BenefitOfDoubt { get; init; }
    public static readonly RouteCheck None = new(RouteVerdict.NoRoute, null, null, [], [], [], 0, []);
}

/// <summary>
/// Compares a flight with the published routes: each route gets a corridor, and the flight is followed position by
/// position inside the nearest one. The route the aircraft was cleared for is not public, so the nearest is taken,
/// which is to the advantage of the aircraft.
/// </summary>
public static class RouteConformance
{
    /// <param name="departure">True: against the departure routes (SID). False: against the approaches (APP), which end at the threshold.</param>
    /// <param name="reference">A point of the airport: centre of the flat map.</param>
    public static RouteCheck Check(IReadOnlyList<FlightSample> flight, bool departure, IEnumerable<PublishedRoute> routes,
        (double Lat, double Lon) reference, CorridorSettings s)
    {
        var checks = routes.Where(r => r.Kind == (departure ? "SID" : "APP") && r.Path.Count >= 2)
            .Select(r => Against(flight, departure, r, reference, s)).Where(c => c.Positions.Count >= s.MinPositions).ToList();
        if (checks.Count == 0) return RouteCheck.None;

        // The corridor that holds the most of the flight. Corridors side by side may hold it as well: the nearest axis then tells.
        var most       = checks.Max(c => c.Candidates[0].Share);
        var candidates = checks.OrderBy(c => c.Candidates[0].Share >= most - s.AssignShareStep ? 0 : 1)
            .ThenBy(c => c.Candidates[0].Share >= most - s.AssignShareStep ? 0 : -c.Candidates[0].Share)
            .ThenBy(c => Math.Round(c.Candidates[0].TrackOffsetNm, 2)).ThenBy(c => c.Candidates[0].MeanOffsetNm).ToList();
        var all    = candidates.Select(c => c.Candidates[0]).ToList();
        var chosen = candidates[0];
        var best   = all[0];
        // Circuits, a visual approach, a heading given just after takeoff: it flew none of them.
        if (best.Share < s.AssignMinShare) return RouteCheck.None with { Candidates = all };
        var same   = all.Skip(1).Where(c => best.Share - c.Share < s.AssignShareStep && c.TrackOffsetNm - best.TrackOffsetNm < s.SameRouteNm).ToList();
        var next   = all.Skip(1).FirstOrDefault(c => !same.Contains(c));
        // Half-way to the next route is no better than a toss, unless its corridor holds much less of the flight.
        var apart      = next is null ? 1 : Math.Clamp(Math.Max(1 - (best.TrackOffsetNm + s.SameRouteNm) / (next.TrackOffsetNm + s.SameRouteNm), 1 - next.Share / best.Share), 0, 1);
        var assignment = new RouteAssignment(best.Id, best.Runway, best.TrackOffsetNm, best.Share * apart, [.. same.Select(c => c.Id)],
            next?.Id, next?.TrackOffsetNm, best.TrackNm, best.TrackPositions, best.Share);

        // The clearance is not known: a flight that stayed inside the corridor of a route that looks the same is not marked.
        var doubt = chosen.Verdict == RouteVerdict.Deviated
            ? candidates.FirstOrDefault(c => c.Verdict == RouteVerdict.Followed && same.Any(x => x.Id == c.RouteId)) : null;
        return (doubt ?? chosen) with { Candidates = all, Assignment = assignment, BenefitOfDoubt = doubt is not null };
    }

    private static RouteCheck Against(IReadOnlyList<FlightSample> flight, bool departure, PublishedRoute route, (double Lat, double Lon) reference, CorridorSettings s)
    {
        // A landing is followed backwards from the threshold: far out, on a downwind leg or over the airport, the nearest
        // point of the approach would be its end, long before the aircraft is on it.
        var line = new RouteLine(departure ? route.Path : [.. route.Path.Reverse()], reference, s.TurnRadiusNm, departure ? s.FlyOverRadiusNm : 0, s.FlyOverFromDeg);
        // The approach slope holds on the last leg only: before it, aircraft fly level to meet it from below.
        var last = route.Path.Count >= 2 ? new RouteLine([route.Path[^2], route.Path[^1]], reference, 0).LengthNm : 0;
        var slopeFromNm = Math.Min(s.ApproachNm, last);

        var judged = new List<JudgedPosition>();
        var (reached, above) = (0.0, false);
        // Every route is measured on the same positions: the first miles the aircraft flew, whatever the route does there.
        var (trackSum, trackCount, trackNm, flown) = (0.0, 0, 0.0, 0.0);
        // Miles flown since the end of the runway (or back from the threshold), and those inside the corridor.
        var (miles, inside, started, wasIn) = (0.0, 0.0, false, false);
        var assignNm = departure ? s.AssignNm : s.ApproachNm;
        (double X, double Y)? before = null;
        foreach (var p in departure ? flight : flight.Reverse())
        {
            var place = RouteLine.Flat(p.Lat, p.Lon, reference);
            var step  = before is { } b ? Math.Sqrt((place.X - b.X) * (place.X - b.X) + (place.Y - b.Y) * (place.Y - b.Y)) : 0;
            flown += step;
            before = place;
            var (along, offset, beyond) = line.Project(place, reached - s.BackNm);
            reached = Math.Max(reached, along);
            var toGo = along;                       // of an approach: its line starts at the threshold
            // Every mile counts once the flight has begun, also when it turns back behind the runway or goes on after the end of the route:
            // left out, they would let a route win on the few miles that all of them share.
            if (flown <= assignNm && (departure || toGo <= s.ApproachNm) && (started || beyond == 0 && along >= s.SkipNm))
            {
                var isIn = beyond == 0 && Math.Abs(offset) <= Limit(s, departure, along, last);
                if (started) { miles += step; inside += step * ((isIn ? 0.5 : 0) + (wasIn ? 0.5 : 0)); }
                (started, wasIn) = (true, isIn);
                trackSum += beyond == 0 ? Math.Min(Math.Abs(offset), s.AssignCapNm) : s.AssignCapNm;
                trackCount++;
                if (beyond == 0) trackNm = Math.Max(trackNm, along);
            }
            if (beyond != 0) continue;
            if (departure)
            {
                above |= p.HeightFt > s.CeilingFt;
                if (above || along < s.SkipNm) continue;
            }
            else
            {
                if (toGo > s.ApproachNm) break;
                if (toGo < s.SkipNm) continue;
                offset = -offset;                   // right and left as the pilot sees them
            }

            var limit = Limit(s, departure, along, last);
            double? vertical = null, verticalLimit = null;
            var outside = Math.Abs(offset) > limit;
            if (departure && s.FloorStartFt + s.FloorFtPerNm * along <= s.FloorUntilFt)
            {
                vertical      = p.HeightFt - (s.FloorStartFt + s.FloorFtPerNm * along);
                verticalLimit = s.FloorSlackFt;
            }
            else if (!departure && toGo <= slopeFromNm && !outside)     // the slope means something only on the axis
            {
                var nominal   = s.ThresholdHeightFt + Math.Tan(s.SlopeDeg * Math.PI / 180) * toGo * RouteLine.FeetPerNm;
                vertical      = p.HeightFt - nominal;
                verticalLimit = Math.Max(s.SlopeToleranceFt, s.SlopeToleranceShare * nominal);
            }
            var axis = line.At(along).Point;
            var out_ = (Math.Atan2(place.X - axis.X, place.Y - axis.Y) * 180 / Math.PI + 360) % 360;
            judged.Add(new JudgedPosition(p.Utc, p.Lat, p.Lon, p.HeightFt, along, offset, limit, vertical, verticalLimit, outside, out_));
        }
        if (!departure) judged.Reverse();

        var excursions = new List<Excursion>();
        excursions.AddRange(Runs(judged, false, p => Math.Abs(p.OffsetNm) > p.LimitNm, p => p.OffsetNm, p => p.LimitNm, s));
        excursions.AddRange(Runs(judged, true,
            p => p.VerticalFt is { } v && (departure ? v < -p.VerticalLimitFt : Math.Abs(v) > p.VerticalLimitFt),
            p => p.VerticalFt ?? 0, p => p.VerticalLimitFt ?? 0, s));
        var kept = excursions.Where(e => e.Kept).ToList();
        for (var i = 0; i < judged.Count; i++)
            judged[i] = judged[i] with { Outside = kept.Any(e => judged[i].Utc >= e.FromUtc && judged[i].Utc <= e.ToUtc) };

        var gaps = new List<DataGap>();
        for (var i = 1; i < judged.Count; i++)
            if (judged[i].Utc - judged[i - 1].Utc > s.GapSeconds)
                gaps.Add(new DataGap(judged[i - 1].Utc, judged[i].Utc, judged[i - 1].AlongNm, judged[i].AlongNm));
        var span     = judged.Count > 1 ? Math.Abs(judged[^1].AlongNm - judged[0].AlongNm) : 0;
        var gapShare = span > 0 ? gaps.Sum(g => Math.Abs(g.ToNm - g.FromNm)) / span : 0;

        var verdict = kept.Count > 0 ? RouteVerdict.Deviated : gapShare > s.GapShare ? RouteVerdict.NotAssessable : RouteVerdict.Followed;
        var mean    = judged.Count > 0 ? judged.Average(p => Math.Abs(p.OffsetNm)) : 0;
        return new RouteCheck(verdict, route.Id, route.Runway, [new RouteCandidate(route.Id, route.Runway, mean, judged.Count, trackCount > 0 ? trackSum / trackCount : mean, trackCount, trackNm, miles > 0 ? inside / miles : 0)], excursions, gaps, gapShare, judged);
    }

    /// <summary>How far to the side a flight may be, margin included, at a distance from the runway end (departure) or before the threshold.</summary>
    /// <param name="lastLegNm">Length of the last leg of an approach, where the corridor is a cone.</param>
    public static double Limit(CorridorSettings s, bool departure, double nm, double lastLegNm) => s.MarginNm + (departure
        ? Math.Min(s.HalfWidthNm, s.StartHalfWidthNm + s.Splay * nm)
        : nm > lastLegNm ? s.HalfWidthNm                                        // before the last leg: a route like any other
        : Math.Clamp(nm * Math.Tan(s.ConeDeg * Math.PI / 180) + s.ConeBaseNm, 0.1, s.HalfWidthNm));

    /// <summary>
    /// The corridor of a route as it is judged, to draw it: its axis with rounded corners, and its outline. A departure is
    /// drawn over its whole route; an approach over the miles that are judged.
    /// </summary>
    public static CorridorShape Shape(PublishedRoute route, (double Lat, double Lon) reference, CorridorSettings s)
    {
        var departure = route.Kind == "SID";
        var line   = new RouteLine(departure ? route.Path : [.. route.Path.Reverse()], reference, s.TurnRadiusNm, departure ? s.FlyOverRadiusNm : 0, s.FlyOverFromDeg);
        var last   = route.Path.Count >= 2 ? new RouteLine([route.Path[^2], route.Path[^1]], reference, 0).LengthNm : 0;
        // A departure is judged up to the ceiling or to the end of its route: the whole route is drawn.
        var length = departure ? line.LengthNm : Math.Min(line.LengthNm, s.ApproachNm);
        var (axis, left, right) = (new List<(double, double)>(), new List<(double, double)>(), new List<(double, double)>());
        var (low, high) = (new List<double>(), new List<double>());
        var halves = new List<double>();
        // Every quarter of a mile, and at each point where the route turns: there the outer wall goes round the point, as it is judged
        // (a flight is inside when its distance to the nearest point of the route is under the half-width).
        var places = new SortedSet<double> { s.SkipNm, length };
        for (var nm = s.SkipNm; nm < length; nm += 0.25) places.Add(nm);
        foreach (var turn in line.Alongs) if (turn > s.SkipNm && turn < length) places.Add(turn);
        foreach (var nm in places)
        {
            var point = line.At(nm).Point;
            var (before, after) = (line.At(nm - 1e-6).Direction, line.At(Math.Min(length, nm + 1e-6)).Direction);
            var turned = Math.Atan2(before.X * after.Y - before.Y * after.X, before.X * after.X + before.Y * after.Y);   // + to the left
            var half   = Limit(s, departure, nm, last);
            var steps  = Math.Max(1, (int)Math.Ceiling(Math.Abs(turned) / (8 * Math.PI / 180)));
            var middle = Turn(before, turned / 2);
            for (var k = 0; k <= (Math.Abs(turned) < 1e-3 ? 0 : steps); k++)
            {
                // The outer side goes round; the inner side stays on one point.
                var around = Math.Abs(turned) < 1e-3 ? before : Turn(before, turned * k / steps);
                var (toLeft, toRight) = (turned < 0 ? around : middle, turned > 0 ? around : middle);
                axis.Add(RouteLine.Place(point, reference));
                halves.Add(half);
                left.Add(RouteLine.Place((point.X - toLeft.Y * half, point.Y + toLeft.X * half), reference));
                right.Add(RouteLine.Place((point.X + toRight.Y * half, point.Y - toRight.X * half), reference));
                var (from, to) = Heights(s, departure, nm);
                low.Add(Math.Round(from)); high.Add(Math.Round(to));
            }
        }
        // Inside a sharp turn the walls of the two legs cross: what lies inside the corridor is not a wall.
        Unloop(left, axis, halves, reference); Unloop(right, axis, halves, reference);
        right.Reverse();
        return new CorridorShape(route.Id, route.Kind, route.Runway, Math.Round(length, 1), axis, [.. left, .. right], low, high);
    }

    /// <summary>
    /// Takes the loops out of one side of the outline: a place nearer to the route than its half-width there is inside the corridor.
    /// Each stretch like that is brought onto the place where the wall crosses itself, so that the side keeps one place per place of the axis.
    /// </summary>
    private static void Unloop(List<(double Lat, double Lon)> side, List<(double Lat, double Lon)> axis, List<double> halves, (double Lat, double Lon) reference)
    {
        var flat   = side.Select(p => RouteLine.Flat(p.Lat, p.Lon, reference)).ToArray();
        var centre = axis.Select(p => RouteLine.Flat(p.Lat, p.Lon, reference)).ToArray();
        var inside = new bool[flat.Length];
        for (var i = 0; i < flat.Length; i++)
            for (var j = 0; j < centre.Length && !inside[i]; j++)
                inside[i] = Math.Sqrt(Math.Pow(flat[i].X - centre[j].X, 2) + Math.Pow(flat[i].Y - centre[j].Y, 2)) < halves[j] - 0.03;
        for (var i = 0; i < flat.Length; i++)
        {
            if (!inside[i]) continue;
            var to = i;
            while (to + 1 < flat.Length && inside[to + 1]) to++;
            if (i > 0 && to + 1 < flat.Length)
            {
                // Where the wall before the loop meets the wall after it; between the two ends when they do not cross.
                var (a, b, c, d) = (flat[i - 1], flat[i], flat[to], flat[to + 1]);
                double rx = b.X - a.X, ry = b.Y - a.Y, sx = d.X - c.X, sy = d.Y - c.Y, det = rx * sy - ry * sx;
                var t = Math.Abs(det) < 1e-12 ? double.NaN : ((c.X - a.X) * sy - (c.Y - a.Y) * sx) / det;
                var at = t is >= -0.5 and <= 1.5 ? (X: a.X + rx * t, Y: a.Y + ry * t) : (X: (a.X + d.X) / 2, Y: (a.Y + d.Y) / 2);
                for (var k = i; k <= to; k++) side[k] = RouteLine.Place(at, reference);
            }
            i = to;
        }
    }

    private static (double X, double Y) Turn((double X, double Y) d, double angle)
        => (d.X * Math.Cos(angle) - d.Y * Math.Sin(angle), d.X * Math.Sin(angle) + d.Y * Math.Cos(angle));

    /// <summary>
    /// The heights above the airport between which a flight is inside, this far along. A departure: above the least climb,
    /// which is asked up to a height only (drawn level from there), and under the ceiling of the check. An approach: around the slope.
    /// </summary>
    public static (double LowFt, double HighFt) Heights(CorridorSettings s, bool departure, double nm)
    {
        if (departure)
            return (Math.Max(0, Math.Min(s.FloorStartFt + s.FloorFtPerNm * nm, s.FloorUntilFt) - s.FloorSlackFt), s.CeilingFt);
        var nominal = s.ThresholdHeightFt + Math.Tan(s.SlopeDeg * Math.PI / 180) * nm * RouteLine.FeetPerNm;
        var limit   = Math.Max(s.SlopeToleranceFt, s.SlopeToleranceShare * nominal);
        return (Math.Max(0, nominal - limit), nominal + limit);
    }

    /// <summary>Positions outside that follow one another make one excursion; a hole in the data ends it.</summary>
    private static IEnumerable<Excursion> Runs(List<JudgedPosition> judged, bool vertical, Func<JudgedPosition, bool> outside,
        Func<JudgedPosition, double> value, Func<JudgedPosition, double> limit, CorridorSettings s)
    {
        var start = -1;
        for (var i = 0; i <= judged.Count; i++)
        {
            var open  = i < judged.Count && outside(judged[i]);
            var broke = i > 0 && i < judged.Count && judged[i].Utc - judged[i - 1].Utc > s.GapSeconds;
            if (start >= 0 && (!open || broke))
            {
                yield return Excursion(judged, start, i - 1, vertical, value, limit, s);
                start = -1;
            }
            if (open && start < 0) start = i;
        }
    }

    private static Excursion Excursion(List<JudgedPosition> judged, int from, int to, bool vertical,
        Func<JudgedPosition, double> value, Func<JudgedPosition, double> limit, CorridorSettings s)
    {
        var worst = judged[from];
        for (var i = from; i <= to; i++) if (Math.Abs(value(judged[i])) > Math.Abs(value(worst))) worst = judged[i];
        // A position stands for the time until the next one: the last one outside counts up to the first one back inside.
        var until   = to + 1 < judged.Count && judged[to + 1].Utc - judged[to].Utc <= s.GapSeconds ? judged[to + 1].Utc : judged[to].Utc;
        var seconds = until - judged[from].Utc;
        var side = Math.Sign(value(worst));
        return new Excursion(vertical, judged[from].Utc, judged[to].Utc, seconds, judged[from].AlongNm, judged[to].AlongNm,
            Math.Abs(value(worst)), Math.Abs(value(worst)) - limit(worst), side, worst.HeightFt, worst.Lat, worst.Lon, seconds >= s.MinSeconds,
            Through(from - 1, from) ?? Alone(judged[from]),
            Through(to + 1, to));

        // How far beyond the limit, on the side of this excursion: negative inside.
        double Beyond(JudgedPosition p) => side * value(p) - limit(p);
        Crossing Alone(JudgedPosition p) => new(p.Utc, p.Lat, p.Lon, p.HeightFt, p.AlongNm, limit(p), false, p.OutDeg);

        // Between a position inside and its neighbour outside, where the limit is met. Null when nothing is known on the inner side.
        Crossing? Through(int inner, int outer)
        {
            if (inner < 0 || inner >= judged.Count) return null;
            var (inside, outside) = (judged[inner], judged[outer]);
            if (Math.Abs(inside.Utc - outside.Utc) > s.GapSeconds || vertical && inside.VerticalFt is null || Beyond(inside) > 0) return null;
            var (a, b) = (Beyond(inside), Beyond(outside));
            var f = b - a > 1e-9 ? -a / (b - a) : 1;
            double At(double x, double y) => x + (y - x) * f;
            return new Crossing(At(inside.Utc, outside.Utc), At(inside.Lat, outside.Lat), At(inside.Lon, outside.Lon), At(inside.HeightFt, outside.HeightFt),
                At(inside.AlongNm, outside.AlongNm), At(limit(inside), limit(outside)), true, outside.OutDeg);
        }
    }
}
