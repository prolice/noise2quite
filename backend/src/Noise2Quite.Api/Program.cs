using System.Text;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Microsoft.OpenApi.Models;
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
              .AllowAnyMethod()
              .AllowCredentials();
    });
});

// ── Database – SQLite + EF Core ───────────────────────────────────────────────
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection")
                       ?? "Data Source=Data/noise2quite.db";
builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseSqlite(connectionString));

// ── ASP.NET Identity ──────────────────────────────────────────────────────────
builder.Services.AddIdentityCore<AppUser>(options =>
    {
        options.Password.RequireDigit           = true;
        options.Password.RequireLowercase       = true;
        options.Password.RequireUppercase       = true;
        options.Password.RequireNonAlphanumeric = false;
        options.Password.RequiredLength         = 8;
        options.User.RequireUniqueEmail         = true;
        options.Lockout.DefaultLockoutTimeSpan  = TimeSpan.FromMinutes(15);
        options.Lockout.MaxFailedAccessAttempts  = 5;
    })
    .AddEntityFrameworkStores<AppDbContext>()
    .AddSignInManager()
    .AddDefaultTokenProviders();

// ── JWT Settings ──────────────────────────────────────────────────────────────
builder.Services.Configure<JwtSettings>(builder.Configuration.GetSection(JwtSettings.Section));
var jwtSettings = builder.Configuration.GetSection(JwtSettings.Section).Get<JwtSettings>()!;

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
    });

// ── External OAuth providers (optional – configured via appsettings) ──────────
if (!string.IsNullOrEmpty(extAuth.Google.ClientId))
{
    authBuilder.AddGoogle("Google", options =>
    {
        options.ClientId     = extAuth.Google.ClientId;
        options.ClientSecret = extAuth.Google.ClientSecret;
        options.SignInScheme  = IdentityConstants.ExternalScheme;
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
        options.ClientId     = extAuth.Twitter.ClientId;
        options.ClientSecret = extAuth.Twitter.ClientSecret;
        options.SignInScheme  = IdentityConstants.ExternalScheme;
    });
}

// Add external cookie scheme for social login flow
builder.Services.AddAuthentication().AddCookie(IdentityConstants.ExternalScheme);

// ── Authorization policies ────────────────────────────────────────────────────
builder.Services.AddSingleton<IAuthorizationHandler, PermissionAuthorizationHandler>();

builder.Services.AddAuthorizationBuilder()
    .AddPolicy("AuthenticatedUser", p => p.RequireAuthenticatedUser())
    .AddPolicy("AdminPanel", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.ViewAdminPanel"));
    })
    .AddPolicy("ManageRoles", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.ManageRoles"));
    })
    .AddPolicy("ManagePermissions", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.ManagePermissions"));
    })
    .AddPolicy("DebugMode", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.DebugMode"));
    })
    .AddPolicy("SwitchAirport", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.SwitchAirport"));
    })
    .AddPolicy("ManageUsers", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.ManageUsers"));
    })
    .AddPolicy("UploadOverlay", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.UploadOverlay"));
    })
    .AddPolicy("CreateVnp", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.CreateVnp"));
    })
    .AddPolicy("EditVnp", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.EditVnp"));
    })
    .AddPolicy("DeleteVnp", p =>
    {
        p.RequireAuthenticatedUser();
        p.AddRequirements(new PermissionRequirement("Feature.DeleteVnp"));
    });

// ── Identity services ─────────────────────────────────────────────────────────
builder.Services.AddScoped<TokenService>();
builder.Services.AddScoped<PermissionService>();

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
builder.Services.AddSingleton<ITrajectoryStore>(sp =>
    sp.GetRequiredService<TrajectoryStoreService>());

// ── Smoothed traffic sampler ──────────────────────────────────────────────────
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
builder.Services.AddSingleton<OverlayUploadService>();

// ── Footprint profile service ──────────────────────────────────────────────────
builder.Services.AddSingleton<FootprintProfileService>();


var app = builder.Build();

// ─── Database migration (auto-apply on startup for development) ───────────────
using (var scope = app.Services.CreateScope())
{
    var dbContext = scope.ServiceProvider.GetRequiredService<AppDbContext>();
    await dbContext.Database.MigrateAsync();

    // Seed a default admin user if none exists
    var userManager = scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>();
    if (!await dbContext.Users.AnyAsync())
    {
        var admin = new AppUser
        {
            UserName        = "admin",
            Email           = "admin@noise2quite.local",
            DisplayName     = "Administrator",
            AccessLevelId   = 6,  // SuperAdmin
            AccountStatus   = AccountStatus.Active,
            EmailConfirmed  = true,
            IsSystemAccount = true,   // Protected — cannot be deleted
        };
        await userManager.CreateAsync(admin, "Admin123!");
        app.Logger.LogInformation("[Seed] Created default admin user: admin / Admin123!");
    }
    else
    {
        // Ensure existing admin is marked as system account (idempotent)
        var existingAdmin = await dbContext.Users.FirstOrDefaultAsync(u => u.UserName == "admin" && u.AccessLevelId == 6);
        if (existingAdmin != null && !existingAdmin.IsSystemAccount)
        {
            existingAdmin.IsSystemAccount = true;
            await dbContext.SaveChangesAsync();
            app.Logger.LogInformation("[Seed] Marked existing admin user as system account.");
        }
    }
}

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
app.MapAuthEndpoints();       // /api/auth/...
app.MapPointsEndpoints();
app.MapTrafficEndpoints();
app.MapAircraftEndpoints();
app.MapAirportEndpoints();
app.MapUserEndpoints();       // /api/user/...
app.MapAdminEndpoints();      // /api/admin/...
app.MapAcousticEndpoints();
app.MapFlightCacheEndpoints();
app.MapMetarEndpoints();
app.MapTracksEndpoints();
app.MapDebugEndpoints();
app.MapOverlayEndpoints();

app.Run();

