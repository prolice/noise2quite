using System.Text.Json;

namespace Noise2Quite.Tracks;

/// <summary>One JSON file per day, to try the agent without Azure.</summary>
public sealed class FolderTrackStore(string folder) : ITrackStore, ITrackReader
{
    public string PathOf(string airport, DateOnly day) => Path.Combine(folder, $"{airport}_{day:yyyy-MM-dd}.json");

    public Task<bool> HasAsync(string airport, DateOnly day, CancellationToken ct) => Task.FromResult(File.Exists(PathOf(airport, day)));

    public async Task<TrackDay?> ReadAsync(string airport, DateOnly day, CancellationToken ct)
    {
        if (!File.Exists(PathOf(airport, day))) return null;
        await using var file = File.OpenRead(PathOf(airport, day));
        return await JsonSerializer.DeserializeAsync<TrackDay>(file, cancellationToken: ct);
    }

    public async Task<TrackDaySummary?> ReadSummaryAsync(string airport, DateOnly day, CancellationToken ct)
        => await ReadAsync(airport, day, ct) is { } d
            ? new TrackDaySummary(day, d.Tracks.Select(t => t.StartUtc).ToList(), d.Snapshots, d.Weather, d.Missing, d.Rebuilt) : null;

    public async Task SaveAsync(TrackDay day, CancellationToken ct)
    {
        Directory.CreateDirectory(folder);
        var path = PathOf(day.Airport, day.Day);
        await File.WriteAllBytesAsync(path + ".part", JsonSerializer.SerializeToUtf8Bytes(day), ct);
        File.Move(path + ".part", path, overwrite: true);
    }
}
