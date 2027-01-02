using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Azure.Cosmos;

namespace Noise2Quite.Tracks;

/// <summary>
/// One partition per airport and UTC day: one document per passage, and one named "day" with the
/// weather and the hours received. That one is written last: without it the day is not complete.
/// Every document has its own date of deletion, counted from the day of the flights.
/// </summary>
public sealed class CosmosTrackStore(Container container, TimeProvider? time = null) : ITrackStore, ITrackReader
{
    private const string DayId = "day";
    /// <summary>Raised when the days already saved must be read again from the archives.</summary>
    public const int Version = 2;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static CosmosClientOptions ClientOptions => new()
    {
        ConnectionMode = ConnectionMode.Gateway,
        UseSystemTextJsonSerializerWithOptions = Json,
        // A day costs more than the free 1,000 units per second: wait instead of failing.
        MaxRetryAttemptsOnRateLimitedRequests = 50,
        MaxRetryWaitTimeOnRateLimitedRequests = TimeSpan.FromMinutes(2),
    };

    public sealed record TrackDocument(
        string Id, string Day, string Icao24, string? Callsign, string? AircraftType, string? Registration, TrackKind Kind,
        long StartUtc, long EndUtc, int MinHeightM, int PointCount, byte[] Points, int Ttl, bool Rebuilt = false, byte[]? Air = null);

    public sealed record DayDocument(
        string Id, string Day, int Version, string Source, int TrackCount, IReadOnlyList<long> Starts,
        IReadOnlyList<int> Snapshots, IReadOnlyList<WeatherReport> Weather, int Ttl, int Missing = 0, int? Rebuilt = null);

    public static string PartitionOf(string airport, DateOnly day) => $"{airport}_{day:yyyy-MM-dd}";

    public async Task<bool> HasAsync(string airport, DateOnly day, CancellationToken ct)
        => await ReadDayAsync(airport, day, ct) is not null;

    public async Task<TrackDaySummary?> ReadSummaryAsync(string airport, DateOnly day, CancellationToken ct)
        => await ReadDayAsync(airport, day, ct) is { } d ? new TrackDaySummary(day, d.Starts, d.Snapshots, d.Weather, d.Missing, d.Rebuilt) : null;

    public async Task<TrackDay?> ReadAsync(string airport, DateOnly day, CancellationToken ct)
    {
        var partition = PartitionOf(airport, day);
        if (await ReadDayAsync(airport, day, ct) is not { } d) return null;

        var tracks = new List<FlightTrack>();
        using var pages = container.GetItemQueryIterator<TrackDocument>(
            new QueryDefinition("SELECT * FROM c WHERE c.id != @day").WithParameter("@day", DayId),
            requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(partition), MaxItemCount = -1 });
        while (pages.HasMoreResults)
            tracks.AddRange((await pages.ReadNextAsync(ct)).Select(t => new FlightTrack
            {
                Airport = airport, Icao24 = t.Icao24, Callsign = t.Callsign, AircraftType = t.AircraftType, Registration = t.Registration,
                Kind = t.Kind, StartUtc = t.StartUtc, EndUtc = t.EndUtc, MinHeightM = t.MinHeightM, PointCount = t.PointCount, Points = t.Points, Air = t.Air, Rebuilt = t.Rebuilt,
            }));
        return new TrackDay(airport, day, d.Source, d.Snapshots, d.Weather, tracks.OrderBy(t => t.StartUtc).ToList(), d.Missing, d.Rebuilt);
    }

    private async Task<DayDocument?> ReadDayAsync(string airport, DateOnly day, CancellationToken ct)
    {
        using var response = await container.ReadItemStreamAsync(DayId, new PartitionKey(PartitionOf(airport, day)), cancellationToken: ct);
        if (response.StatusCode == HttpStatusCode.NotFound) return null;
        response.EnsureSuccessStatusCode();
        using var saved = await JsonDocument.ParseAsync(response.Content, cancellationToken: ct);
        return saved.RootElement.TryGetProperty("version", out var version) && version.GetInt32() >= Version
            ? saved.RootElement.Deserialize<DayDocument>(Json) : null;
    }

    public async Task<bool> KeepAsync(string airport, DateOnly day, CancellationToken ct)
    {
        var partition = PartitionOf(airport, day);
        using (var response = await container.ReadItemStreamAsync(DayId, new PartitionKey(partition), cancellationToken: ct))
        {
            if (response.StatusCode == HttpStatusCode.NotFound) return false;
            response.EnsureSuccessStatusCode();
            using var saved = await JsonDocument.ParseAsync(response.Content, cancellationToken: ct);
            if (!KeptDays.EndsTooSoon(day, saved.RootElement.GetProperty("_ts").GetInt64(), saved.RootElement.GetProperty("ttl").GetInt32(), time)) return false;
        }
        var ids = new List<string>();
        using (var pages = container.GetItemQueryIterator<string>(new QueryDefinition("SELECT VALUE c.id FROM c"),
            requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(partition), MaxItemCount = -1 }))
            while (pages.HasMoreResults) ids.AddRange(await pages.ReadNextAsync(ct));
        // The day last: cut before the end, it is done again at the next run.
        foreach (var id in ids.Where(id => id != DayId).Append(DayId)) await KeepItemAsync(container, id, partition, SecondsToKeep(day), ct);
        return true;
    }

    /// <summary>Changes nothing but the time that is left, which starts again now.</summary>
    internal static async Task KeepItemAsync(Container container, string id, string partition, int seconds, CancellationToken ct)
    {
        using var response = await container.PatchItemStreamAsync(id, new PartitionKey(partition), [PatchOperation.Set("/ttl", seconds)], cancellationToken: ct);
        if (response.StatusCode != HttpStatusCode.NotFound) response.EnsureSuccessStatusCode();
    }

    public async Task SaveAsync(TrackDay day, CancellationToken ct)
    {
        var partition = PartitionOf(day.Airport, day.Day);
        var ttl       = SecondsToKeep(day.Day);
        foreach (var t in day.Tracks)
            await Write(new TrackDocument($"{t.StartUtc}_{t.Icao24}", partition, t.Icao24, t.Callsign, t.AircraftType, t.Registration,
                t.Kind, t.StartUtc, t.EndUtc, t.MinHeightM, t.PointCount, t.Points, ttl, t.Rebuilt, t.Air));
        // Saved again with another rule, a passage can start elsewhere and get another name: the one of before must go,
        // or the day would hold the flight twice.
        var kept = day.Tracks.Select(t => $"{t.StartUtc}_{t.Icao24}").Append(DayId).ToHashSet();
        var old  = new List<string>();
        using (var pages = container.GetItemQueryIterator<string>(new QueryDefinition("SELECT VALUE c.id FROM c"),
            requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(partition), MaxItemCount = -1 }))
            while (pages.HasMoreResults) old.AddRange((await pages.ReadNextAsync(ct)).Where(id => !kept.Contains(id)));
        foreach (var id in old)
            using (await container.DeleteItemStreamAsync(id, new PartitionKey(partition), cancellationToken: ct)) { }

        await Write(new DayDocument(DayId, partition, Version, day.Source, day.Tracks.Count,
            day.Tracks.Select(t => t.StartUtc).ToList(), day.Snapshots, day.Weather, ttl, day.Missing, day.Rebuilt));

        Task Write<T>(T document) => container.UpsertItemAsync(document, new PartitionKey(partition),
            new ItemRequestOptions { EnableContentResponseOnWrite = false }, ct);
    }

    /// <summary>Counted from the day of the flights, whenever it is saved.</summary>
    public int SecondsToKeep(DateOnly day) => KeptDays.SecondsLeft(day, time);

    internal static int SecondsLeft(DateOnly day, int keepDays, TimeProvider? time)
    {
        return KeptDays.Seconds(day.AddDays(keepDays + 1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc), time);
    }
}
