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

    /// <summary>For "record", and the place of the journal. The airports recorded are those chosen on the site.</summary>
    public string Airport        { get; init; } = "EBCI";
    /// <summary>Address of the API, which knows the airports to record and their stations. Empty: the first airport, with its shipped files.</summary>
    public string SiteApi        { get; init; } = "";

    public double Lat            { get; init; } = 50.4592;
    public double Lon            { get; init; } = 4.4525;
    public double ElevationM     { get; init; } = 187;
    public double RadiusKm       { get; init; } = 30;
    public double MaxAltitudeFt  { get; init; } = 11_000;
    public double TrackRadiusKm  { get; init; } = 40;

    /// <summary>
    /// Free key of the API of adsb.lol: with it, a day is read just after it ends instead of when its archive comes out.
    /// Without it, the 500 requests a day of an address are not enough: only the archives are read.
    /// </summary>
    public string AdsbLolKey     { get; init; } = "";
    /// <summary>What this key allows. With 1 000, only the first airport and those around it are followed; each thousand more adds a region.</summary>
    public int AdsbLolDaily      { get; init; } = SkyWatcher.PerCircle;

    public TrackArea Area => new(RadiusKm, MaxAltitudeFt, TrackRadiusKm);
}

public sealed class TrackAgentFunction(NightRunner runner, ILogger<TrackAgentFunction> log)
{
    /// <summary>
    /// The archive of the day before comes out at about 03:30 UTC. The second run catches the late
    /// ones and does nothing otherwise.
    /// </summary>
    [Function("RecordTracks")]
    public Task RunAsync([TimerTrigger("0 30 4,10 * * *")] TimerInfo timer, CancellationToken ct) => RunAsync(ct);

    /// <summary>
    /// The day that has just ended, read with the API (<see cref="QuickTraces"/>). A quarter of an hour later: the
    /// trace of an aircraft in flight lacks its last minutes.
    /// </summary>
    [Function("RecordYesterday")]
    public Task RunYesterdayAsync([TimerTrigger("0 15 0 * * *")] TimerInfo timer, CancellationToken ct) => RunAsync(ct);

    private async Task RunAsync(CancellationToken ct)
    {
        if (!await runner.RunAsync(null, ct)) throw new InvalidOperationException("Some days failed: see the journal of the run.");
    }

    /// <summary>What an administrator asks on the site. A failure is in the journal, and is not tried again by itself.</summary>
    [Function("RunRequests")]
    public async Task RunRequestsAsync(
        [CosmosDBTrigger("noise2quite", "requests", Connection = "Requests", LeaseContainerName = "leases", MaxItemsPerInvocation = 1)]
        IReadOnlyList<CosmosRunStore.RequestDocument> asked, CancellationToken ct)
    {
        foreach (var request in asked.Select(d => d.Request))
        {
            log.LogInformation("[Run] Request {Id}", request.Id);
            await runner.RunAsync(request, ct);
        }
    }
}

/// <summary>Apart from the runs: one of them can last for hours.</summary>
public sealed class LookFunction(SkyWatcher watcher, TrackAgentOptions options, ILogger<LookFunction> log)
{
    /// <summary>Every <see cref="Looks.Every"/>. A look that fails is not made again: the next one sees further back.</summary>
    [Function("LookAtTheSky")]
    public async Task RunAsync([TimerTrigger("0 */5 * * * *")] TimerInfo timer, CancellationToken ct)
    {
        if (options.AdsbLolKey.Length == 0) return;
        try { if (await watcher.LookAsync(ct) is null) log.LogWarning("[Look] Nothing to look at, or no aircraft at all."); }
        catch (Exception ex) when (!ct.IsCancellationRequested) { log.LogWarning("[Look] Failed: {Why}", ex.Message); }
    }
}
