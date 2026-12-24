using Microsoft.Azure.Functions.Worker;
using Microsoft.Extensions.Logging;
using Noise2Quite.Api.Services;
using Noise2Quite.Tracks;

namespace Noise2Quite.TrackAgent;

/// <summary>Bound from the "Tracks" section.</summary>
public sealed class TrackAgentOptions
{
    public const string Section = "Tracks";

    public string CosmosEndpoint { get; init; } = "";
    public string Database       { get; init; } = "noise2quite";
    public string Container      { get; init; } = "tracks";
    /// <summary>
    /// Days kept, and looked for at each run: the first run fills them all. One more than the 30
    /// shown, because a Belgian day starts in the UTC day before.
    /// </summary>
    public int    KeepDays       { get; init; } = 31;

    public string Airport        { get; init; } = "EBCI";
    /// <summary>Address of the API, which knows the stations changed online. Empty: those of the shipped file.</summary>
    public string SiteApi        { get; init; } = "";

    public double Lat            { get; init; } = 50.4592;
    public double Lon            { get; init; } = 4.4525;
    public double ElevationM     { get; init; } = 187;
    public double RadiusKm       { get; init; } = 30;
    public double MaxAltitudeFt  { get; init; } = 11_000;
    public double TrackRadiusKm  { get; init; } = 40;
}

public sealed class TrackAgentFunction(
    TrackRecorder recorder, ITrackStore store, TrackAgentOptions options, NoiseRecorder noise, PointsDataService points,
    IHttpClientFactory clients, ILogger<TrackAgentFunction> log)
{
    /// <summary>
    /// The archive of the day before comes out at about 03:30 UTC. The second run catches the late
    /// ones and does nothing otherwise.
    /// </summary>
    [Function("RecordTracks")]
    public async Task RunAsync([TimerTrigger("0 30 4,10 * * *")] TimerInfo timer, CancellationToken ct)
    {
        // A day of flights that fails does not hold back the noise of the others.
        try { await recorder.SaveMissingAsync(store, DateOnly.FromDateTime(DateTime.UtcNow), options.KeepDays, ct); }
        finally { if (!ct.IsCancellationRequested) await SaveNoiseAsync(ct); }
    }

    private async Task SaveNoiseAsync(CancellationToken ct)
    {
        if (options.SiteApi.Length > 0)
        {
            using var http = clients.CreateClient(nameof(SitePoints));
            points.Use(await SitePoints.ReadAsync(http, options.SiteApi, options.Lat, options.Lon, options.TrackRadiusKm, ct));
        }
        else log.LogWarning("[Noise] Tracks:SiteApi is empty: the stations changed online are not known.");
        // A day at the airport starts in the UTC day before.
        await noise.SaveMissingAsync(options.KeepDays - 1, ct);
    }
}
