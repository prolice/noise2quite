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
}

public sealed class TrackAgentFunction(NightRunner runner, TrackAgentOptions options, ILogger<TrackAgentFunction> log)
{
    /// <summary>
    /// The archive of the day before comes out at about 03:30 UTC. The second run catches the late
    /// ones and does nothing otherwise.
    /// </summary>
    [Function("RecordTracks")]
    public async Task RunAsync([TimerTrigger("0 30 4,10 * * *")] TimerInfo timer, CancellationToken ct)
    {
        if (!await runner.RunAsync(null, options.KeepDays, ct)) throw new InvalidOperationException("Some days failed: see the journal of the run.");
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
            await runner.RunAsync(request, options.KeepDays, ct);
        }
    }
}
