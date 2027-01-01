using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Azure.Cosmos;

namespace Noise2Quite.Tracks;

/// <summary>Sound energy received during one UTC hour, and the seconds with traffic data.</summary>
public sealed record NoiseHourSum(DateTime StartUtc, double Energy, int Seconds);

/// <summary>What is kept for a year of one day of one station.</summary>
/// <param name="Date">Day at the airport, not UTC.</param>
/// <param name="Source">Version of the tracks it was computed from.</param>
public sealed record NoiseDay(DateOnly Date, int Source, IReadOnlyList<NoiseHourSum> Hours, double? Lden_dB, int PassCount);

/// <summary>Part of one kind of aircraft, one airline… in the noise.</summary>
/// <param name="Flights">That started this day.</param>
/// <param name="Passes">Above 45 dB(A), all stations together.</param>
/// <param name="Energy">Sum of 10^(SEL/10) of these passes.</param>
public sealed record NoiseShare(string Name, int Flights, int Passes, double Energy, double? Lmax_dB);
public sealed record NoiseHourLink(int Flights, double Energy);

/// <summary>What links the flights of a day and the noise at the stations.</summary>
/// <param name="Stations">Those whose noise is counted.</param>
/// <param name="Hours">24, in the time of the airport.</param>
public sealed record NoiseDayLinks(
    DateOnly Date, int Source, int Stations, int Flights, IReadOnlyList<NoiseShare> Types, IReadOnlyList<NoiseShare> Airlines,
    IReadOnlyList<NoiseShare> Kinds, IReadOnlyList<NoiseHourLink> Hours);

/// <summary>
/// Noise of the past days, computed each morning. A series is a station at one place, with one
/// cone and one version of the noise model: when any of them changes, another series starts.
/// </summary>
public interface INoiseDayStore
{
    /// <summary>In the order of the dates.</summary>
    Task<IReadOnlyList<NoiseDay>> ReadDaysAsync(string series, DateOnly from, CancellationToken ct);
    /// <summary>Every second of the day. Null when it is not there, or comes from an older version of the tracks.</summary>
    Task<byte[]?> ReadDetailAsync(string series, DateOnly date, CancellationToken ct);
    /// <summary>Replaces the day.</summary>
    Task SaveAsync(string series, NoiseDay day, byte[] detail, CancellationToken ct);
    /// <summary>Makes the seconds of the days since this one stay as long as their tracks, when they would go sooner. How many were changed.</summary>
    Task<int> KeepAsync(string series, DateOnly from, CancellationToken ct) => Task.FromResult(0);
    Task<IReadOnlyList<NoiseDayLinks>> ReadLinksAsync(string airport, DateOnly from, CancellationToken ct);
    Task SaveLinksAsync(string airport, NoiseDayLinks links, CancellationToken ct);
}

/// <summary>
/// In the container of the tracks, whose partitions are named by "day". The days of a series are
/// together, so that a year is one small query; the details, much bigger, are apart and disappear
/// with the tracks.
/// </summary>
public sealed class CosmosNoiseStore(Container container, TimeProvider? time = null) : INoiseDayStore
{
    /// <summary>A year, and some days for the runs that come late.</summary>
    public const int KeepDays = 400;

    public sealed record DayDocument(string Id, string Day, int Source, IReadOnlyList<NoiseHourSum> Hours, double? Lden_dB, int PassCount, int Ttl);
    public sealed record DetailDocument(string Id, string Day, int Source, byte[] Data, int Ttl);

    public static string DaysOf(string series)    => "noise|" + series;
    public static string DetailsOf(string series) => "noise-detail|" + series;

    public async Task<IReadOnlyList<NoiseDay>> ReadDaysAsync(string series, DateOnly from, CancellationToken ct)
    {
        var days = new List<NoiseDay>();
        using var pages = container.GetItemQueryIterator<DayDocument>(
            new QueryDefinition("SELECT * FROM c WHERE c.id >= @from").WithParameter("@from", Id(from)),
            requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(DaysOf(series)), MaxItemCount = -1 });
        while (pages.HasMoreResults)
            days.AddRange((await pages.ReadNextAsync(ct)).Select(d =>
                new NoiseDay(DateOnly.ParseExact(d.Id, "yyyy-MM-dd"), d.Source, d.Hours, d.Lden_dB, d.PassCount)));
        return days.OrderBy(d => d.Date).ToList();
    }

    public async Task<byte[]?> ReadDetailAsync(string series, DateOnly date, CancellationToken ct)
    {
        using var response = await container.ReadItemStreamAsync(Id(date), new PartitionKey(DetailsOf(series)), cancellationToken: ct);
        if (response.StatusCode == HttpStatusCode.NotFound) return null;
        response.EnsureSuccessStatusCode();
        using var saved = await JsonDocument.ParseAsync(response.Content, cancellationToken: ct);
        return saved.RootElement.GetProperty("source").GetInt32() == CosmosTrackStore.Version ? saved.RootElement.GetProperty("data").GetBytesFromBase64() : null;
    }

    public async Task SaveAsync(string series, NoiseDay day, byte[] detail, CancellationToken ct)
    {
        // The day last: it says that both are there.
        await Write(DetailsOf(series), new DetailDocument(Id(day.Date), DetailsOf(series), day.Source, detail, KeptDays.SecondsLeft(day.Date, time)));
        await Write(DaysOf(series), new DayDocument(Id(day.Date), DaysOf(series), day.Source, day.Hours, day.Lden_dB, day.PassCount, SecondsLeft(day.Date, KeepDays)));

        Task Write<T>(string partition, T document) => container.UpsertItemAsync(document, new PartitionKey(partition),
            new ItemRequestOptions { EnableContentResponseOnWrite = false }, ct);
    }

    public sealed record DetailEnd(string Id, int Ttl, [property: JsonPropertyName("_ts")] long WrittenUtc);

    public async Task<int> KeepAsync(string series, DateOnly from, CancellationToken ct)
    {
        var ending = new List<DateOnly>();
        using (var pages = container.GetItemQueryIterator<DetailEnd>(
            new QueryDefinition("SELECT c.id, c.ttl, c._ts FROM c WHERE c.id >= @from").WithParameter("@from", Id(from)),
            requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(DetailsOf(series)), MaxItemCount = -1 }))
            while (pages.HasMoreResults)
                ending.AddRange((await pages.ReadNextAsync(ct)).Select(d => (Date: DateOnly.ParseExact(d.Id, "yyyy-MM-dd"), d.WrittenUtc, d.Ttl))
                    .Where(d => KeptDays.EndsTooSoon(d.Date, d.WrittenUtc, d.Ttl, time)).Select(d => d.Date));
        foreach (var date in ending) await CosmosTrackStore.KeepItemAsync(container, Id(date), DetailsOf(series), KeptDays.SecondsLeft(date, time), ct);
        return ending.Count;
    }

    public sealed record LinksDocument(string Id, string Day, NoiseDayLinks Links, int Ttl);
    private static string LinksOf(string airport) => "links|" + airport;

    public async Task<IReadOnlyList<NoiseDayLinks>> ReadLinksAsync(string airport, DateOnly from, CancellationToken ct)
    {
        var links = new List<NoiseDayLinks>();
        using var pages = container.GetItemQueryIterator<LinksDocument>(
            new QueryDefinition("SELECT * FROM c WHERE c.id >= @from").WithParameter("@from", Id(from)),
            requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(LinksOf(airport)), MaxItemCount = -1 });
        while (pages.HasMoreResults) links.AddRange((await pages.ReadNextAsync(ct)).Select(d => d.Links));
        return links.OrderBy(l => l.Date).ToList();
    }

    public Task SaveLinksAsync(string airport, NoiseDayLinks links, CancellationToken ct)
        => container.UpsertItemAsync(new LinksDocument(Id(links.Date), LinksOf(airport), links, SecondsLeft(links.Date, KeepDays)),
            new PartitionKey(LinksOf(airport)), new ItemRequestOptions { EnableContentResponseOnWrite = false }, ct);

    private static string Id(DateOnly date) => $"{date:yyyy-MM-dd}";

    private int SecondsLeft(DateOnly date, int days) => CosmosTrackStore.SecondsLeft(date, days, time);
}

/// <summary>Two files per day and station, to try without Azure.</summary>
public sealed class FolderNoiseStore(string folder) : INoiseDayStore
{
    private string Of(string series) => Path.Combine(folder, "noise", string.Concat(series.Select(c => char.IsLetterOrDigit(c) || c is '.' or '-' ? c : '_')));

    public async Task<IReadOnlyList<NoiseDay>> ReadDaysAsync(string series, DateOnly from, CancellationToken ct)
    {
        if (!Directory.Exists(Of(series))) return [];
        var days = new List<NoiseDay>();
        foreach (var file in Directory.GetFiles(Of(series), "*.json"))
            days.Add(JsonSerializer.Deserialize<NoiseDay>(await File.ReadAllBytesAsync(file, ct))!);
        return days.Where(d => d.Date >= from).OrderBy(d => d.Date).ToList();
    }

    public async Task<byte[]?> ReadDetailAsync(string series, DateOnly date, CancellationToken ct)
    {
        var days = await ReadDaysAsync(series, date, ct);
        return days.Any(d => d.Date == date && d.Source == CosmosTrackStore.Version)
            ? await File.ReadAllBytesAsync(Path.Combine(Of(series), $"{date:yyyy-MM-dd}.detail"), ct) : null;
    }

    public async Task SaveAsync(string series, NoiseDay day, byte[] detail, CancellationToken ct)
    {
        Directory.CreateDirectory(Of(series));
        await File.WriteAllBytesAsync(Path.Combine(Of(series), $"{day.Date:yyyy-MM-dd}.detail"), detail, ct);
        await File.WriteAllBytesAsync(Path.Combine(Of(series), $"{day.Date:yyyy-MM-dd}.json"), JsonSerializer.SerializeToUtf8Bytes(day), ct);
    }

    public async Task<IReadOnlyList<NoiseDayLinks>> ReadLinksAsync(string airport, DateOnly from, CancellationToken ct)
    {
        var links = new List<NoiseDayLinks>();
        if (Directory.Exists(Of("links-" + airport)))
            foreach (var file in Directory.GetFiles(Of("links-" + airport), "*.json"))
                links.Add(JsonSerializer.Deserialize<NoiseDayLinks>(await File.ReadAllBytesAsync(file, ct))!);
        return links.Where(l => l.Date >= from).OrderBy(l => l.Date).ToList();
    }

    public async Task SaveLinksAsync(string airport, NoiseDayLinks links, CancellationToken ct)
    {
        Directory.CreateDirectory(Of("links-" + airport));
        await File.WriteAllBytesAsync(Path.Combine(Of("links-" + airport), $"{links.Date:yyyy-MM-dd}.json"), JsonSerializer.SerializeToUtf8Bytes(links), ct);
    }
}
