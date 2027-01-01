namespace Noise2Quite.Tracks;

/// <param name="ElevationM">Above sea level.</param>
public sealed record TrackedAirport(string Icao, double Lat, double Lon, double ElevationM);

/// <summary>A METAR as sent by the airport.</summary>
public sealed record WeatherReport(DateTime Utc, string Metar);

/// <summary>Everything kept of one UTC day near one airport.</summary>
/// <param name="Snapshots">Snapshots received in each hour. None is a gap, not an empty sky.</param>
/// <param name="Missing">Aircraft that came near, but without a trace in the archive nor enough positions to rebuild one.</param>
/// <param name="Rebuilt">Passages made from the snapshots. Null for the days saved before the agent did it: their <paramref name="Missing"/> also counts aircraft that stayed outside the area.</param>
public sealed record TrackDay(
    string Airport, DateOnly Day, string Source, IReadOnlyList<int> Snapshots,
    IReadOnlyList<WeatherReport> Weather, IReadOnlyList<FlightTrack> Tracks, int Missing = 0, int? Rebuilt = null);

/// <summary>What is known of a UTC day without reading its tracks.</summary>
/// <param name="Starts">When each passage starts (Unix seconds).</param>
public sealed record TrackDaySummary(
    DateOnly Day, IReadOnlyList<long> Starts, IReadOnlyList<int> Snapshots, IReadOnlyList<WeatherReport> Weather, int Missing = 0, int? Rebuilt = null);

public interface ITrackReader
{
    /// <summary>Null when the day is not saved, or not completely.</summary>
    Task<TrackDaySummary?> ReadSummaryAsync(string airport, DateOnly day, CancellationToken ct);
    /// <summary>Null when the day is not saved, or not completely.</summary>
    Task<TrackDay?> ReadAsync(string airport, DateOnly day, CancellationToken ct);
}

public interface ITrackStore
{
    Task<bool> HasAsync(string airport, DateOnly day, CancellationToken ct);
    /// <summary>A day is there only once it is complete. Saving it again replaces it.</summary>
    Task SaveAsync(TrackDay day, CancellationToken ct);
    /// <summary>Makes a saved day stay as long as <see cref="KeptDays"/> says, when it would go sooner. True when it was changed.</summary>
    Task<bool> KeepAsync(string airport, DateOnly day, CancellationToken ct) => Task.FromResult(false);
}
