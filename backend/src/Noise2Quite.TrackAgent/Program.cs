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
    var recorder = Recorder(new HttpClient(), logs.CreateLogger("agent"), new TrackAgentOptions());
    if (await recorder.ReadAsync(DateOnly.ParseExact(date, "yyyy-MM-dd", CultureInfo.InvariantCulture), default) is not { } day) return 1;
    await new FolderTrackStore(folder).SaveAsync(day, default);
    return 0;
}

// Compute the noise of the days in this folder: dotnet run -- noise <folder>
// With Tracks__CosmosEndpoint, the flights come from the database (read only) and the noise goes to the folder.
var noiseFolder = args is ["noise", var given] ? given : null;

var builder = FunctionsApplication.CreateBuilder(noiseFolder is null ? args : []);
var options = builder.Configuration.GetSection(TrackAgentOptions.Section).Get<TrackAgentOptions>() ?? new();
builder.Services.AddSingleton(options);
builder.Services.AddHttpClient(TrackAgentOptions.Section);
builder.Services.AddSingleton(sp => Recorder(
    sp.GetRequiredService<IHttpClientFactory>().CreateClient(TrackAgentOptions.Section), sp.GetRequiredService<ILogger<TrackRecorder>>(), options));
builder.Services.AddSingleton(_ => new CosmosClient(options.CosmosEndpoint, new DefaultAzureCredential(), CosmosTrackStore.ClientOptions)
    .GetContainer(options.Database, options.Container));
builder.Services.AddSingleton(sp => new CosmosTrackStore(sp.GetRequiredService<Container>(), options.KeepDays));
builder.Services.AddSingleton<ITrackStore>(sp => sp.GetRequiredService<CosmosTrackStore>());

// The noise: the same computation as the site
builder.Services.AddHttpClient(nameof(SitePoints), c => c.Timeout = TimeSpan.FromMinutes(2));
builder.Services.AddPastNoise();
builder.Services.AddSingleton(sp => new PointsDataService(sp.GetRequiredService<ILogger<PointsDataService>>(),
    sp.GetRequiredService<IOptions<TrafficPollerOptions>>(), sp.GetRequiredService<ResourcePathResolver>()));
builder.Services.AddSingleton(sp => new NoiseHistoryService(sp.GetRequiredService<ILogger<NoiseHistoryService>>()));
builder.Services.AddSingleton<ITrackReader>(sp => noiseFolder is null || options.CosmosEndpoint.Length > 0
    ? sp.GetRequiredService<CosmosTrackStore>() : new FolderTrackStore(noiseFolder));
builder.Services.AddSingleton<INoiseDayStore>(sp => noiseFolder is null
    ? new CosmosNoiseStore(sp.GetRequiredService<Container>(), options.KeepDays) : new FolderNoiseStore(noiseFolder));
builder.Services.AddSingleton<NoiseRecorder>();

var app = builder.Build();
if (noiseFolder is not null)
{
    if (options.SiteApi.Length > 0)
        app.Services.GetRequiredService<PointsDataService>().Use(await SitePoints.ReadAsync(new HttpClient { Timeout = TimeSpan.FromMinutes(2) },
            options.SiteApi, options.Lat, options.Lon, options.TrackRadiusKm, default));
    var watch = System.Diagnostics.Stopwatch.StartNew();
    var saved = await app.Services.GetRequiredService<NoiseRecorder>().SaveMissingAsync(options.KeepDays - 1, default);
    Console.WriteLine($"{saved} days of a station in {watch.Elapsed.TotalSeconds:0} s, {Environment.WorkingSet / 1_000_000} MB");
    return 0;
}
await app.RunAsync();
return 0;

static TrackRecorder Recorder(HttpClient http, ILogger log, TrackAgentOptions o)
{
    http.DefaultRequestHeaders.UserAgent.ParseAdd("track-recorder/1.0");
    return new TrackRecorder(http, log, new TrackedAirport(o.Airport, o.Lat, o.Lon, o.ElevationM), new TrackArea(o.RadiusKm, o.MaxAltitudeFt, o.TrackRadiusKm));
}
