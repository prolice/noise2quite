namespace Noise2Quite.Api.Corridors;

/// <summary>One flight against its route as the site receives it, and as the daily check stores it.</summary>
public static class RouteCheckJson
{
    public static object Flight(FlightRouteCheck f, bool positions, bool paths) => new
    {
        Id = $"{f.Track.StartUtc}_{f.Track.Icao24}", f.Track.Icao24, f.Track.Callsign, f.Track.AircraftType, f.Track.Kind, f.Track.StartUtc, f.Track.EndUtc,
        f.Check.Verdict, f.Reason, Route = f.Check.RouteId, f.Check.Runway, f.Check.BenefitOfDoubt,
        Assignment = f.Check.Assignment is { } a ? new
        {
            Route = a.RouteId, a.Runway, OffsetNm = Math.Round(a.OffsetNm, 2), Confidence = Math.Round(a.Confidence, 2), a.Same,
            Next = a.NextId, NextOffsetNm = a.NextOffsetNm is { } n ? Math.Round(n, 2) : (double?)null, TrackNm = Math.Round(a.TrackNm, 1), a.Positions, Share = Math.Round(a.Share, 3),
        } : null,
        f.SampleCount, FirstHeightFt = Round(f.FirstHeightFt), LastHeightFt = Round(f.LastHeightFt),
        Judged = f.Check.Verdict == RouteVerdict.NoRoute ? 0 : f.Check.Candidates.FirstOrDefault(c => c.Id == f.Check.RouteId)?.Positions ?? 0,
        MeanOffsetNm = f.Check.Candidates.FirstOrDefault(c => c.Id == f.Check.RouteId) is { } own ? Math.Round(own.MeanOffsetNm, 3) : (double?)null,
        GapShare = Math.Round(f.Check.GapShare, 3),
        Candidates = f.Check.Candidates.Select(c => new
        {
            c.Id, c.Runway, MeanOffsetNm = Math.Round(c.MeanOffsetNm, 3), c.Positions,
            TrackOffsetNm = Math.Round(c.TrackOffsetNm, 3), c.TrackPositions, TrackNm = Math.Round(c.TrackNm, 1), Share = Math.Round(c.Share, 3),
        }),
        Excursions = f.Check.Excursions.Select(e => new
        {
            e.Vertical, e.Kept, FromUtc = Math.Round(e.FromUtc, 1), ToUtc = Math.Round(e.ToUtc, 1), Seconds = Math.Round(e.Seconds, 1),
            FromNm = Math.Round(e.FromNm, 2), ToNm = Math.Round(e.ToNm, 2), Max = Math.Round(e.Max, e.Vertical ? 0 : 2), Over = Math.Round(e.Over, e.Vertical ? 0 : 2),
            e.Side, HeightFt = Math.Round(e.HeightFt), e.Lat, e.Lon, Entry = Place(e.Entry, e.Vertical), Exit = e.Exit is { } x ? Place(x, e.Vertical) : null,
        }),
        LandReturn = f.LandReturn is { } back ? new
        {
            back.Status, Utc = Math.Round(back.Utc, 1), Lat = Math.Round(back.Lat, 5), Lon = Math.Round(back.Lon, 5),
            AltitudeFt = Round(back.AltitudeFt), SeaLevelFt = Round(back.SeaLevelFt), back.LimitFt, SeaNm = Math.Round(back.SeaNm, 1),
        } : null,
        Gaps = f.Check.Gaps.Select(g => new { FromUtc = Math.Round(g.FromUtc, 1), ToUtc = Math.Round(g.ToUtc, 1), FromNm = Math.Round(g.FromNm, 2), ToNm = Math.Round(g.ToNm, 2) }),
        // Along the route, to the side, limit there, outside: the line of the flight in its corridor.
        Path = paths ? f.Check.Positions.Select(p => new[] { Math.Round(p.AlongNm, 2), Math.Round(p.OffsetNm, 2), Math.Round(p.LimitNm, 2), p.Outside ? 1 : 0 }) : null,
        PositionFields = positions ? new[] { "utc", "lat", "lon", "heightFt", "alongNm", "offsetNm", "limitNm", "verticalFt", "verticalLimitFt", "outside" } : null,
        Positions = positions ? f.Check.Positions.Select(p => new double?[]
            { Math.Round(p.Utc, 1), p.Lat, p.Lon, Math.Round(p.HeightFt), Math.Round(p.AlongNm, 3), Math.Round(p.OffsetNm, 3), Math.Round(p.LimitNm, 3),
              p.VerticalFt is { } v ? Math.Round(v) : null, p.VerticalLimitFt is { } l ? Math.Round(l) : null, p.Outside ? 1 : 0 }) : null,
        // Everything recorded in the air, to draw the flight: time, place, height above the runway.
        Track = positions ? f.Samples.Select(p => new[] { Math.Round(p.Utc, 1), Math.Round(p.Lat, 5), Math.Round(p.Lon, 5), Math.Round(p.HeightFt) }) : null,
    };

    private static object Place(Crossing c, bool vertical) => new
    {
        Utc = Math.Round(c.Utc, 1), Lat = Math.Round(c.Lat, 5), Lon = Math.Round(c.Lon, 5), HeightFt = Math.Round(c.HeightFt),
        AlongNm = Math.Round(c.AlongNm, 2), Limit = Math.Round(c.Limit, vertical ? 0 : 2), c.Exact, OutDeg = Math.Round(c.OutDeg),
    };

    private static double? Round(double? value) => value is { } v ? Math.Round(v) : null;
}
