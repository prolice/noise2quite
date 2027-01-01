using System.Security.Claims;
using Noise2Quite.Tracks;
using Microsoft.Extensions.Options;
using Microsoft.Azure.Cosmos;
using Azure.Identity;
using Azure.Storage.Blobs;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Microsoft.OpenApi;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Endpoints;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Models.Auth;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

var builder = WebApplication.CreateBuilder(args);

// Load OpenSky credentials from a dedicated settings file (excluded from source control)
builder.Configuration.AddJsonFile("appsettings.OpenSky.json", optional: true, reloadOnChange: false);

// ─── Services ─────────────────────────────────────────────────────────────────

builder.Services.AddEndpointsApiExplorer();

// Checks the annotations of the request bodies before the handlers run.
builder.Services.AddValidation();

// No route needs more, except the upload of a map layer, which says so itself.
builder.WebHost.ConfigureKestrel(k => { k.Limits.MaxRequestBodySize = 1024 * 1024; k.AddServerHeader = false; });

// Every refusal and failure in the same format, without the details of an exception.
// The trace id finds a failure in the logs. A refusal has none: two refusals of a login must be the same.
builder.Services.AddProblemDetails(o => o.CustomizeProblemDetails = c =>
{
    if (c.ProblemDetails.Status < 500) c.ProblemDetails.Extensions.Remove("traceId");
});

// ── Global JSON serialiser options ────────────────────────────────────────────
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

    c.AddSecurityDefinition("Bearer", new OpenApiSecurityScheme
    {
        Name         = "Authorization",
        Type         = SecuritySchemeType.Http,
        Scheme       = "bearer",
        BearerFormat = "JWT",
        In           = ParameterLocation.Header,
        Description  =
            "Enter a valid JWT Bearer token.\n\n" +
            "Example: eyJ0eXAiOiJKV1Qi..."
    });

    c.AddSecurityRequirement(doc => new OpenApiSecurityRequirement
    {
        [new OpenApiSecuritySchemeReference("Bearer", doc)] = []
    });

    c.OperationFilter<OverlayUploadOperationFilter>();
});

// CORS – allow the Angular dev server and production SWA origin
var allowedOrigins = builder.Configuration
    .GetSection("Cors:AllowedOrigins")
    .Get<string[]>() ?? [];

builder.Services.AddCors(options =>
{
    options.AddPolicy(CorsPolicy.Name, policy =>
    {
        // No AllowCredentials() — auth uses Bearer tokens, never cookies. Allowing
        // credentials with WithOrigins is a strict CORS contract we don't need.
        policy.WithOrigins(allowedOrigins)
              .AllowAnyHeader()
              .AllowAnyMethod();
    });
});

// ── Rate limiting, per client address ───────────────────────────────────────
builder.Services.AddClientRateLimits(builder.Configuration);

// ── Database – SQLite + EF Core ───────────────────────────────────────────────
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection")
                       ?? "Data Source=Data/noise2quite.db";
builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseSqlite(connectionString));

// A copy of it every day, once infra/main.bicep has made the container
if (builder.Configuration[AccountsBackupService.ContainerUrlKey] is { Length: > 0 } backups)
{
    builder.Services.AddSingleton<IBackupStore>(_ => new BlobBackupStore(
        new BlobContainerClient(new Uri(backups), new ManagedIdentityCredential(ManagedIdentityId.SystemAssigned))));
    builder.Services.AddHostedService(sp => new AccountsBackupService(
        sp.GetRequiredService<IBackupStore>(), connectionString, sp.GetRequiredService<ILogger<AccountsBackupService>>()));
}

// ── ASP.NET Identity ──────────────────────────────────────────────────────────
builder.Services.AddIdentityCore<AppUser>(options =>
    {
        // Length, not a mix of signs; see PasswordRules.
        options.Password.RequireDigit           = false;
        options.Password.RequireLowercase       = false;
        options.Password.RequireUppercase       = false;
        options.Password.RequireNonAlphanumeric = false;
        options.Password.RequiredLength         = PasswordRules.MinLength;
        options.User.RequireUniqueEmail         = true;
    })
    .AddEntityFrameworkStores<AppDbContext>()
    .AddPasswordValidator<PasswordRules>()
    .AddSignInManager()
    .AddDefaultTokenProviders();

// ── JWT Settings ──────────────────────────────────────────────────────────────
builder.Services.Configure<JwtSettings>(builder.Configuration.GetSection(JwtSettings.Section));
var jwtSettings = builder.Configuration.GetSection(JwtSettings.Section).Get<JwtSettings>()!;

// Refuse to boot with the public placeholder secret. The repository ships with
// a "CHANGE_ME_…" default in appsettings.json; if it ever reaches production we
// would be signing every JWT with a value anyone on the internet can read.
// Override via the JWT__SECRETKEY environment variable in non-dev environments.
const string PlaceholderJwtSecret =
    "CHANGE_ME_TO_A_LONG_RANDOM_SECRET_KEY_AT_LEAST_32_CHARS!!";
if (!builder.Environment.IsDevelopment() &&
    (string.IsNullOrWhiteSpace(jwtSettings.SecretKey)
     || jwtSettings.SecretKey == PlaceholderJwtSecret
     || jwtSettings.SecretKey.Length < 32))
{
    throw new InvalidOperationException(
        "Jwt:SecretKey is missing, too short, or still set to the public placeholder. " +
        "Set the JWT__SECRETKEY environment variable to a 32+ char random secret before starting the API.");
}

// ── External Auth Settings ────────────────────────────────────────────────────
builder.Services.Configure<ExternalAuthSettings>(builder.Configuration.GetSection(ExternalAuthSettings.Section));
var extAuth = builder.Configuration.GetSection(ExternalAuthSettings.Section).Get<ExternalAuthSettings>() ?? new();

// ── Authentication – JWT Bearer (self-issued) + external OAuth schemes ────────
var authBuilder = builder.Services
    .AddAuthentication(options =>
    {
        options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
        options.DefaultChallengeScheme    = JwtBearerDefaults.AuthenticationScheme;
    })
    .AddJwtBearer(options =>
    {
        options.RequireHttpsMetadata = !builder.Environment.IsDevelopment();
        options.SaveToken            = true;
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer           = true,
            ValidIssuer              = jwtSettings.Issuer,
            ValidateAudience         = true,
            ValidAudience            = jwtSettings.Audience,
            ValidateLifetime         = true,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey         = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwtSettings.SecretKey)),
            ClockSkew                = TimeSpan.FromSeconds(30),
        };
        options.Events = new JwtBearerEvents
        {
            OnTokenValidated = c => c.HttpContext.RequestServices.GetRequiredService<SessionCheck>().ValidateAsync(c),
        };
    });

// ── External OAuth providers (optional – configured via appsettings) ──────────
if (!string.IsNullOrEmpty(extAuth.Google.ClientId))
{
    authBuilder.AddGoogle("Google", options =>
    {
        options.ClientId     = extAuth.Google.ClientId;
        options.ClientSecret = extAuth.Google.ClientSecret;
        options.SignInScheme  = IdentityConstants.ExternalScheme;
        options.ClaimActions.MapJsonKey(AuthEndpoints.EmailVerifiedClaim, "email_verified");
    });
}

if (!string.IsNullOrEmpty(extAuth.Facebook.ClientId))
{
    authBuilder.AddFacebook("Facebook", options =>
    {
        options.AppId     = extAuth.Facebook.ClientId;
        options.AppSecret = extAuth.Facebook.ClientSecret;
        options.SignInScheme = IdentityConstants.ExternalScheme;
        options.Fields.Add("email");
        options.Fields.Add("name");
    });
}

if (!string.IsNullOrEmpty(extAuth.Twitter.ClientId))
{
    authBuilder.AddTwitter("Twitter", options =>
    {
        // An account needs an address, which X gives only when asked.
        options.Scope.Add("users.email");
        options.UserFields.Add("confirmed_email");
        options.ClaimActions.MapJsonSubKey(ClaimTypes.Email, "data", "confirmed_email");
        options.ClientId     = extAuth.Twitter.ClientId;
        options.ClientSecret = extAuth.Twitter.ClientSecret;
        options.SignInScheme  = IdentityConstants.ExternalScheme;
    });
}

// Add external cookie scheme for social login flow
builder.Services.AddAuthentication().AddCookie(IdentityConstants.ExternalScheme);

// ── Authorization policies ────────────────────────────────────────────────────
builder.Services.AddSingleton<IAuthorizationHandler, PermissionAuthorizationHandler>();

// Single source of truth for policy → permission code mapping.
// Permission codes live in Permissions.*, policy names in Policies.*.
var policyMap = new (string Policy, string Permission)[]
{
    (Policies.AdminPanel,        PermissionCodes.ViewAdminPanel),
    (Policies.ManageRoles,       PermissionCodes.ManageRoles),
    (Policies.ManagePermissions, PermissionCodes.ManagePermissions),
    (Policies.DebugMode,         PermissionCodes.DebugMode),
    (Policies.SwitchAirport,     PermissionCodes.SwitchAirport),
    (Policies.ManageUsers,       PermissionCodes.ManageUsers),
    (Policies.UploadOverlay,     PermissionCodes.UploadOverlay),
    (Policies.ViewVnp,           PermissionCodes.ViewVnp),
    (Policies.CreateVnp,         PermissionCodes.CreateVnp),
    (Policies.EditVnp,           PermissionCodes.EditVnp),
    (Policies.DeleteVnp,         PermissionCodes.DeleteVnp),
    (Policies.ManagePublicVnp,   PermissionCodes.ManagePublicVnp),
    (Policies.IdentifyAircraft,  PermissionCodes.IdentifyAircraft),
    (Policies.ViewNoiseForecast, PermissionCodes.ViewNoiseForecast),
};

var authBuilderPolicies = builder.Services.AddAuthorizationBuilder()
    .AddPolicy(Policies.AuthenticatedUser, p => p.RequireAuthenticatedUser())
    // A route that declares nothing needs a login; public ones say AllowAnonymous.
    .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build());

foreach (var (policy, permission) in policyMap)
{
    authBuilderPolicies = authBuilderPolicies.AddPolicy(policy, p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement(permission));
    });
}

// ── Identity services ─────────────────────────────────────────────────────────
builder.Services.AddScoped<TokenService>();
builder.Services.AddMemoryCache();
builder.Services.AddSingleton<SessionCheck>();
builder.Services.AddSingleton(_ => new SignInThrottle(TimeProvider.System));
builder.Services.AddHostedService<SessionCleanupService>();
builder.Services.AddScoped<PermissionService>();
builder.Services.AddScoped<AirportProceduresService>();
builder.Services.AddScoped<RouteProofService>();
builder.Services.Configure<Noise2Quite.Api.Corridors.CorridorSettings>(builder.Configuration.GetSection(Noise2Quite.Api.Corridors.CorridorSettings.Section));
builder.Services.AddSingleton<Noise2Quite.Api.Corridors.LandReturnRules>();
builder.Services.AddScoped<Noise2Quite.Api.Corridors.RouteCheckService>();
builder.Services.AddSingleton<Noise2Quite.Api.Corridors.RouteCheckDailyState>();
builder.Services.AddScoped<Noise2Quite.Api.Corridors.RouteCheckArchive>();
builder.Services.AddHostedService<Noise2Quite.Api.Corridors.RouteCheckDailyService>();
builder.Services.AddScoped<SettingStore>();
builder.Services.AddScoped<PlaceService>();
builder.Services.AddSingleton<Noise2Quite.Api.Forecast.ForecastState>();
builder.Services.AddSingleton<Noise2Quite.Api.Forecast.TafClient>();
builder.Services.AddScoped<Noise2Quite.Api.Forecast.ForecastArchive>();
builder.Services.AddHostedService<Noise2Quite.Api.Forecast.ForecastDailyService>();
builder.Services.AddScoped<MeasureStore>();
builder.Services.AddScoped<AdminGuard>();
builder.Services.AddScoped<AccountRemoval>();
builder.Services.AddScoped<TwoFactor>();
builder.Services.Configure<TwoFactorSettings>(builder.Configuration.GetSection(TwoFactorSettings.Section));
builder.Services.Configure<EmailSettings>(builder.Configuration.GetSection(EmailSettings.Section));
builder.Services.Configure<DataProtectionTokenProviderOptions>(o => o.TokenLifespan = PasswordResetMailer.LinkLifetime);
builder.Services.AddSingleton<PasswordResetMailer>();

// Points data – loaded once from JSON resource file at startup

// Health checks
builder.Services.AddHealthChecks()
    .AddCheck<ResourcesHealthCheck>("resources");

// Points data – loaded once from JSON resource file at startup
builder.Services.AddSingleton<PointsDataService>();

// Airport database – parses airports.dat once at startup

// Airport switch service – manages the active airport and VNP reload at runtime

// Noise certification database – loaded once from noise_raw.csv at startup

// Aircraft card: registry, certified levels and route
builder.Services.AddSingleton<AircraftEnrichmentService>();

// Noise history: the last 24 h in memory, and everything in Table Storage when it is configured
builder.Services.Configure<NoiseArchiveOptions>(builder.Configuration.GetSection(NoiseArchiveOptions.Section));
builder.Services.AddSingleton<NoiseIndicatorService>();
var noiseArchived = builder.Configuration.GetSection(NoiseArchiveOptions.Section).Get<NoiseArchiveOptions>()?.Enabled ?? false;
builder.Services.AddSingleton(sp =>
    new NoiseHistoryService(sp.GetRequiredService<ILogger<NoiseHistoryService>>(), noiseArchived));
if (noiseArchived)
{
    builder.Services.AddSingleton<INoiseArchive, TableNoiseArchive>();
    builder.Services.AddHostedService<NoiseArchiveService>();
}

// Virtual noise computer – energetic aggregation per point

// Aircraft states between two OpenSky samples, takeoff rolls included
builder.Services.AddSingleton<NoiseTrafficSampler>();

// Noise of every second, computed once per OpenSky poll
builder.Services.AddSingleton<LiveNoiseService>();

// OpenSky flight-route lookup (flights/aircraft endpoint, 5-min cache)
builder.Services.AddSingleton<OpenSkyFlightInfoService>();

// Routes: usual one of the callsign when the track agrees, otherwise OpenSky
builder.Services.AddSingleton<RouteTableService>();
builder.Services.AddSingleton<FlightRouteService>();

// ── Aircraft registry ─────────────────────────────────────────────────────────

// ── Outlier filter ────────────────────────────────────────────────────────────
builder.Services.Configure<OutlierFilterOptions>(
    builder.Configuration.GetSection(OutlierFilterOptions.Section));
builder.Services.AddSingleton<OutlierFilterService>();

// ── Path smoother (Gaussian) ───────────────────────────────────────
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
builder.Services.AddSingleton<ITrajectoryStore>(sp =>
    sp.GetRequiredService<TrajectoryStoreService>());

// ── Smoothed traffic sampler ──────────────────────────────────────────────────
builder.Services.AddSingleton<SmoothedTrafficSamplerService>();

// ── Trajectory interpolation (Catmull-Rom, 4-second steps) ───────────────────

// ── Tier 1 interpolated cache (4 s steps, refreshed after every poll) ───
builder.Services.AddSingleton<Tier1InterpolatedCacheService>();

// ── Tier 2 smooth cache (freeze-window cache, source of truth for viewport) ──
builder.Services.AddSingleton<Tier2SmoothCacheService>();

// Rebuilds the tracks and the noise after every poll
builder.Services.AddSingleton<LiveSnapshotService>();

// OpenSky – credentials bound from appsettings.OpenSky.json
builder.Services.Configure<OpenSkyOptions>(
    builder.Configuration.GetSection(OpenSkyOptions.Section));

// Traffic poller – bounding box + interval from appsettings.json
builder.Services.Configure<TrafficPollerOptions>(
    builder.Configuration.GetSection(TrafficPollerOptions.Section));

builder.Services.AddHttpClient(nameof(OpenSkyService), c =>
{
    c.Timeout = TimeSpan.FromSeconds(15);
});
builder.Services.AddSingleton<OpenSkyService>();

// adsb.lol – takes over when OpenSky does not answer
builder.Services.Configure<AdsbLolOptions>(
    builder.Configuration.GetSection(AdsbLolOptions.Section));
builder.Services.AddHttpClient(nameof(AdsbLolService), c =>
{
    c.Timeout = TimeSpan.FromSeconds(10);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Noise2Quite/1.0");
});
builder.Services.AddSingleton<AdsbLolService>();
builder.Services.AddSingleton<LearnedAircraftStore>();
builder.Services.AddSingleton<AircraftTypeFinder>();

// Past days, saved by Noise2Quite.TrackAgent
builder.Services.Configure<TrackHistoryOptions>(builder.Configuration.GetSection(TrackHistoryOptions.Section));
builder.Services.AddSingleton<ITrackReader>(sp =>
{
    var o = sp.GetRequiredService<IOptions<TrackHistoryOptions>>().Value;
    // Not enabled: the routes answer 503
    return o.Folder.Length > 0 || !o.Enabled ? new FolderTrackStore(o.Folder) : new CosmosTrackStore(HistoryContainer(o), keepDays: 0);
});
builder.Services.AddSingleton<INoiseDayStore>(sp =>
{
    var o = sp.GetRequiredService<IOptions<TrackHistoryOptions>>().Value;
    var folder = o.NoiseFolder.Length > 0 ? o.NoiseFolder : o.Folder;
    return folder.Length > 0 || !o.Enabled ? new FolderNoiseStore(folder) : new CosmosNoiseStore(HistoryContainer(o), keepDetailDays: 0);
});
builder.Services.AddSingleton<IRunStore>(sp =>
{
    var o = sp.GetRequiredService<IOptions<TrackHistoryOptions>>().Value;
    var folder = o.NoiseFolder.Length > 0 ? o.NoiseFolder : o.Folder;
    if (folder.Length > 0 || !o.Enabled) return new FolderRunStore(folder);
    var tracks = HistoryContainer(o);
    return new CosmosRunStore(tracks, tracks.Database.GetContainer("requests"), "EBCI");
});
builder.Services.AddSingleton<NightConsoleService>();
builder.Services.AddSingleton<AirportReportService>();
Container HistoryContainer(TrackHistoryOptions o)
{
    var client = CosmosTrackStore.ClientOptions;
    (client.MaxRetryAttemptsOnRateLimitedRequests, client.MaxRetryWaitTimeOnRateLimitedRequests) = (9, TimeSpan.FromSeconds(15));
    var identity = new DefaultAzureCredential(new DefaultAzureCredentialOptions
    {
        TenantId = o.TenantId,
        // On a developer's computer the search for a managed identity can wait for minutes.
        ExcludeManagedIdentityCredential = builder.Environment.IsDevelopment(),
    });
    return new CosmosClient(o.CosmosEndpoint, identity, client).GetContainer(o.Database, o.Container);
}
builder.Services.AddPastNoise();
builder.Services.AddSingleton<AirportView>();

// Runways and stands of an airport being added, read in OpenStreetMap
foreach (var name in new[] { nameof(AirportSurvey), AirportSurvey.CoastClient })
    builder.Services.AddHttpClient(name, c =>
    {
        c.Timeout = TimeSpan.FromSeconds(28);   // the browser waits 30 s
        c.DefaultRequestHeaders.UserAgent.ParseAdd("airport-ground-map/1.0");
    });
builder.Services.AddSingleton<AirportSurvey>();
// A day of tracks is several MB of JSON. The answers hold no secret, so that compressing them is safe with HTTPS.
builder.Services.AddResponseCompression(o => o.EnableForHttps = true);
builder.Services.AddSingleton<TrafficSourceService>();

// Height of the ground of the stations
builder.Services.AddHttpClient(nameof(GroundElevationService), c =>
{
    c.Timeout = TimeSpan.FromSeconds(6);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("ground-elevation/1.0");
});
builder.Services.AddSingleton<GroundElevationService>();
builder.Services.AddHostedService<GroundFillService>();

// Named HttpClient for Planespotters photo proxy
// ToS requires a descriptive User-Agent that identifies the app and includes a contact.
// Generic library strings and fake browser UAs are blocked with 403.
builder.Services.AddHttpClient(nameof(PlanespottersService), c =>
{
    c.Timeout = TimeSpan.FromSeconds(10);
    c.DefaultRequestHeaders.UserAgent.ParseAdd(
        "Noise2Quite/1.0 (+mailto:user@example.com)");
});
builder.Services.AddSingleton<PlanespottersService>();

// Named HttpClient for flagcdn.com flag image proxy
builder.Services.AddHttpClient(nameof(CountryFlagService), c =>
{
    c.Timeout = TimeSpan.FromSeconds(10);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Noise2Quite/1.0");
});
builder.Services.AddSingleton<CountryFlagService>();

// Traffic time-shift buffer – stores the last 2 minutes of snapshots
builder.Services.AddSingleton<TrafficBufferService>();

// Background poller – fetches OpenSky every 15 s and feeds the buffer.
// Live:Enabled = false: past flights only, nothing is asked to the live traffic sources.
if (builder.Configuration.GetValue("Live:Enabled", true))
    builder.Services.AddHostedService<TrafficPollerService>();

// METAR – fetches weather from aviationweather.gov every 15 min
builder.Services.Configure<MetarOptions>(
    builder.Configuration.GetSection(MetarOptions.Section));
builder.Services.AddHttpClient(nameof(MetarService), c =>
{
    c.Timeout = TimeSpan.FromSeconds(15);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Noise2Quite/1.0");
});
builder.Services.AddHostedService(sp => sp.GetRequiredService<MetarService>());

// ── Overlay uploads service ───────────────────────────────────────────────────
builder.Services.AddSingleton<OverlayUploadService>();

// ── Footprint profile service ──────────────────────────────────────────────────
builder.Services.AddSingleton<FootprintProfileService>();


var app = builder.Build();

DatabaseFile.Prepare(connectionString, app.Logger);

// ─── Database migration ───────────────────────────────────────────────────────
// Auto-apply is convenient in development but unsafe in production: a bad
// migration brings the App Service down before the request pipeline starts,
// with no opportunity to roll back. In Production the operator must run
// `dotnet ef database update` (or an equivalent CI/CD job) and ONLY then
// release the new code. On App Service there is one instance and nobody can reach
// the file from outside: infra/main.bicep turns it on. Override with MIGRATE_ON_STARTUP=true / =false to force.
var migrateOnStartupConfig = builder.Configuration["MIGRATE_ON_STARTUP"];
var migrateOnStartup = migrateOnStartupConfig is null
    ? app.Environment.IsDevelopment()
    : bool.TryParse(migrateOnStartupConfig, out var parsed) && parsed;

using (var scope = app.Services.CreateScope())
{
    var dbContext = scope.ServiceProvider.GetRequiredService<AppDbContext>();

    if (migrateOnStartup)
    {
        app.Logger.LogInformation("[Startup] Applying EF Core migrations (MIGRATE_ON_STARTUP=true).");
        await dbContext.Database.MigrateAsync();
    }
    else
    {
        var pending = (await dbContext.Database.GetPendingMigrationsAsync()).ToList();
        if (pending.Count > 0)
        {
            app.Logger.LogError(
                "[Startup] ABORTING — {Count} pending migration(s) detected but MIGRATE_ON_STARTUP is false. " +
                "Run `dotnet ef database update` against this database before redeploying. Pending: {Pending}",
                pending.Count, string.Join(", ", pending));
            throw new InvalidOperationException(
                $"Cannot start with {pending.Count} pending migration(s). Run `dotnet ef database update` first.");
        }
        app.Logger.LogInformation("[Startup] Database schema is up to date.");
    }

    await AdminSeeder.EnsureAdminAsync(
        dbContext,
        scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>(),
        app.Configuration, app.Environment.IsDevelopment(), app.Logger);
    await scope.ServiceProvider.GetRequiredService<TwoFactor>().ResetFromSettingsAsync(
        app.Configuration[$"{TwoFactorSettings.Section}:{nameof(TwoFactorSettings.ResetFor)}"],
        scope.ServiceProvider.GetRequiredService<TokenService>(), app.Services.GetRequiredService<ILoggerFactory>().CreateLogger(AdminGuard.AuditCategory));
}
app.Services.GetRequiredService<Airports>().Reload();
app.Services.GetRequiredService<PointsDataService>().Reload();

// What adsb.lol told about the aircraft missing from the registry, before the first poll.
await app.Services.GetRequiredService<LearnedAircraftStore>().LoadAsync(DateTime.UtcNow);

// ─── Middleware pipeline ───────────────────────────────────────────────────────

// First: everything after it needs the address and the scheme of the real client.
ReverseProxySettings.Use(app);
app.UseSecurityHeaders();
app.UseExceptionHandler(new ExceptionHandlerOptions
{
    // A request that cannot be read is the fault of its sender.
    StatusCodeSelector = ex => ex is BadHttpRequestException bad ? bad.StatusCode : StatusCodes.Status500InternalServerError,
});
app.UseStatusCodePages();

if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI(c => c.SwaggerEndpoint("/swagger/v1/swagger.json", "Noise2Quite API v1"));
}

app.UseHttpsRedirection();
app.UseCors(CorsPolicy.Name);

// Rate limiter sits AFTER CORS (so 429 responses include CORS headers) and
// BEFORE Authentication (so unauthenticated floods are throttled cheaply).
app.UseRateLimiter();

// Before authorization: files are no endpoint, so the fallback policy would refuse them.
// ─── Static image assets ───────────────────────────────────────────────────────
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

app.UseWhen(c => c.Request.Path.StartsWithSegments("/api/history") || c.Request.Path.Value!.EndsWith("/history"), history => history.UseResponseCompression());

// Authentication & Authorization must come AFTER CORS and BEFORE endpoint mapping
app.UseAuthentication();
app.UseAuthorization();
app.UseAirportOfRequest();

// ─── Endpoints ────────────────────────────────────────────────────────────────

app.MapHealthChecks("/health", AppVersion.HealthOptions).AllowAnonymous().DisableRateLimiting();
app.MapAuthEndpoints();       // /api/auth/...
app.MapPointsEndpoints();
app.MapTrafficEndpoints();
app.MapLiveEndpoints();
app.MapAircraftEndpoints();
app.MapAirportEndpoints();
app.MapUserEndpoints();       // /api/user/...
app.MapAdminEndpoints();
app.MapMeasureEndpoints();    // /api/measures (collectors), /api/admin/measures
app.MapStationEndpoints();    // /api/admin/stations
app.MapAirportSheetEndpoints();   // /api/admin/airports
app.MapRouteCheckEndpoints(); // /api/history/route-check
app.MapRouteProofEndpoints(); // /api/user/route-proof, /api/admin/route-documents
app.MapNightEndpoints();      // /api/admin/...
app.MapAcousticEndpoints();
app.MapMetarEndpoints();
app.MapTracksEndpoints();
app.MapHistoryEndpoints();
app.MapPlaceEndpoints();      // /api/history/place
app.MapForecastEndpoints();   // /api/forecast
app.MapFeatureSettingEndpoints();   // /api/admin/forecast, /api/admin/which-aircraft
app.MapDebugEndpoints();
app.MapOverlayEndpoints();

app.Run();

