namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// Type of an aircraft the registry did not know, as told by adsb.lol: kept so that it is not
/// asked again after each start.
/// </summary>
public sealed class LearnedAircraft
{
    /// <summary>ICAO address, six lowercase hexadecimal characters.</summary>
    public string Icao24 { get; set; } = string.Empty;

    /// <summary>ICAO type designator, such as A21N.</summary>
    public string Typecode { get; set; } = string.Empty;

    public string? Registration { get; set; }

    public DateTime LearnedAtUtc { get; set; }
}
