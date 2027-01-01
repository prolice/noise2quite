using System.Text.Json;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Corridors;

/// <summary>One archived flight against the published routes. <see cref="Reason"/>: why nothing could be said, when so.</summary>
/// <param name="Reason">rebuilt, no-height, no-route (none of this kind is loaded), off-routes (no corridor holds enough of it), not-in-reach (nothing recorded where routes are judged), holes.</param>
/// <param name="Samples">Airborne positions with a height, all of them only when asked for.</param>
public sealed record FlightRouteCheck(FlightTrack Track, RouteCheck Check, string? Reason, int SampleCount, double? FirstHeightFt, double? LastHeightFt, IReadOnlyList<FlightSample> Samples)
{
    /// <summary>Null: no such rule at this airport, an arrival, or a flight that did not come back over land after going out to sea.</summary>
    public LandReturn? LandReturn { get; init; }
}

/// <summary>What a period holds, with the movements that are not compared with any route.</summary>
/// <param name="Light">Departures and arrivals of aircraft under <see cref="AircraftWeight.Limit_t"/>.</param>
public sealed record RouteCheckPeriod(IReadOnlyList<FlightRouteCheck> Flights, int Overflights, int Local, int Light, int Routes, int DepartureRoutes, int ApproachRoutes);

/// <summary>
/// Compares the archived departures and arrivals of a period with the routes loaded for the airport. Nothing is stored:
/// the result only depends on the archive, on the routes and on <see cref="CorridorSettings"/>.
/// </summary>
public sealed class RouteCheckService(TrackHistoryService history, PastTrafficService traffic, AirportProceduresService procedures,
    AircraftRegistryService registry, NoiseDataService noise, IOptions<CorridorSettings> settings, LandReturnRules landReturns)
{
    /// <summary>An approach ends at a threshold; a missed approach, drawn from it, is not one to compare a landing with.</summary>
    private const double ThresholdWithinNm = 2;

    public CorridorSettings Settings => settings.Value;
    public LandReturnRule? LandReturnRule(ActiveAirport airport) => landReturns.Of(airport.Icao);

    /// <summary>Null when no route is loaded for the airport.</summary>
    public async Task<IReadOnlyList<PublishedRoute>?> RoutesAsync(ActiveAirport airport, CancellationToken ct)
        => await procedures.ReadAsync(airport.Icao, ct) is { } json ? Routes(json, (airport.Lat, airport.Lon)) : null;

    public static IReadOnlyList<PublishedRoute> Routes(string json, (double Lat, double Lon) airport)
    {
        using var file = JsonDocument.Parse(json);
        var routes = new List<PublishedRoute>();
        foreach (var p in file.RootElement.GetProperty("procedures").EnumerateArray())
        {
            var kind = p.GetProperty("kind").GetString()!;
            var path = p.GetProperty("path").EnumerateArray().Select(q => (q[0].GetDouble(), q[1].GetDouble())).ToList();
            if (kind is not ("SID" or "APP") || path.Count < 2) continue;
            if (kind == "APP" && Far(path[^1])) continue;
            routes.Add(new PublishedRoute(p.GetProperty("id").GetString()!, kind, p.GetProperty("runway").GetString() ?? "", path));
        }
        return routes;

        bool Far((double Lat, double Lon) end)
        {
            var (x, y) = RouteLine.Flat(end.Lat, end.Lon, airport);
            return Math.Sqrt(x * x + y * y) > ThresholdWithinNm;
        }
    }

    public async Task<RouteCheckPeriod> PeriodAsync(ActiveAirport airport, IReadOnlyList<PublishedRoute> routes, long fromUtc, long toUtc, bool positions, CancellationToken ct)
    {
        var period = await history.ReadAsync(airport, fromUtc, toUtc, ct);
        var moves   = period.Tracks.Where(t => t.Kind is TrackKind.Departure or TrackKind.Arrival).ToList();
        var judged  = moves.Where(t => !IsLight(t)).ToList();
        var flights = judged
            .Select(t => Check(airport, routes, t, period.Weather, positions)).ToList();
        return new(flights, period.Tracks.Count(t => t.Kind == TrackKind.Overflight), period.Tracks.Count(t => t.Kind == TrackKind.Local), moves.Count - judged.Count,
            routes.Count, routes.Count(r => r.Kind == "SID"), routes.Count(r => r.Kind == "APP"));
    }

    /// <summary>Too light to be compared with the routes. The type recorded with the flight comes first, then the registry.</summary>
    public bool IsLight(FlightTrack track)
    {
        var record = registry.Lookup(track.Icao24);
        var type   = track.AircraftType is { Length: > 0 } t ? t : record?.Typecode;
        // The model and the class of the registry are those of its own type.
        var same   = type is null || string.Equals(type, record?.Typecode, StringComparison.OrdinalIgnoreCase);
        return AircraftWeight.IsLight(type, registry.ClassOf(type) ?? (same ? record?.AircraftClass : null), noise.ForAircraft(type, same ? record?.Model : null)?.MaxMtowTonnes);
    }

    public FlightRouteCheck Check(ActiveAirport airport, IReadOnlyList<PublishedRoute> routes, FlightTrack track, IReadOnlyList<WeatherReport> weather, bool positions)
        => AgainstRoutes(airport, routes, track, weather, positions) with { LandReturn = Return(airport, track, weather) };

    /// <summary>It needs an altitude at the coast and no route: a track rebuilt from scattered positions, or far from every route, is looked at too.</summary>
    private LandReturn? Return(ActiveAirport airport, FlightTrack track, IReadOnlyList<WeatherReport> weather)
    {
        if (track.Kind != TrackKind.Departure || LandReturnRule(airport) is not { } rule) return null;
        var flight   = traffic.Of(track, weather);
        var received = TrackPoints.Read(track.Points, track.StartUtc);
        // The recorded positions, one for one, without the estimated start of the flight.
        return Corridors.LandReturn.Of(received.Zip(flight.Points.Skip(flight.Before), (r, p) => new AltitudeSample(r.Utc, r.Lat, r.Lon, r.PressureFt, p.AltM / 0.3048)).ToList(), rule);
    }

    private FlightRouteCheck AgainstRoutes(ActiveAirport airport, IReadOnlyList<PublishedRoute> routes, FlightTrack track, IReadOnlyList<WeatherReport> weather, bool positions)
    {
        var departure = track.Kind == TrackKind.Departure;
        // A track put together from scattered positions has no turn of its own to judge.
        if (track.Rebuilt) return new(track, RouteCheck.None with { Verdict = RouteVerdict.NotAssessable }, "rebuilt", 0, null, null, []);
        var flight  = traffic.Of(track, weather);
        var samples = flight.Points.Skip(flight.Before).Take(flight.Points.Count - flight.Before - flight.After)
            .Where(p => p is { AltM: not null, OnGround: false, IsOutlier: false })
            .Select(p => new FlightSample(new DateTimeOffset(p.TimestampUtc, TimeSpan.Zero).ToUnixTimeMilliseconds() / 1000.0, p.Lat, p.Lon, (p.AltM!.Value - airport.ElevationM) / 0.3048))
            .ToList();
        var own    = RunwayUsed.Routes(routes, departure, RunwayUsed.Of(samples, departure, airport.Runways, (airport.Lat, airport.Lon)));
        var check  = RouteConformance.Check(samples, departure, own, (airport.Lat, airport.Lon), settings.Value);
        var reason = check.Verdict switch
        {
            RouteVerdict.NoRoute when samples.Count == 0 => "no-height",
            RouteVerdict.NoRoute when !routes.Any(r => r.Kind == (departure ? "SID" : "APP")) => "no-route",
            RouteVerdict.NoRoute when check.Candidates.Count > 0 => "off-routes",
            RouteVerdict.NoRoute       => "not-in-reach",
            RouteVerdict.NotAssessable => "holes",
            _ => null,
        };
        return new(track, positions ? check : check with { Positions = [] }, reason, samples.Count,
            samples.Count > 0 ? samples[0].HeightFt : null, samples.Count > 0 ? samples[^1].HeightFt : null, positions ? samples : []);
    }
}
