using System.Collections.Concurrent;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Asks adsb.lol for the type of the aircraft the registry does not know, or knows wrongly: it is
/// some months old, and the address of an aircraft that left a country is given to another one.
/// The type decides the noise and the picture. The answers are kept by <see cref="LearnedAircraftStore"/>.
/// </summary>
public sealed class AircraftTypeFinder(
    AircraftRegistryService registry, AdsbLolService adsbLol, LearnedAircraftStore store, ILogger<AircraftTypeFinder> log)
{
    /// <summary>adsb.lol accepts 500 requests a day, and replaces OpenSky when it fails: keep most of them.</summary>
    public const int MaxRequestsPerDay = 150;

    private const int MaxPerRequest = 50;

    private static readonly TimeSpan AskAgainAfter = TimeSpan.FromHours(6);

    // No piston aircraft in service flies this fast or this high.
    private const double MaxPistonSpeed_mps = 150, MaxPistonAltitude_m = 8_000;

    private readonly ConcurrentDictionary<string, DateTime> _asked = new();
    private DateTime _day;
    private int      _requests;

    /// <summary>Called after each poll. Each aircraft is asked for once, all of them in one request.</summary>
    public async Task FindAsync(IReadOnlyList<AircraftState> aircraft, DateTime utcNow, CancellationToken ct = default)
    {
        if (!adsbLol.IsAvailable) return;
        if (_day != utcNow.Date) (_day, _requests) = (utcNow.Date, 0);
        if (_requests >= MaxRequestsPerDay) return;

        foreach (var (address, at) in _asked)
            if (utcNow - at > AskAgainAfter) _asked.TryRemove(address, out _);

        var unknown = aircraft.Where(a => !a.OnGround && !_asked.ContainsKey(a.Icao24) && IsUnknown(a))
            .Select(a => a.Icao24).Take(MaxPerRequest).ToList();
        if (unknown.Count == 0) return;

        _requests++;
        foreach (var address in unknown) _asked[address] = utcNow;
        var found = await adsbLol.GetTypesAsync(unknown, ct) ?? [];
        foreach (var (address, type, registration) in found) registry.Learn(address, type, registration);
        log.LogInformation("[Types] adsb.lol knows {Found} of {Asked} aircraft missing from the registry.", found.Count, unknown.Count);
        await store.SaveAsync(found, utcNow, ct);
    }

    private bool IsUnknown(AircraftState a)
        => registry.Lookup(a.Icao24) is not { Typecode: not null } record
        || (record.AircraftClass is { Length: 3 } c && c[2] == 'P'
            && (a.Velocity > MaxPistonSpeed_mps || a.BaroAltitude > MaxPistonAltitude_m));
}
