using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>What is moving, as far as the picture on the map is concerned.</summary>
[JsonConverter(typeof(JsonStringEnumConverter<TrafficKind>))]
public enum TrafficKind
{
    /// <summary>An aircraft of unknown size.</summary>
    Jet,
    QuadJet, WideBody, NarrowBody, RegionalJet, BusinessJet, Fighter,
    QuadPropeller, LargePropeller, TwinPropeller, LightPropeller,
    Helicopter, Glider, Balloon,
    // Not aircraft: they make no aircraft noise.
    FireVehicle, BirdControl, ServiceVehicle, Beacon,
}

/// <summary>
/// Tells aircraft from airport vehicles, which carry the same transponders. No source is enough
/// alone: OpenSky nearly always sends "no information" as the category, and the registry knows only
/// some of the vehicles. So the registry comes first, then the category, then the name.
/// </summary>
public sealed partial class TrafficKindService(
    AircraftRegistryService registry, IRawPresenceService presence, NoiseDataService noise)
{
    public TrafficKind Of(string icao24, bool onGround)
    {
        var record = registry.Lookup(icao24);
        return Classify(icao24, record, noise.ForAircraft(record?.Typecode, record?.Model)?.MaxMtowTonnes,
            presence.GetCategory(icao24), presence.GetCallsign(icao24), onGround);
    }

    /// <summary>ICAO type designator from the registry, null when unknown.</summary>
    public string? TypeOf(string icao24) => registry.Lookup(icao24)?.Typecode is { Length: > 0 } type ? type.ToUpperInvariant() : null;

    public bool IsAircraft(string icao24, bool onGround) => IsAircraft(Of(icao24, onGround));

    public static bool IsAircraft(TrafficKind kind) => kind < TrafficKind.FireVehicle;

    /// <param name="mtow_t">Maximum takeoff weight of its type, null when unknown.</param>
    /// <param name="category">ADS-B emitter category, such as A3 or C2. Null when unknown.</param>
    public static TrafficKind Classify(string icao24, AircraftRecord? record, double? mtow_t, string? category, string? callsign, bool onGround)
    {
        var typecode = record?.Typecode?.ToUpperInvariant();
        if (typecode == "TWR") return TrafficKind.Beacon;
        if (typecode is "GND" or "GRND" or "SERV" or "EMER" || (record?.AircraftClass == "GRND"))
            return Vehicle(typecode == "EMER" || category == "C1", callsign, $"{record!.Model} {record.Registration}");

        // The type of a known aircraft is surer than a category typed into its transponder.
        if (typecode == "GLID") return TrafficKind.Glider;
        if (typecode == "BALL") return TrafficKind.Balloon;
        if (record?.AircraftClass is { Length: 3 } c)
        {
            if (c[0] is 'H' or 'G') return TrafficKind.Helicopter;   // G: gyrocopter
            return AircraftSize.Of(typecode, c, mtow_t, category);
        }

        if (typecode is null && IsVehicleAddress(icao24)) return Vehicle(category == "C1", callsign, null);

        switch (category)
        {
            case "C1" or "C2": return Vehicle(category == "C1", callsign, null);
            case "C3":         return TrafficKind.Beacon;
            case "A7":         return TrafficKind.Helicopter;
            case "B1":         return TrafficKind.Glider;
            case "B2":         return TrafficKind.Balloon;
        }

        // Only on the ground, for a type nobody knows: in the air, FIRE12 is a firefighting aircraft.
        return onGround && typecode is null && callsign is not null && VehicleName().IsMatch(callsign)
            ? Vehicle(false, callsign, null)
            : AircraftSize.Of(typecode, null, mtow_t, category);
    }

    /// <summary>
    /// Belgium keeps 448100 to 4481FF for airport vehicles: in the registry, those addresses are
    /// vehicles or unknown, never aircraft.
    /// </summary>
    private static bool IsVehicleAddress(string icao24) => icao24.StartsWith("4481", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The name sent now comes first: a transponder can move to another vehicle, and the registry
    /// still has the old one (448171 is FIRE021 there and calls itself BIRD395).
    /// </summary>
    private static TrafficKind Vehicle(bool emergency, string? callsign, string? registry)
        => Named(callsign)
        ?? (emergency ? TrafficKind.FireVehicle : Named(registry) ?? TrafficKind.ServiceVehicle);

    private static TrafficKind? Named(string? text)
        => text is null            ? null
         : Bird().IsMatch(text)    ? TrafficKind.BirdControl
         : Fire().IsMatch(text)    ? TrafficKind.FireVehicle
         : Service().IsMatch(text) ? TrafficKind.ServiceVehicle
         : null;

    // Names used at Brussels according to the registry (BIRD391, FIRE021, MAIN475, SUPP23, ENV1419)
    // or seen there (INSP381),
    // and FOLLOW ME cars.
    [GeneratedRegex(@"^((BIRD|FIRE|MAIN|SUPP|ENV|INSP)\d+|FOLLOW ?ME.*)$", RegexOptions.IgnoreCase)]
    private static partial Regex VehicleName();

    [GeneratedRegex(@"^((MAIN|SUPP|ENV|INSP)\d+|FOLLOW ?ME.*)$", RegexOptions.IgnoreCase)]
    private static partial Regex Service();

    [GeneratedRegex(@"\bFIRE|RESCUE|FEUER|POMPIER", RegexOptions.IgnoreCase)]
    private static partial Regex Fire();

    [GeneratedRegex(@"\bBIRD|WILDLIFE", RegexOptions.IgnoreCase)]
    private static partial Regex Bird();
}
