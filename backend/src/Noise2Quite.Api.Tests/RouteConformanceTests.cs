using Noise2Quite.Api.Corridors;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// A flight against the corridor of a published route. The airport, its routes and its flights are made up:
/// places are given in nautical miles east and north of the airport.
/// </summary>
public sealed class RouteConformanceTests
{
    private static readonly (double Lat, double Lon) Airport = (50, 4);
    private static readonly CorridorSettings Settings = new();

    private static (double Lat, double Lon) At(double eastNm, double northNm)
        => (Airport.Lat + northNm / RouteLine.NmPerDegree, Airport.Lon + eastNm / (RouteLine.NmPerDegree * Math.Cos(Airport.Lat * Math.PI / 180)));

    // Take-off to the west from the end of the runway at the airport, then a turn to the north; another route turns south.
    private static readonly PublishedRoute North = new("NORTH 1A", "SID", "27", [At(0, 0), At(-3, 0), At(-3, 12)]);
    private static readonly PublishedRoute South = new("SOUTH 1B", "SID", "27", [At(0, 0), At(-3, 0), At(-3, -12)]);
    // Landing to the west: from the north to a point 8 NM east of the threshold, then straight in.
    private static readonly PublishedRoute Approach = new("ILS 27", "APP", "27", [At(9, 8), At(9, 0), At(1, 0)]);
    private static readonly PublishedRoute[] Routes = [North, South, Approach];

    /// <summary>A departure every 2 s along the northern route at 180 kt and 500 ft per mile, moved aside or down where asked.</summary>
    private static List<FlightSample> Departure(Func<double, double>? eastOfLeg = null, Func<double, double>? lower = null, Func<double, bool>? missing = null, double toNm = 11)
    {
        var flight = new List<FlightSample>();
        for (double t = 0, s = 0; s < toNm; t += 2, s += 0.1)
        {
            var (x, y) = s < 3 ? (-s, 0.0) : (-3.0, s - 3);
            var aside  = eastOfLeg?.Invoke(s) ?? 0;                        // on the first leg to the north, on the second to the east
            var (lat, lon) = s < 3 ? At(x, y + aside) : At(x + aside, y);
            if (missing?.Invoke(t) != true) flight.Add(new FlightSample(1_000_000 + t, lat, lon, 35 + 500 * s - (lower?.Invoke(s) ?? 0)));
        }
        return flight;
    }

    /// <summary>A landing every 2 s: positions given by the distance left, on the 3° slope unless said otherwise.</summary>
    private static List<FlightSample> Landing(double fromNm, Func<double, (double East, double North)> place, Func<double, double>? lower = null)
    {
        var flight = new List<FlightSample>();
        for (double t = 0, d = fromNm; d > 0.05; t += 2, d -= 0.08)
        {
            var (x, y) = place(d);
            var (lat, lon) = At(x, y);
            flight.Add(new FlightSample(2_000_000 + t, lat, lon, 50 + 318.4 * d - (lower?.Invoke(d) ?? 0)));
        }
        return flight;
    }
    private static (double, double) OnAxis(double toGo) => (1 + toGo, 0);

    private static RouteCheck Check(List<FlightSample> flight, bool departure, CorridorSettings? settings = null)
        => RouteConformance.Check(flight, departure, Routes, Airport, settings ?? Settings);

    [Fact]
    public void ADepartureOnItsRoute_IsFollowed_AndTheNearestRouteIsTaken()
    {
        var check = Check(Departure(), departure: true);
        Assert.Equal((RouteVerdict.Followed, "NORTH 1A", "27"), (check.Verdict, check.RouteId, check.Runway));
        Assert.Empty(check.Excursions);
        Assert.Equal(["NORTH 1A", "SOUTH 1B"], check.Candidates.Select(c => c.Id));
        Assert.True(check.Candidates[0].MeanOffsetNm < 0.2 && check.Candidates[1].MeanOffsetNm > 1);
        // Judged from just after the runway to the ceiling: 5 000 ft is reached 9.9 NM out.
        Assert.InRange(check.Positions[0].AlongNm, 0.25, 0.4);
        Assert.InRange(check.Positions[^1].AlongNm, 9.3, 10);
        Assert.All(check.Positions, p => Assert.True(p.HeightFt <= 5000 && !p.Outside));
    }

    [Fact]
    public void TheCorridorOpensFromTheRunway_UpToItsWidth_PlusTheMargin()
    {
        var positions = Check(Departure(), departure: true).Positions;
        Assert.Equal(0.25 + 0.15 * positions[0].AlongNm + 0.15, positions[0].LimitNm, 3);
        Assert.Equal(1.15, positions[^1].LimitNm, 3);
    }

    [Fact]
    public void ATurnTakenTooEarly_IsADeviation_WithItsPlaceSideAndDuration()
    {
        // 1.3 NM to the north of the first leg, on the inside of the turn, between 1 and 2.6 NM.
        var check = Check(Departure(eastOfLeg: s => s is > 1 and < 2.6 ? 1.3 : 0), departure: true);
        Assert.Equal(RouteVerdict.Deviated, check.Verdict);
        var e = Assert.Single(check.Excursions);
        Assert.True(e is { Vertical: false, Kept: true, Side: 1 });       // to the right of a take-off to the west
        Assert.Equal(1.3, e.Max, 1);
        // Near the corner the aircraft is already inside the corridor of the next leg: 20 s outside, not 32.
        Assert.InRange(e.Seconds, 18, 24);
        Assert.InRange(e.FromNm, 1, 1.2);
        Assert.Contains(check.Positions, p => p.Outside);

        // Where it went through the wall: between the last position inside and the first outside, at the width of the corridor there.
        var first = check.Positions.First(p => p.Outside);
        var last  = check.Positions.Last(p => p.Utc < first.Utc);
        Assert.True(e.Entry.Exact);
        Assert.InRange(e.Entry.Utc, last.Utc, first.Utc);
        Assert.InRange(e.Entry.AlongNm, last.AlongNm, first.AlongNm);
        Assert.InRange(e.Entry.Limit, Math.Min(last.LimitNm, first.LimitNm), Math.Max(last.LimitNm, first.LimitNm));
        Assert.InRange(e.Entry.Lat, Math.Min(last.Lat, first.Lat), Math.Max(last.Lat, first.Lat));
        // And where it came back inside.
        Assert.NotNull(e.Exit);
        Assert.True(e.Exit!.Exact && e.Exit.Utc >= e.ToUtc && e.Exit.Utc - e.ToUtc <= 10);
    }

    [Fact]
    public void AShortStayOutside_IsNotKept()
    {
        var check = Check(Departure(eastOfLeg: s => s is > 6 and < 6.35 ? 1.6 : 0), departure: true);
        Assert.Equal(RouteVerdict.Followed, check.Verdict);
        Assert.False(Assert.Single(check.Excursions).Kept);
        Assert.DoesNotContain(check.Positions, p => p.Outside);
        Assert.Equal(RouteVerdict.Deviated, Check(Departure(eastOfLeg: s => s is > 6 and < 6.35 ? 1.6 : 0), true, Settings with { MinSeconds = 4 }).Verdict);
    }

    [Fact]
    public void LeavingTheRouteAboveTheCeiling_IsNotJudged()
    {
        var away = Departure(eastOfLeg: s => s > 10.2 ? -(s - 10.2) * 3 : 0, toNm: 14);
        Assert.Equal(RouteVerdict.Followed, Check(away, departure: true).Verdict);
        Assert.Equal(RouteVerdict.Deviated, Check(away, departure: true, Settings with { CeilingFt = 8000 }).Verdict);
    }

    [Fact]
    public void AClimbUnderTheFloor_IsAVerticalDeviation_ButClimbingFasterNeverIs()
    {
        // 500 ft per mile is flown; losing 400 leaves 100, under the 200 of the floor.
        var check = Check(Departure(lower: s => s is > 1 and < 5 ? 400 * s : 0), departure: true);
        Assert.Equal(RouteVerdict.Deviated, check.Verdict);
        var e = Assert.Single(check.Excursions, x => x.Kept);
        Assert.True(e is { Vertical: true, Side: -1 });
        // Through the floor: 100 ft under the least climb is allowed.
        Assert.True(e.Entry is { Exact: true, Limit: 100 });
        Assert.InRange(e.Entry.HeightFt, 35 + 200 * e.Entry.AlongNm - 101, 35 + 200 * e.Entry.AlongNm - 99);
        Assert.Equal(RouteVerdict.Followed, Check(Departure(lower: _ => -3000), departure: true).Verdict);
    }

    [Fact]
    public void AHoleInTheData_IsNotJudged_AndALargeOneMakesTheFlightNotAssessable()
    {
        var small = Check(Departure(missing: t => t is > 40 and < 70), departure: true);
        Assert.Equal(RouteVerdict.Followed, small.Verdict);
        Assert.Single(small.Gaps);

        var large = Check(Departure(missing: t => t is > 30 and < 110), departure: true);
        Assert.Equal(RouteVerdict.NotAssessable, large.Verdict);
        Assert.True(large.GapShare > 0.25);

        // Outside before and after the hole: two stays, not one across what is not known.
        var across = Check(Departure(eastOfLeg: s => s is > 4 and < 8 ? 1.6 : 0, missing: t => t is > 110 and < 136), departure: true);
        Assert.Equal(2, across.Excursions.Count(e => !e.Vertical));
    }

    [Fact]
    public void ALanding_IsFollowedBackFromTheThreshold_OverItsLastMiles()
    {
        var check = Check(Landing(6.5, OnAxis), departure: false);
        Assert.Equal((RouteVerdict.Followed, "ILS 27"), (check.Verdict, check.RouteId));
        Assert.InRange(check.Positions[0].AlongNm, 5.8, 6);              // distance left to the threshold
        Assert.InRange(check.Positions[^1].AlongNm, 0.25, 0.4);
        Assert.True(check.Positions[0].LimitNm > check.Positions[^1].LimitNm);   // a cone, narrow at the threshold
        Assert.All(check.Positions, p => Assert.NotNull(p.VerticalFt));
    }

    [Fact]
    public void WhatALandingDidFarFromTheAxis_IsNotHeldAgainstIt()
    {
        // Downwind 4 NM north of the runway, abeam the threshold, then a turn onto the axis 8 NM out.
        var flight = Landing(22, d => d > 14 ? (1 + (22 - d), 4.0) : d > 8 ? (9, 4 - (14 - d) * 4 / 6) : OnAxis(d));
        var check  = Check(flight, departure: false);
        Assert.Equal(RouteVerdict.Followed, check.Verdict);
        Assert.Empty(check.Excursions);
    }

    [Fact]
    public void JoiningTheAxisLate_IsADeviation()
    {
        // From the south-east, straight to a point 2.5 NM before the threshold.
        var check = Check(Landing(9, d => d > 2.5 ? (3.5 + (d - 2.5) * 0.7, -(d - 2.5) * 0.7) : OnAxis(d)), departure: false);
        Assert.Equal(RouteVerdict.Deviated, check.Verdict);
        var e = Assert.Single(check.Excursions, x => x.Kept);
        Assert.True(e is { Vertical: false, Side: -1 });                  // on the left of a pilot landing to the west
        Assert.InRange(e.ToNm, 2.3, 3.2);
    }

    [Fact]
    public void BeingUnderOrAboveTheSlope_IsAVerticalDeviation_OnTheAxisOnly()
    {
        var low = Check(Landing(6.5, OnAxis, lower: d => d is > 3 and < 5 ? 300 : 0), departure: false);
        Assert.True(Assert.Single(low.Excursions, e => e.Kept) is { Vertical: true, Side: -1 });
        var high = Check(Landing(6.5, OnAxis, lower: d => d is > 3 and < 5 ? -400 : 0), departure: false);
        Assert.True(Assert.Single(high.Excursions, e => e.Kept) is { Vertical: true, Side: 1 });

        var aside = Check(Landing(9, d => d > 2.5 ? (3.5 + (d - 2.5) * 0.7, -(d - 2.5) * 0.7) : OnAxis(d), lower: d => d > 3.5 ? -2000 : 0), departure: false);
        Assert.DoesNotContain(aside.Excursions, e => e.Vertical);
    }

    // Two routes that share the take-off and the first turn, and part 9 NM further: one goes on north, one turns east.
    private static readonly PublishedRoute NorthOn   = new("NORTH 2C", "SID", "27", [At(0, 0), At(-3, 0), At(-3, 9), At(-3, 30)]);
    private static readonly PublishedRoute NorthEast = new("EAST 2D", "SID", "27", [At(0, 0), At(-3, 0), At(-3, 9), At(18, 9)]);

    [Fact]
    public void TheRouteFlown_IsToldFromWhatFollowsTheCeiling_WithHowSureThatIs()
    {
        // Below the ceiling both routes are the same line: only the miles after it tell which one was flown.
        var check = RouteConformance.Check(Departure(toNm: 24), true, [NorthEast, NorthOn], Airport, Settings);
        var a = check.Assignment!;
        Assert.Equal(("NORTH 2C", "27"), (a.RouteId, a.Runway));
        Assert.Equal("EAST 2D", a.NextId);
        Assert.Empty(a.Same);
        Assert.True(a.OffsetNm < 0.1 && a.NextOffsetNm > 1, $"{a.OffsetNm} {a.NextOffsetNm}");
        Assert.True(a.Confidence > 0.6, $"{a.Confidence}");
        Assert.Equal((RouteVerdict.Followed, "NORTH 2C"), (check.Verdict, check.RouteId));
    }

    [Fact]
    public void RoutesThatLookTheSameOnWhatWasRecorded_AreNamedTogether()
    {
        // The recording stops before the routes part.
        var a = RouteConformance.Check(Departure(toNm: 10), true, [NorthEast, NorthOn], Airport, Settings).Assignment!;
        Assert.Single(a.Same);
        Assert.Null(a.NextId);
        Assert.Equal(new[] { "EAST 2D", "NORTH 2C" }, new[] { a.RouteId, a.Same[0] }.Order());
    }

    [Fact]
    public void AFlightThatTurnsBackBehindTheRunway_IsNotGivenTheRouteAhead()
    {
        // Takes off to the west, turns round by the south and goes away to the east: only its first mile is that of the route ahead.
        var ahead = new PublishedRoute("WEST 1A", "SID", "27", [At(0, 0), At(-30, 0)]);
        var back  = new PublishedRoute("SOUTH 1B", "SID", "27", [At(0, 0), At(-1, 0), At(-1, -3), At(30, -3)]);
        List<(double E, double N)> line = [.. Enumerable.Range(0, 10).Select(i => (-i * 0.1, 0.0)), .. Enumerable.Range(0, 30).Select(i => (-1.0, -i * 0.1)), .. Enumerable.Range(0, 200).Select(i => (-1 + i * 0.1, -3.0))];
        var flight = line.Select((p, i) => { var (lat, lon) = At(p.E, p.N); return new FlightSample(i * 2, lat, lon, 400 + i * 40); }).ToList();

        var both = RouteConformance.Check(flight, true, [ahead, back], Airport, Settings);
        Assert.Equal("SOUTH 1B", both.Assignment!.RouteId);
        Assert.Empty(both.Assignment.Same);
        Assert.True(both.Assignment.Share > 0.9, $"{both.Assignment.Share}");
        Assert.True(both.Candidates.Single(c => c.Id == "WEST 1A").Share < 0.2);

        // Alone, the route ahead is not given either: better none than a wrong one.
        var alone = RouteConformance.Check(flight, true, [ahead], Airport, Settings);
        Assert.Equal((RouteVerdict.NoRoute, null), (alone.Verdict, alone.Assignment));
    }

    [Fact]
    public void AFlightFarFromEveryRoute_IsComparedWithNone()
    {
        // Circuits 4 NM south of the approach axis: nothing of it is the approach.
        var check = Check(Landing(6.5, d => (1 + d, -4)), departure: false);
        Assert.Equal(RouteVerdict.NoRoute, check.Verdict);
        Assert.Null(check.Assignment);
        Assert.True(Assert.Single(check.Candidates).TrackOffsetNm > 3);
    }

    [Fact]
    public void TheClimbFloor_IsJudgedDuringTheFirstClimbOnly()
    {
        // Held level at 3 500 ft from 9 NM on: the floor of 200 ft per NM would pass above it at 17 NM.
        var level = Departure(lower: s => s > 7 ? 500 * s - 3465 : 0, toNm: 24);
        Assert.Equal(RouteVerdict.Followed, RouteConformance.Check(level, true, [NorthOn], Airport, Settings).Verdict);
        Assert.Equal(RouteVerdict.Deviated, RouteConformance.Check(level, true, [NorthOn], Airport, Settings with { FloorUntilFt = 6000 }).Verdict);
    }

    [Fact]
    public void TheCorridorDrawn_IsTheOneThatIsJudged()
    {
        var departure = RouteConformance.Shape(North, Airport, Settings);
        Assert.Equal(("NORTH 1A", "SID", "27"), (departure.Id, departure.Kind, departure.Runway));
        Assert.InRange(departure.LengthNm, 14, 15);                               // the whole route: shorter than the miles routes are told apart on
        Assert.Equal(2 * departure.Axis.Count, departure.Ring.Count);
        // Where the route turns to the north (to the right of a take-off to the west), the outer wall goes round the turn:
        // no place of it is nearer to the route than the half-width, as a flight is judged.
        var route = new RouteLine(North.Path, Airport, Settings.TurnRadiusNm);
        Assert.All(departure.Ring.Take(departure.Axis.Count), wall =>
        {
            var (along, offset, _) = route.Project(RouteLine.Flat(wall.Lat, wall.Lon, Airport));
            if (along > 2.2 && along < 3.8) Assert.InRange(Math.Abs(offset), RouteConformance.Limit(Settings, true, along, 0) - 0.03, 1.16);
        });
        // Narrow at the runway, 1.15 NM each side further on.
        double Width(int i) => RouteLine.NmPerDegree * Math.Abs(departure.Ring[i].Lat - departure.Ring[^(i + 1)].Lat);
        Assert.InRange(Width(0), 0.86, 0.89);                                     // 2 × (0.25 + 0.15 × 0.25 + 0.15)
        Assert.Equal(2.3, RouteLine.NmPerDegree * Math.Cos(Airport.Lat * Math.PI / 180) * Math.Abs(departure.Ring[departure.Axis.Count - 1].Lon - departure.Ring[departure.Axis.Count].Lon), 1);
        // A flight judged inside is inside the outline: its limit is the half-width drawn.
        Assert.Equal(1.15, RouteConformance.Limit(Settings, true, 10, 0), 3);

        // In height: from the least climb to the ceiling of the check.
        Assert.Equal(departure.Axis.Count, departure.LowFt.Count);
        Assert.Equal(0, departure.LowFt[0]);
        Assert.InRange(departure.LowFt[^1], 2800, 2900);                          // 200 ft per mile, less the slack; never above 2,900
        Assert.All(departure.HighFt, h => Assert.Equal(5000, h));

        var approach = RouteConformance.Shape(Approach, Airport, Settings);
        // Around the 3° slope: 50 ft over the threshold, about 1,960 ft six miles out.
        Assert.InRange(approach.HighFt[^1] - approach.LowFt[^1], 460, 480);
        Assert.InRange((approach.HighFt[^1] + approach.LowFt[^1]) / 2, 1950, 1970);
        Assert.True(approach.LowFt[0] < approach.LowFt[^1]);
        Assert.Equal(6, approach.LengthNm);
        // From the threshold outwards, on the axis of the runway.
        Assert.True(approach.Axis[0].Lon < approach.Axis[^1].Lon);
        Assert.All(approach.Axis, p => Assert.Equal(Airport.Lat, p.Lat, 4));
    }

    [Fact]
    public void WithoutARouteForTheMovement_NothingIsSaid()
    {
        Assert.Equal(RouteVerdict.NoRoute, RouteConformance.Check(Departure(), true, [Approach], Airport, Settings).Verdict);
        Assert.Equal(RouteVerdict.NoRoute, RouteConformance.Check([], true, Routes, Airport, Settings).Verdict);
        // A take-off to the east has nothing in common with routes that leave to the west.
        var east = Departure().Select(p => p with { Lon = 2 * Airport.Lon - p.Lon }).ToList();
        Assert.NotEqual(RouteVerdict.Followed, Check(east, departure: true).Verdict);
    }

    [Fact]
    public void ATurnTooSharpToCut_IsFlownOverItsPoint_ThenRoundACircle()
    {
        // East for 6 NM, then back to a point far to the west-north-west: a turn of about 170° to the left.
        (double Lat, double Lon)[] path = [At(0, 0), At(6, 0), At(-30, 6)];
        var line = new RouteLine(path, Airport, 1.2, flyOverRadiusNm: 1.7);
        // The route goes through its point, then east of it and round by the north.
        Assert.Equal(0, line.Project((6, 0)).OffsetNm, 3);
        Assert.Contains(line.Points, p => p.X > 7.6 && p.Y is > 1.2 and < 2.2);
        Assert.InRange(line.Points.Max(p => p.X), 7.65, 7.71);
        // Every place of the turn is on the circle centred 1.7 NM north of the point, and the line ends at the next point.
        Assert.All(line.Points.Where(p => p.X > 6.001), p => Assert.Equal(1.7, Math.Sqrt(Math.Pow(p.X - 6, 2) + Math.Pow(p.Y - 1.7, 2)), 3));
        Assert.Equal((-30.0, 6.0), (Math.Round(line.Points[^1].X, 3), Math.Round(line.Points[^1].Y, 3)));
        // A turn of 90° is cut as before, and nothing changes without a radius.
        Assert.DoesNotContain(new RouteLine([At(0, 0), At(-3, 0), At(-3, 12)], Airport, 1.2, flyOverRadiusNm: 1.7).Points, p => p.X < -3.001);
        Assert.DoesNotContain(new RouteLine(path, Airport, 1.2).Points, p => p.X > 6.001);

        // A departure that flies it that way follows its route; the walls drawn do not cross inside the turn.
        var route  = new PublishedRoute("BACK 1A", "SID", "09", path);
        var flight = new List<FlightSample>();
        for (double t = 0, nm = 0; nm < 14; t += 2, nm += 0.1)
        {
            var (place, _) = line.At(nm);
            var (lat, lon) = RouteLine.Place(place, Airport);
            flight.Add(new FlightSample(1_000_000 + t, lat, lon, 35 + 500 * nm));
        }
        Assert.Equal(RouteVerdict.Followed, RouteConformance.Check(flight, true, [route], Airport, Settings).Verdict);
        var shape = RouteConformance.Shape(route, Airport, Settings);
        Assert.All(shape.Ring, wall =>
        {
            var (along, offset, beyond) = line.Project(RouteLine.Flat(wall.Lat, wall.Lon, Airport));
            if (beyond == 0 && along > 0.5 && along < shape.LengthNm - 0.5) Assert.True(Math.Abs(offset) >= RouteConformance.Limit(Settings, true, along, 0) - 0.06, $"{along:0.00} {offset:0.00}");
        });
    }

    [Fact]
    public void ARouteLine_GivesTheDistanceAlong_TheSide_AndWhatIsBeyondItsEnds()
    {
        var line = new RouteLine([At(0, 0), At(-3, 0), At(-3, 12)], Airport, turnRadiusNm: 0);
        Assert.Equal(15, line.LengthNm, 2);
        var (along, offset, beyond) = line.Project(RouteLine.Flat(At(-2, 0.5).Lat, At(-2, 0.5).Lon, Airport));
        Assert.Equal((2, 0.5, 0), (Math.Round(along, 2), Math.Round(offset, 2), beyond));      // north of a westward leg: on its right
        Assert.Equal(-1, line.Project((1, 0)).Beyond);
        Assert.Equal(1, line.Project((-3, 13)).Beyond);
        // Not before where the aircraft already was.
        Assert.True(line.Project((-0.2, 0.1), fromNm: 6).AlongNm >= 6);
        // Rounded corners make the line shorter, and keep it within the corner.
        Assert.InRange(new RouteLine([At(0, 0), At(-3, 0), At(-3, 12)], Airport, 1.2).LengthNm, 14.2, 14.9);
    }

    [Fact]
    public void RoutesAreReadFromTheLoadedFile_WithoutArrivalsNorMissedApproaches()
    {
        string Path(params (double, double)[] p) => "[" + string.Join(",", p.Select(q => FormattableString.Invariant($"[{q.Item1},{q.Item2}]"))) + "]";
        var json = $$"""
            {"fixes":[],"procedures":[
              {"id":"NORTH 1A","kind":"SID","runway":"27","via":[],"path":{{Path(At(0, 0), At(-3, 0))}}},
              {"id":"ARRIVAL","kind":"STAR","runway":"","via":[],"path":{{Path(At(30, 0), At(9, 8))}}},
              {"id":"ILS 27","kind":"APP","runway":"27","via":[],"path":{{Path(At(9, 0), At(1, 0))}}},
              {"id":"MISSED 27","kind":"APP","runway":"27","via":[],"path":{{Path(At(1, 0), At(-9, 5))}}}]}
            """;
        Assert.Equal(["NORTH 1A", "ILS 27"], RouteCheckService.Routes(json, Airport).Select(r => r.Id));
    }
}
