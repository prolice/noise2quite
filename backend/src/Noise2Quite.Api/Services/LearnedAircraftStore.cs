using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Keeps in the database the types <see cref="AircraftTypeFinder"/> got from adsb.lol, and gives
/// them back to the registry at each start: an aircraft missing from the registry is asked once.
/// </summary>
public sealed class LearnedAircraftStore(
    IServiceScopeFactory scopes, AircraftRegistryService registry, ILogger<LearnedAircraftStore> log)
{
    /// <summary>An address goes to another aircraft when the first one leaves its country: ask again after that.</summary>
    public static readonly TimeSpan KeptFor = TimeSpan.FromDays(180);

    /// <summary>The registry keeps 5,000 learned aircraft: the most recent ones are enough.</summary>
    private const int MaxLoaded = 2_000;

    /// <summary>Called once at startup, after the migrations.</summary>
    public async Task LoadAsync(DateTime utcNow, CancellationToken ct = default)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db    = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var limit = utcNow - KeptFor;
        await db.LearnedAircraft.Where(a => a.LearnedAtUtc < limit).ExecuteDeleteAsync(ct);

        var kept = await db.LearnedAircraft.AsNoTracking()
            .OrderByDescending(a => a.LearnedAtUtc).Take(MaxLoaded).ToListAsync(ct);
        foreach (var a in kept) registry.Learn(a.Icao24, a.Typecode, a.Registration);
        log.LogInformation("[Types] {Count} aircraft types learned from adsb.lol read from the database.", kept.Count);
    }

    public async Task SaveAsync(
        IReadOnlyCollection<(string Address, string Type, string? Registration)> found, DateTime utcNow, CancellationToken ct = default)
    {
        if (found.Count == 0) return;
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        var latest = found
            .Select(f => new LearnedAircraft
            {
                Icao24       = f.Address.Trim().ToLowerInvariant(),
                Typecode     = f.Type.Trim().ToUpperInvariant(),
                Registration = f.Registration,
                LearnedAtUtc = utcNow,
            })
            .Where(a => a.Icao24.Length == 6 && a.Typecode.Length <= 8 && a.Registration is not { Length: > 16 })
            .GroupBy(a => a.Icao24).Select(g => g.Last()).ToList();

        var addresses = latest.Select(a => a.Icao24).ToList();
        var known = await db.LearnedAircraft.Where(a => addresses.Contains(a.Icao24)).ToDictionaryAsync(a => a.Icao24, ct);
        foreach (var a in latest)
        {
            if (!known.TryGetValue(a.Icao24, out var row)) { db.LearnedAircraft.Add(a); continue; }
            (row.Typecode, row.Registration, row.LearnedAtUtc) = (a.Typecode, a.Registration, a.LearnedAtUtc);
        }
        await db.SaveChangesAsync(ct);
    }
}
