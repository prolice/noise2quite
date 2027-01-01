using System.Collections.Concurrent;
using System.Text.Json;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Corridors;

/// <summary>
/// For an airport by the sea: departures that go out over the water must be high enough when they come back over land.
/// Chosen online for each airport, else from resources/land-return/ICAO.json; an airport with neither has no such rule.
/// </summary>
public sealed record LandReturnRule
{
    /// <summary>Turned off, it keeps its coast and its limit.</summary>
    public bool Enabled { get; init; } = true;
    /// <summary>The least altitude at the coast (ft).</summary>
    public double MinFt { get; init; } = 10_000;
    /// <summary>What the altitude sent by an aircraft is worth: one held level at the limit is not marked for a few feet.</summary>
    public double ToleranceFt { get; init; } = 100;
    /// <summary>Flown over the water before it counts as gone out to sea: the beach beside the runway is not a return.</summary>
    public double MinSeaNm { get; init; } = 2;
    /// <summary>A shorter time over land is a cape that was brushed.</summary>
    public double MinSeconds { get; init; } = 10;
    /// <summary>No position for longer than this around the coast: the altitude there is not interpolated.</summary>
    public double GapSeconds { get; init; } = 20;
    /// <summary>South, west, north, east: where <see cref="Land"/> is known. A flight is followed until it leaves it.</summary>
    public double[] Box { get; init; } = [];
    /// <summary>Outlines of the land: latitude and longitude. What is in two of them is water again.</summary>
    public double[][][] Land { get; init; } = [];
    public string Source { get; init; } = "";

    public bool Knows(double lat, double lon) => lat >= Box[0] && lon >= Box[1] && lat <= Box[2] && lon <= Box[3];

    public bool IsLand(double lat, double lon) => Land.Count(r => Inside(r, lat, lon)) % 2 == 1;

    public static bool Inside(double[][] outline, double lat, double lon)
    {
        var inside = false;
        for (int i = 0, j = outline.Length - 1; i < outline.Length; j = i++)
        {
            var (a, b) = (outline[i], outline[j]);
            if (a[0] > lat != b[0] > lat && lon < (b[1] - a[1]) * (lat - a[0]) / (b[0] - a[0]) + a[1]) inside = !inside;
        }
        return inside;
    }
}

/// <param name="PressureFt">As the aircraft sends it, for the standard pressure: what its crew reads and is cleared to above the transition altitude (flight levels).</param>
/// <param name="SeaLevelFt">Above sea level, corrected with the weather.</param>
public readonly record struct AltitudeSample(double Utc, double Lat, double Lon, double? PressureFt, double? SeaLevelFt);

public enum LandReturnStatus
{
    /// <summary>At the least altitude or higher.</summary>
    Above,
    Below,
    /// <summary>It came back, but no position near the coast tells at which altitude.</summary>
    Unknown,
}

/// <summary>Where a departure that had gone out to sea came back over land; the lowest time when it did so more than once.</summary>
/// <param name="AltitudeFt">The altitude compared: that of the flight level, else the one above sea level. Null when unknown.</param>
/// <param name="SeaNm">Flown over the water before.</param>
public sealed record LandReturn(LandReturnStatus Status, double Utc, double Lat, double Lon, double? AltitudeFt, double? SeaLevelFt, double LimitFt, double SeaNm)
{
    /// <summary>Null when the flight did not go out to sea, or did not come back as far as it was recorded.</summary>
    public static LandReturn? Of(IReadOnlyList<AltitudeSample> flight, LandReturnRule rule)
    {
        var points = flight.Where(p => (p.PressureFt ?? p.SeaLevelFt) is not null).TakeWhile(p => rule.Knows(p.Lat, p.Lon)).ToList();
        if (points.Count < 2) return null;
        var land = points.Select(p => rule.IsLand(p.Lat, p.Lon)).ToArray();

        LandReturn? lowest = null;
        var sea = 0.0;
        for (var i = 1; i < points.Count; i++)
        {
            var (a, b) = (points[i - 1], points[i]);
            if (!land[i]) { sea += Nm(a, b); continue; }
            if (land[i - 1]) continue;
            // From the water to the land: how long does it stay there?
            var end = i;
            while (end + 1 < points.Count && land[end + 1]) end++;
            var (place, share) = Coast(a, b, rule);
            var until = end + 1 < points.Count ? points[end + 1].Utc : points[end].Utc;
            if (until - place.Utc < rule.MinSeconds) continue;
            var flown = sea + Nm(a, place);
            if (flown >= rule.MinSeaNm)
            {
                var here = At(a, b, place, share, rule, flown);
                // One that is known to be too low says more than one that is not known.
                if (lowest is null || Rank(here) < Rank(lowest)) lowest = here;
            }
            sea = 0;
            i = end;
        }
        return lowest;

        static double Rank(LandReturn r) => r.Status switch { LandReturnStatus.Below => r.AltitudeFt ?? 0, LandReturnStatus.Unknown => 1e6, _ => 2e6 + (r.AltitudeFt ?? 0) };
    }

    private static LandReturn At(AltitudeSample a, AltitudeSample b, AltitudeSample place, double share, LandReturnRule rule, double sea)
    {
        // Both ends are read on the same scale: the two differ by hundreds of feet.
        var pressure = a.PressureFt is not null && b.PressureFt is not null;
        double? from = pressure ? a.PressureFt : a.SeaLevelFt, to = pressure ? b.PressureFt : b.SeaLevelFt;
        LandReturn Answer(LandReturnStatus status, double? altitude, double? seaLevel) => new(status, place.Utc, place.Lat, place.Lon, altitude, seaLevel, rule.MinFt, sea);
        if (from is not { } x || to is not { } y) return Answer(LandReturnStatus.Unknown, null, null);

        var limit = rule.MinFt - rule.ToleranceFt;
        // After a hole, only what is the same on both sides of it can be said.
        if (b.Utc - a.Utc > rule.GapSeconds && x < limit != y < limit) return Answer(LandReturnStatus.Unknown, null, null);
        var altitude = x + (y - x) * share;
        return Answer(altitude < limit ? LandReturnStatus.Below : LandReturnStatus.Above, altitude, a.SeaLevelFt + (b.SeaLevelFt - a.SeaLevelFt) * share);
    }

    /// <summary>The coast between a position over the water and the next one over land.</summary>
    private static (AltitudeSample Place, double Share) Coast(AltitudeSample a, AltitudeSample b, LandReturnRule rule)
    {
        double water = 0, land = 1;
        for (var k = 0; k < 12; k++)
        {
            var middle = (water + land) / 2;
            if (rule.IsLand(a.Lat + (b.Lat - a.Lat) * middle, a.Lon + (b.Lon - a.Lon) * middle)) land = middle; else water = middle;
        }
        return (new(a.Utc + (b.Utc - a.Utc) * land, a.Lat + (b.Lat - a.Lat) * land, a.Lon + (b.Lon - a.Lon) * land, null, null), land);
    }

    private static double Nm(AltitudeSample a, AltitudeSample b)
    {
        var (x, y) = RouteLine.Flat(b.Lat, b.Lon, (a.Lat, a.Lon));
        return Math.Sqrt(x * x + y * y);
    }
}

/// <summary>The rule of each airport that has one. What an administrator saved (AppSettings) comes before the shipped file.</summary>
/// <param name="scopes">Without it, only the shipped files.</param>
public sealed class LandReturnRules(ResourcePathResolver files, IServiceScopeFactory? scopes = null)
{
    private const string KeyPrefix = "land-return:";
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);
    private readonly ConcurrentDictionary<string, LandReturnRule?> _rules = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>Null when there is none, or when it is turned off.</summary>
    public LandReturnRule? Of(string icao) => Kept(icao) is { Enabled: true } rule ? rule : null;

    /// <summary>The one turned off included.</summary>
    public LandReturnRule? Kept(string icao) => _rules.GetOrAdd(icao, code =>
    {
        code = code.ToUpperInvariant();
        using var scope = scopes?.CreateScope();
        if (scope?.ServiceProvider.GetRequiredService<AppDbContext>().AppSettings.Find(KeyPrefix + code) is { } row) return JsonSerializer.Deserialize<LandReturnRule>(row.Value, Web);
        var file = files.Resolve("resources", "land-return", $"{code}.json");
        return File.Exists(file) ? JsonSerializer.Deserialize<LandReturnRule>(File.ReadAllText(file), Web) : null;
    });

    /// <param name="rule">Null: what was saved online is forgotten.</param>
    public async Task SaveAsync(string icao, LandReturnRule? rule, CancellationToken ct)
    {
        using var scope = (scopes ?? throw new InvalidOperationException("The rules cannot be changed without a database.")).CreateScope();
        var (db, key) = (scope.ServiceProvider.GetRequiredService<AppDbContext>(), KeyPrefix + icao.ToUpperInvariant());
        var row = await db.AppSettings.FindAsync([key], ct);
        if (rule is null) { if (row is not null) db.AppSettings.Remove(row); }
        else
        {
            if (row is null) db.AppSettings.Add(row = new AppSetting { Key = key });
            row.Value = JsonSerializer.Serialize(rule, Web);
        }
        await db.SaveChangesAsync(ct);
        _rules.TryRemove(icao, out _);
    }
}
