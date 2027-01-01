using System.Net;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using Noise2Quite.Api.Common;

namespace Noise2Quite.Tracks;

/// <summary>An aircraft in flight, as the API of adsb.lol sees it now. Feet, knots, feet per minute.</summary>
public sealed record SeenAircraft(string Icao24, double Lat, double Lon, double AltitudeFt, double? SpeedKt, double? RateFpm);

/// <summary>What one look saw for one airport.</summary>
/// <param name="ToRead">Aircraft that may have come near since the look before: their trace will tell.</param>
/// <param name="Near">Those that were near at that moment: their trace must have a passage then.</param>
public sealed record SeenNear(IReadOnlyList<string> ToRead, IReadOnlyList<string> Near);

/// <summary>All the aircraft around the airports recorded, at one moment.</summary>
/// <param name="Aircraft">Where each one was, for the next look.</param>
public sealed record Look(DateTime Utc, IReadOnlyDictionary<string, SeenNear> Airports, IReadOnlyList<SeenAircraft> Aircraft);

/// <summary>
/// The API gives the whole trace of an aircraft over its last 24 hours, but only to who knows which aircraft to ask for.
/// So the agent looks every few minutes at who flies there.
/// </summary>
public static class Looks
{
    public static readonly TimeSpan Every = TimeSpan.FromMinutes(5);
    /// <summary>With a longer hole between two looks, an aircraft could have come and gone: the archive is to be used.</summary>
    public static readonly TimeSpan MaxHole = TimeSpan.FromMinutes(20);
    /// <summary>The API refuses wider circles.</summary>
    public const double MaxRadiusNm = 250;
    private const double MarginKm = 5, MarginFt = 1500, ClimbFpm = 4000, LevelFpm = 2500, TurnKm = 10, KmPerNm = 1.852;

    public static Look Of(DateTime utc, Look? before, IEnumerable<SeenAircraft> aircraft, IReadOnlyList<TrackedAirport> airports, TrackArea area)
    {
        var since = before is { } b && b.Utc < utc ? utc - b.Utc : Every;
        if (since > MaxHole) (since, before) = (MaxHole, null);
        var all  = aircraft.DistinctBy(x => x.Icao24).ToList();
        var were = before?.Aircraft.ToDictionary(x => x.Icao24) ?? [];
        return new Look(utc, airports.ToDictionary(a => a.Icao, a => new SeenNear(
            all.Where(x => were.TryGetValue(x.Icao24, out var was) ? CameNear(was, x, a, area) : MayHaveBeenNear(x, a, area, since.TotalSeconds)).Select(x => x.Icao24).ToList(),
            all.Where(x => IsNear(x, a, area)).Select(x => x.Icao24).ToList())), all);
    }

    /// <summary>Seen twice: the way between the two, with some room for a turn, and the lower of the two heights.</summary>
    internal static bool CameNear(SeenAircraft was, SeenAircraft now, TrackedAirport a, TrackArea area)
    {
        if (Math.Min(was.AltitudeFt, now.AltitudeFt) > area.MaxAltitudeFt + MarginFt) return false;
        // Flat enough at this size
        var (kmLat, kmLon) = (111.2, 111.2 * Math.Cos(a.Lat * Math.PI / 180));
        var (x0, y0) = ((was.Lon - a.Lon) * kmLon, (was.Lat - a.Lat) * kmLat);
        var (dx, dy) = ((now.Lon - was.Lon) * kmLon, (now.Lat - was.Lat) * kmLat);
        var part = dx * dx + dy * dy is var length and > 0 ? Math.Clamp(-(x0 * dx + y0 * dy) / length, 0, 1) : 0;
        return Math.Sqrt(Math.Pow(x0 + part * dx, 2) + Math.Pow(y0 + part * dy, 2)) <= area.RadiusKm + MarginKm + TurnKm;
    }

    /// <summary>Well inside: no doubt that its trace has a passage.</summary>
    private static bool IsNear(SeenAircraft x, TrackedAirport a, TrackArea area)
        => x.AltitudeFt <= area.MaxAltitudeFt - 1000 && Km(x, a) <= area.RadiusKm - 2;

    /// <summary>Not seen by the look before: it may have taken off since, and left at full speed. One that comes down is seen later.</summary>
    internal static bool MayHaveBeenNear(SeenAircraft x, TrackedAirport a, TrackArea area, double seconds)
    {
        var climbed = x.RateFpm switch { null or > 300 => ClimbFpm, < -300 => 0, _ => LevelFpm } / 60 * seconds;
        var flown   = (x.SpeedKt ?? 450) * KmPerNm / 3600 * seconds * 1.1;
        return x.AltitudeFt - climbed <= area.MaxAltitudeFt + MarginFt && Km(x, a) <= area.RadiusKm + MarginKm + flown;
    }

    private static double Km(SeenAircraft x, TrackedAirport a) => Geo.HaversineKm(a.Lat, a.Lon, x.Lat, x.Lon);

    /// <summary>As few circles as possible around all the airports, that of the first one first: each one is a request.</summary>
    public static IReadOnlyList<(double Lat, double Lon, int RadiusNm, IReadOnlyList<TrackedAirport> Airports)> Circles(IReadOnlyList<TrackedAirport> airports, TrackArea area)
    {
        // As far as an aircraft can go between two looks that have missed some others.
        var reach = area.RadiusKm + MarginKm + 300 * MaxHole.TotalSeconds / 2 / 1000;
        var (circles, left) = (new List<(double, double, int, IReadOnlyList<TrackedAirport>)>(), airports.ToList());
        while (left.Count > 0)
        {
            var group = new List<TrackedAirport> { left[0] };
            foreach (var a in left.Skip(1)) if (Around([.. group, a]).Km / KmPerNm <= MaxRadiusNm) group.Add(a);
            var (lat, lon, km) = Around(group);
            circles.Add((lat, lon, (int)Math.Min(MaxRadiusNm, Math.Ceiling(km / KmPerNm)), group));
            left.RemoveAll(group.Contains);
        }
        return circles;

        (double Lat, double Lon, double Km) Around(List<TrackedAirport> group)
        {
            var (lat, lon) = ((group.Min(a => a.Lat) + group.Max(a => a.Lat)) / 2, (group.Min(a => a.Lon) + group.Max(a => a.Lon)) / 2);
            return (lat, lon, group.Max(a => Geo.HaversineKm(lat, lon, a.Lat, a.Lon)) + reach);
        }
    }

    /// <summary>The longest time of this UTC day without a look at this airport. A look also tells of the time before it.</summary>
    public static TimeSpan Hole(DateOnly day, string airport, IEnumerable<Look> looks)
    {
        var (from, to) = (day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc), day.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc));
        var (last, hole) = (from, TimeSpan.Zero);
        foreach (var utc in looks.Where(l => l.Airports.ContainsKey(airport)).Select(l => l.Utc).Where(t => t > from).Order())
        {
            if (utc - last > hole) hole = utc - last;
            last = utc;
            if (last >= to) return hole;
        }
        return to - last > hole ? to - last : hole;
    }
}

public interface ILookStore
{
    /// <summary>Kept without the places of the aircraft, which only the next look needs.</summary>
    Task SaveAsync(Look look, CancellationToken ct);
    /// <summary>Those of this UTC day.</summary>
    Task<IReadOnlyList<Look>> ReadAsync(DateOnly day, CancellationToken ct);
    /// <summary>The last one, with its aircraft.</summary>
    Task<Look?> LastAsync(CancellationToken ct);
    /// <summary>The airports to look at, as the site said at the last run: it is not asked every five minutes.</summary>
    Task<IReadOnlyList<TrackedAirport>?> AirportsAsync(CancellationToken ct);
    Task SaveAirportsAsync(IReadOnlyList<TrackedAirport> airports, CancellationToken ct);
}

/// <summary>Beside the tracks, for three days.</summary>
public sealed class CosmosLookStore(Container container) : ILookStore
{
    private const string Now = "looks", Last = "last", Airports = "airports";
    private const int KeepSeconds = 3 * 86400;
    public sealed record LookDocument(string Id, string Day, Look Look, int Ttl);
    public sealed record AirportsDocument(string Id, string Day, IReadOnlyList<TrackedAirport> Airports, int Ttl);

    private static string PartitionOf(DateOnly day) => $"looks|{day:yyyy-MM-dd}";

    public async Task SaveAsync(Look look, CancellationToken ct)
    {
        var partition = PartitionOf(DateOnly.FromDateTime(look.Utc));
        await Write(new LookDocument($"{look.Utc:HHmmss}", partition, look with { Aircraft = [] }, KeepSeconds), partition, ct);
        await Write(new LookDocument(Last, Now, look, KeepSeconds), Now, ct);
    }

    public async Task<IReadOnlyList<Look>> ReadAsync(DateOnly day, CancellationToken ct)
    {
        var found = new List<Look>();
        using var pages = container.GetItemQueryIterator<Look>("SELECT VALUE c.look FROM c",
            requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(PartitionOf(day)), MaxItemCount = -1 });
        while (pages.HasMoreResults) found.AddRange(await pages.ReadNextAsync(ct));
        return found;
    }

    public async Task<Look?> LastAsync(CancellationToken ct) => (await Find<LookDocument>(Last, ct))?.Look;
    public async Task<IReadOnlyList<TrackedAirport>?> AirportsAsync(CancellationToken ct) => (await Find<AirportsDocument>(Airports, ct))?.Airports;
    public Task SaveAirportsAsync(IReadOnlyList<TrackedAirport> airports, CancellationToken ct)
        => Write(new AirportsDocument(Airports, Now, airports, KeepSeconds), Now, ct);

    private Task Write<T>(T document, string partition, CancellationToken ct)
        => container.UpsertItemAsync(document, new PartitionKey(partition), new ItemRequestOptions { EnableContentResponseOnWrite = false }, ct);

    private async Task<T?> Find<T>(string id, CancellationToken ct) where T : class
    {
        try { return (await container.ReadItemAsync<T>(id, new PartitionKey(Now), cancellationToken: ct)).Resource; }
        catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound) { return null; }
    }
}

/// <summary>One file per look, to try without Azure.</summary>
public sealed class FolderLookStore(string folder) : ILookStore
{
    private string PathOf(params string[] names) => Path.Combine([folder, "looks", .. names]);

    public async Task SaveAsync(Look look, CancellationToken ct)
    {
        await Write(PathOf($"{look.Utc:yyyy-MM-dd}", $"{look.Utc:HHmmss}.json"), look with { Aircraft = [] }, ct);
        await Write(PathOf("last.json"), look, ct);
    }

    public async Task<IReadOnlyList<Look>> ReadAsync(DateOnly day, CancellationToken ct)
    {
        var found = new List<Look>();
        if (Directory.Exists(PathOf($"{day:yyyy-MM-dd}")))
            foreach (var file in Directory.GetFiles(PathOf($"{day:yyyy-MM-dd}"), "*.json")) found.Add((await Find<Look>(file, ct))!);
        return found;
    }

    public Task<Look?> LastAsync(CancellationToken ct) => Find<Look>(PathOf("last.json"), ct);
    public async Task<IReadOnlyList<TrackedAirport>?> AirportsAsync(CancellationToken ct) => await Find<List<TrackedAirport>>(PathOf("airports.json"), ct);
    public Task SaveAirportsAsync(IReadOnlyList<TrackedAirport> airports, CancellationToken ct) => Write(PathOf("airports.json"), airports, ct);

    private static async Task<T?> Find<T>(string path, CancellationToken ct) where T : class
        => File.Exists(path) ? JsonSerializer.Deserialize<T>(await File.ReadAllBytesAsync(path, ct)) : null;
    private static async Task Write<T>(string path, T value, CancellationToken ct)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await File.WriteAllBytesAsync(path, JsonSerializer.SerializeToUtf8Bytes(value), ct);
    }
}
