using System.Globalization;
using Azure.Identity;
using Microsoft.Azure.Cosmos;
using Microsoft.Azure.Functions.Worker.Builder;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.TrackAgent;
using Noise2Quite.Tracks;

// Try a day without Azure: dotnet run -- record 2026-12-22 <folder>
if (args is ["record", var date, var folder])
{
    using var logs = LoggerFactory.Create(b => b.AddSimpleConsole(o => { o.SingleLine = true; o.TimestampFormat = "HH:mm:ss "; }));
    using var registry = new AircraftRegistryService(new ResourcePathResolver(Host.CreateApplicationBuilder().Environment), logs.CreateLogger<AircraftRegistryService>());
    var recorder = Recorder(new HttpClient(), logs.CreateLogger("agent"), new TrackAgentOptions(), registry);
    if (await recorder.ReadAsync(DateOnly.ParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture), default) is not { } day) return 1;
    await new FolderTrackStore(folder).SaveAsync(day, default);
    return 0;
}

// Compute the noise of the days in this folder: dotnet run -- noise <folder>
// Do what is asked on the site of a developer (TrackHistory:NoiseFolder): dotnet run -- watch <folder>
// With Tracks__CosmosEndpoint, the flights come from the database (read only) and the noise goes to the folder.
var noiseFolder = args is ["noise" or "watch", var given] ? given : null;

var builder = FunctionsApplication.CreateBuilder(noiseFolder is null ? args : []);
var options = builder.Configuration.GetSection(TrackAgentOptions.Section).Get<TrackAgentOptions>() ?? new();
builder.Services.AddSingleton(options);
builder.Services.AddHttpClient(TrackAgentOptions.Section);
builder.Services.AddSingleton(sp => Recorder(
    sp.GetRequiredService<IHttpClientFactory>().CreateClient(TrackAgentOptions.Section), sp.GetRequiredService<ILogger<TrackRecorder>>(), options, sp.GetRequiredService<AircraftRegistryService>()));
builder.Services.AddSingleton(_ => new CosmosClient(options.CosmosEndpoint, new DefaultAzureCredential(), CosmosTrackStore.ClientOptions)
    .GetContainer(options.Database, options.Container));
builder.Services.AddSingleton(sp => new CosmosTrackStore(sp.GetRequiredService<Container>(), options.KeepDays));
builder.Services.AddSingleton<ITrackStore>(sp => noiseFolder is null ? sp.GetRequiredService<CosmosTrackStore>()
    : new TrialTracks(options.CosmosEndpoint.Length > 0 ? sp.GetRequiredService<CosmosTrackStore>() : null, new FolderTrackStore(noiseFolder)));

// The noise: the same computation as the site
builder.Services.AddHttpClient(nameof(SitePoints), c => c.Timeout = TimeSpan.FromMinutes(2));
builder.Services.AddPastNoise();
// Without the services of the database, which the agent does not have: the site tells it the airports.
builder.Services.AddSingleton(sp => new Airports(sp.GetRequiredService<ILogger<Airports>>(), sp.GetRequiredService<ResourcePathResolver>()));
builder.Services.AddSingleton(sp => new PointsDataService(sp.GetRequiredService<ILogger<PointsDataService>>(),
    sp.GetRequiredService<IOptions<TrafficPollerOptions>>(), sp.GetRequiredService<ResourcePathResolver>(), sp.GetRequiredService<Airports>()));
builder.Services.AddSingleton(sp => new NoiseHistoryService(sp.GetRequiredService<ILogger<NoiseHistoryService>>()));
builder.Services.AddSingleton<ITrackReader>(sp => noiseFolder is null || options.CosmosEndpoint.Length > 0
    ? sp.GetRequiredService<CosmosTrackStore>() : new FolderTrackStore(noiseFolder));
builder.Services.AddSingleton<INoiseDayStore>(sp => noiseFolder is null
    ? new CosmosNoiseStore(sp.GetRequiredService<Container>(), options.KeepDays) : new FolderNoiseStore(noiseFolder));
builder.Services.AddSingleton<NoiseRecorder>();
builder.Services.AddSingleton<IRunStore>(sp =>
{
    if (noiseFolder is not null) return new FolderRunStore(noiseFolder);
    var tracks = sp.GetRequiredService<Container>();
    return new CosmosRunStore(tracks, tracks.Database.GetContainer("requests"), options.Airport);
});
builder.Services.AddSingleton<ILoggerProvider, RunLogProvider>();
builder.Services.AddSingleton<Func<CancellationToken, Task<IReadOnlyList<ActiveAirport>>>>(sp => async ct =>
{
    var airports = sp.GetRequiredService<Airports>();
    if (options.SiteApi.Length > 0)
    {
        using var http = sp.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(SitePoints));
        return await RecordedAirports.ReadAsync(http, options.SiteApi, airports, sp.GetRequiredService<PointsDataService>(), options.TrackRadiusKm, ct);
    }
    sp.GetRequiredService<ILogger<NightRunner>>().LogWarning("[Noise] Tracks:SiteApi is empty: the airports and stations changed online are not known.");
    return [airports.Default];
});
builder.Services.AddSingleton<NightRunner>();

var app = builder.Build();
if (noiseFolder is not null && args[0] == "watch")
{
    var runs = app.Services.GetRequiredService<IRunStore>();
    for (Console.WriteLine("Waiting for requests…"); ; await Task.Delay(1000))
    {
        var known = (await runs.ListAsync(DateTime.MinValue, default)).Select(r => r.Request?.Id).ToHashSet();
        foreach (var request in (await runs.RequestsAsync(default)).Where(r => !known.Contains(r.Id)))
            await app.Services.GetRequiredService<NightRunner>().RunAsync(request, options.KeepDays, default);
    }
}
if (noiseFolder is not null)
{
    var recorded = await app.Services.GetRequiredService<Func<CancellationToken, Task<IReadOnlyList<ActiveAirport>>>>()(default);
    var (watch, today) = (System.Diagnostics.Stopwatch.StartNew(), DateOnly.FromDateTime(DateTime.Now));
    var saved = 0;
    foreach (var airport in recorded)
        using (app.Services.GetRequiredService<Airports>().Use(airport))
            saved += await app.Services.GetRequiredService<NoiseRecorder>().SaveAsync(today.AddDays(1 - options.KeepDays), today.AddDays(-1), false, null, null, default);
    Console.WriteLine($"{saved} days of a station in {watch.Elapsed.TotalSeconds:0} s, {Environment.WorkingSet / 1_000_000} MB");
    return 0;
}
await app.RunAsync();
return 0;

static TrackRecorder Recorder(HttpClient http, ILogger log, TrackAgentOptions o, AircraftRegistryService registry)
{
    http.DefaultRequestHeaders.UserAgent.ParseAdd("track-recorder/1.0");
    return new TrackRecorder(http, log, new TrackedAirport(o.Airport, o.Lat, o.Lon, o.ElevationM), new TrackArea(o.RadiusKm, o.MaxAltitudeFt, o.TrackRadiusKm))
    {
        Registry = icao24 => registry.Lookup(icao24) is { } known ? (known.Typecode, known.Registration) : default,
    };
}

/// <summary>On a PC: the days of the database count as saved, but nothing is ever written there.</summary>
sealed class TrialTracks(ITrackStore? database, FolderTrackStore folder) : ITrackStore
{
    public async Task<bool> HasAsync(string airport, DateOnly day, CancellationToken ct)
        => database is not null && await database.HasAsync(airport, day, ct) || await folder.HasAsync(airport, day, ct);
    public Task SaveAsync(TrackDay day, CancellationToken ct) => folder.SaveAsync(day, ct);
}
