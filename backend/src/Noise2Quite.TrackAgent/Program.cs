using System.Globalization;
using Azure.Identity;
using Microsoft.Azure.Cosmos;
using Microsoft.Azure.Functions.Worker.Builder;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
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

var builder = FunctionsApplication.CreateBuilder(args);
var options = builder.Configuration.GetSection(TrackAgentOptions.Section).Get<TrackAgentOptions>() ?? new();
builder.Services.AddSingleton(options);
builder.Services.AddHttpClient(TrackAgentOptions.Section);
builder.Services.AddSingleton(sp => Recorder(
    sp.GetRequiredService<IHttpClientFactory>().CreateClient(TrackAgentOptions.Section), sp.GetRequiredService<ILogger<TrackRecorder>>(), options));
builder.Services.AddSingleton<ITrackStore>(_ => new CosmosTrackStore(
    new CosmosClient(options.CosmosEndpoint, new DefaultAzureCredential(), CosmosTrackStore.ClientOptions)
        .GetContainer(options.Database, options.Container), options.KeepDays));
await builder.Build().RunAsync();
return 0;

static TrackRecorder Recorder(HttpClient http, ILogger log, TrackAgentOptions o)
{
    http.DefaultRequestHeaders.UserAgent.ParseAdd("track-recorder/1.0");
    return new TrackRecorder(http, log, new TrackedAirport(o.Airport, o.Lat, o.Lon, o.ElevationM), new TrackArea(o.RadiusKm, o.MaxAltitudeFt, o.TrackRadiusKm));
}
