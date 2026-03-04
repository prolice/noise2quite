using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.OpenApi.Models;
using Noise2Quite.Api.Endpoints;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

var builder = WebApplication.CreateBuilder(args);

// Load OpenSky credentials from a dedicated settings file (excluded from source control)
builder.Configuration.AddJsonFile("appsettings.OpenSky.json", optional: true, reloadOnChange: false);

// ─── Services ─────────────────────────────────────────────────────────────────

builder.Services.AddEndpointsApiExplorer();

// ── Global JSON serialiser options ────────────────────────────────────────────
// AllowNamedFloatingPointLiterals: prevents a 500 crash when a double field
// happens to be NaN or ±Infinity (e.g. acoustic model edge cases).
// These are sanitised at source, but this setting is a belt-and-suspenders guard.
builder.Services.ConfigureHttpJsonOptions(o =>
{
    o.SerializerOptions.NumberHandling =
        System.Text.Json.Serialization.JsonNumberHandling.AllowNamedFloatingPointLiterals;
    o.SerializerOptions.Converters.Add(new JsonStringEnumConverter());
    o.SerializerOptions.PropertyNamingPolicy =
        System.Text.Json.JsonNamingPolicy.CamelCase;
});
builder.Services.AddSwaggerGen(c =>
{
    c.SwaggerDoc("v1", new()
    {
        Title       = "Noise2Quite API",
        Version     = "v1",
        Description = "Geo-enabled backend API for the Noise2Quite application."
    });

    // ── Bearer security definition ────────────────────────────────────────────
    // Adds the "Authorize" button to Swagger UI so protected endpoints
    // can be tested with a real Entra External ID token.
    c.AddSecurityDefinition("Bearer", new OpenApiSecurityScheme
    {
        Name         = "Authorization",
        Type         = SecuritySchemeType.Http,
        Scheme       = "bearer",
        BearerFormat = "JWT",
        In           = ParameterLocation.Header,
        Description  =
            "Enter a valid JWT Bearer token obtained from Microsoft Entra External ID.\n\n" +
            "Example: eyJ0eXAiOiJKV1Qi..."
    });

    c.AddSecurityRequirement(new OpenApiSecurityRequirement
    {
        {
            new OpenApiSecurityScheme
            {
                Reference = new OpenApiReference
                {
                    Type = ReferenceType.SecurityScheme,
                    Id   = "Bearer"
                }
            },
            []
        }
    });
});

// Serialize enums as strings and use camelCase
builder.Services.ConfigureHttpJsonOptions(opts =>
{
    opts.SerializerOptions.Converters.Add(new JsonStringEnumConverter());
});

// CORS – allow the Angular dev server and production SWA origin
var allowedOrigins = builder.Configuration
    .GetSection("Cors:AllowedOrigins")
    .Get<string[]>() ?? [];

builder.Services.AddCors(options =>
{
    options.AddPolicy(CorsPolicy.Name, policy =>
    {
        policy.WithOrigins(allowedOrigins)
              .AllowAnyHeader()
              .AllowAnyMethod();
    });
});

// ── Authentication – Microsoft Entra External ID (JWT Bearer) ─────────────────
var entraAuthority = builder.Configuration["EntraId:Authority"]!;
var entraAudience  = builder.Configuration["EntraId:Audience"]!;

builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.Authority            = entraAuthority;
        options.Audience             = entraAudience;
        options.RequireHttpsMetadata = true;

        options.TokenValidationParameters = new()
        {
            ValidateIssuer           = true,
            ValidateAudience         = true,
            ValidateLifetime         = true,
            ValidateIssuerSigningKey = true,
            ClockSkew                = TimeSpan.FromSeconds(30),
        };

        options.Events = new JwtBearerEvents
        {
            OnAuthenticationFailed = ctx =>
            {
                var log = ctx.HttpContext.RequestServices
                    .GetRequiredService<ILogger<Program>>();
                log.LogWarning("[Auth] Token validation failed: {Msg}",
                    ctx.Exception.Message);
                return Task.CompletedTask;
            },
        };
    });

// ── Authorization policies ────────────────────────────────────────────────────
// "AuthenticatedUser"  – any valid Entra token (used by /api/user/profile)
// "PremiumUser"        – placeholder for future role-based gating
builder.Services.AddAuthorizationBuilder()
    .AddPolicy("AuthenticatedUser", p => p.RequireAuthenticatedUser())
    .AddPolicy("PremiumUser",       p => p.RequireAuthenticatedUser()
                                          .RequireClaim("extension_IsPremium", "true"));

// Points data – loaded once from JSON resource file at startup
builder.Services.AddSingleton<ResourcePathResolver>();

// Health checks
builder.Services.AddHealthChecks()
    .AddCheck<ResourcesHealthCheck>("resources");

// Points data – loaded once from JSON resource file at startup
builder.Services.AddSingleton<PointsDataService>();

// Airport database – parses airports.dat once at startup
builder.Services.AddSingleton<AirportsDatService>();

// Airport switch service – manages the active airport and VNP reload at runtime
builder.Services.AddSingleton<AirportSwitchService>();

// Noise certification database – loaded once from noise_raw.csv at startup
builder.Services.AddSingleton<NoiseDataService>();

// Wikidata aircraft type database – fetched lazily on first request and cached
builder.Services.AddHttpClient<WikidataAircraftService>(c =>
{
    c.Timeout = TimeSpan.FromSeconds(30);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Noise2Quite/1.0 (https://github.com/noise2quite)");
});
builder.Services.AddSingleton<WikidataAircraftService>();

// Aircraft enrichment – ties Wikidata metadata to the noise CSV
builder.Services.AddSingleton<AircraftEnrichmentService>();

// planes.dat – canonical aircraft type name lookup (used before noise DB search)
builder.Services.AddSingleton<PlanesDatService>();

// Virtual noise point 24h history store
builder.Services.AddSingleton<NoiseHistoryService>();

// Virtual noise computer – energetic aggregation per point on every traffic snapshot
builder.Services.AddSingleton<VirtualNoiseComputerService>();

// 1-second noise ticker – dead-reckons aircraft positions and recomputes Lp every second
builder.Services.AddHostedService<NoiseTickerService>();

// OpenSky flight-route lookup (flights/aircraft endpoint, 5-min cache)
builder.Services.AddHttpClient<OpenSkyFlightInfoService>(c =>
{
    c.Timeout = TimeSpan.FromSeconds(20);
});
builder.Services.AddSingleton<OpenSkyFlightInfoService>();

// ── Aircraft CSV metadata (replaces OpenSkyMetadataService) ──────────────────
// Loads split part files (part_001.csv … part_NNN.csv, ≤20 MB each) at startup.
// POST /api/aircraft/db/upload accepts a fresh full CSV, splits it, and hot-reloads.
builder.Services.AddSingleton<AircraftCsvMetadataService>();

// Allow large file uploads for the aircraft DB endpoint (up to 200 MB raw body)
builder.Services.Configure<Microsoft.AspNetCore.Http.Features.FormOptions>(o =>
{
    o.MultipartBodyLengthLimit = 200L * 1024 * 1024; // 200 MB
});
builder.WebHost.ConfigureKestrel(k =>
{
    k.Limits.MaxRequestBodySize = 200L * 1024 * 1024; // 200 MB
});

// ── Outlier filter ────────────────────────────────────────────────────────────
builder.Services.Configure<OutlierFilterOptions>(
    builder.Configuration.GetSection(OutlierFilterOptions.Section));
builder.Services.AddSingleton<OutlierFilterService>();

// ── Path smoother (Gaussian + Chaikin) ───────────────────────────────────────
builder.Services.AddSingleton<PathSmootherService>();

// ── Trajectory store ──────────────────────────────────────────────────────────
builder.Services.Configure<TrajectoryStoreOptions>(
    builder.Configuration.GetSection(TrajectoryStoreOptions.Section));

// Track diagnostics ring-buffer (must be registered BEFORE TrajectoryStoreService)
builder.Services.AddSingleton<TrackDiagnosticsService>();

// Points provenance service — records per-call pipeline traces for divergence analysis
builder.Services.AddSingleton<PointsProvenanceService>();

// Traffic revision counter — incremented on each snapshot ingest so frontends
// can detect when smoothed tracks are stale and need to be reloaded.
builder.Services.AddSingleton<TrafficRevisionService>();

builder.Services.AddSingleton<TrajectoryStoreService>();
// Also expose as ITrajectoryStore so SmoothedTrafficSamplerService can be resolved
// without coupling it to the concrete sealed class (enables unit testing with a fake).
builder.Services.AddSingleton<ITrajectoryStore>(sp =>
    sp.GetRequiredService<TrajectoryStoreService>());

// ── Smoothed traffic sampler ──────────────────────────────────────────────────
// Provides /api/traffic/smooth and /api/traffic/delayed/smooth by sampling
// the in-process smoothed track store — no redundant HTTP calls.

// RawPresenceService gates the sampler: only ICAOs visible in the latest raw
// OpenSky poll are returned from the smoothed endpoints.
builder.Services.AddSingleton<RawPresenceService>();
builder.Services.AddSingleton<IRawPresenceService>(sp =>
    sp.GetRequiredService<RawPresenceService>());
builder.Services.AddSingleton<SmoothedTrafficSamplerService>();

// ── Trajectory interpolation (Catmull-Rom, 4-second steps) ───────────────────
builder.Services.AddSingleton<TrajectoryInterpolationService>();

// ── Tier 1 interpolated cache (4 s steps, refreshed after every 15 s poll) ───
builder.Services.AddSingleton<Tier1InterpolatedCacheService>();

// ── Tier 2 smooth cache (freeze-window cache, source of truth for viewport) ──
builder.Services.AddSingleton<Tier2SmoothCacheService>();

// OpenSky – credentials bound from appsettings.OpenSky.json
builder.Services.Configure<OpenSkyOptions>(
    builder.Configuration.GetSection(OpenSkyOptions.Section));

// Traffic poller – bounding box + interval from appsettings.json
builder.Services.Configure<TrafficPollerOptions>(
    builder.Configuration.GetSection(TrafficPollerOptions.Section));

// Named HttpClient for OpenSky with a sensible timeout
// OpenSkyService is a singleton so it shares rate-limit/poll-stats state across the app.
// We register a named HttpClient and let OpenSkyService resolve it via IHttpClientFactory.
builder.Services.AddHttpClient("OpenSkyService", c =>
{
    c.Timeout = TimeSpan.FromSeconds(15);
});
builder.Services.AddSingleton<OpenSkyService>();

// Named HttpClient for Planespotters photo proxy
builder.Services.AddHttpClient<PlanespottersService>(c =>
{
    c.Timeout = TimeSpan.FromSeconds(10);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Noise2Quite/1.0");
});

// Named HttpClient for flagcdn.com flag image proxy
builder.Services.AddHttpClient<CountryFlagService>(c =>
{
    c.Timeout = TimeSpan.FromSeconds(10);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Noise2Quite/1.0");
});

// Traffic time-shift buffer – stores the last 2 minutes of snapshots
builder.Services.AddSingleton<TrafficBufferService>();

// Background poller – fetches OpenSky every 15 s and feeds the buffer
builder.Services.AddHostedService<TrafficPollerService>();

// METAR – fetches weather from aviationweather.gov every 15 min
builder.Services.Configure<MetarOptions>(
    builder.Configuration.GetSection(MetarOptions.Section));
builder.Services.AddHttpClient<MetarService>(c =>
{
    c.Timeout = TimeSpan.FromSeconds(15);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Noise2Quite/1.0");
});
builder.Services.AddSingleton<MetarService>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<MetarService>());

// ── Overlay uploads service ───────────────────────────────────────────────────
// Stores files in <ContentRoot>/Data/OverlaysUploads/ and an uploads.json index.
builder.Services.AddSingleton<OverlayUploadService>();

// ── Footprint profile service ──────────────────────────────────────────────────
// Computes and caches polar noise footprint profiles (40/50/60/70 dB isolines).
builder.Services.AddSingleton<FootprintProfileService>();


var app = builder.Build();

// ─── Middleware pipeline ───────────────────────────────────────────────────────

if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI(c => c.SwaggerEndpoint("/swagger/v1/swagger.json", "Noise2Quite API v1"));
}

app.UseHttpsRedirection();
app.UseCors(CorsPolicy.Name);

// Authentication & Authorization must come AFTER CORS and BEFORE endpoint mapping
app.UseAuthentication();
app.UseAuthorization();

// ─── Static image assets ───────────────────────────────────────────────────────
// Serves branding images under /api/resources/images/<file>.
//
// Route convention: /api/resources/images/*
//   • Matches the /api/* route that Azure Static Web Apps forwards to the backend.
//   • This guarantees images load correctly in production (SWA only proxies /api/*).
//   • In development the Angular proxy also forwards /api/* to :5000.
//   • Cache-Control: public, max-age=86400 (1 day) – safe; filenames are stable.
{
    var imagesPhysicalPath = app.Services
        .GetRequiredService<ResourcePathResolver>()
        .ImagesDir;

    if (Directory.Exists(imagesPhysicalPath))
    {
        app.UseStaticFiles(new StaticFileOptions
        {
            FileProvider = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(imagesPhysicalPath),
            RequestPath  = "/api/resources/images",
            OnPrepareResponse = ctx =>
            {
                ctx.Context.Response.Headers.CacheControl =
                    "public, max-age=86400, immutable";
            },
        });
        app.Logger.LogInformation(
            "[Images] Serving static images from {Path} at /api/resources/images", imagesPhysicalPath);
    }
    else
    {
        app.Logger.LogWarning(
            "[Images] Static images folder not found: {Path}. " +
            "Logo and splash assets will not be served.", imagesPhysicalPath);
    }
}

// ─── Endpoints ────────────────────────────────────────────────────────────────

app.MapHealthChecks("/health");
app.MapPointsEndpoints();
app.MapTrafficEndpoints();
app.MapAircraftEndpoints();
app.MapAirportEndpoints();
app.MapUserEndpoints();
app.MapAcousticEndpoints();
app.MapFlightCacheEndpoints();
app.MapMetarEndpoints();
app.MapTracksEndpoints();
app.MapDebugEndpoints();   // dev-only: /api/debug/...
app.MapOverlayEndpoints(); // /api/overlays/...

app.Run();

