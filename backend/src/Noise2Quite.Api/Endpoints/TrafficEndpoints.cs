using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Registers all /api/traffic routes.
/// The backend acts as an authenticated proxy to the OpenSky Network API,
/// keeping credentials server-side and away from the browser.
/// </summary>
public static class TrafficEndpoints
{
    public static IEndpointRouteBuilder MapTrafficEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/traffic")
                       .WithTags("Traffic");

        // GET /api/traffic?lamin=&lomin=&lamax=&lomax=
        group.MapGet("/", GetTraffic)
             .WithName("GetTraffic")
             .WithSummary("Returns live aircraft states for the given bounding box (proxied from OpenSky).");

        // GET /api/traffic/delayed  (kept as-is for backward compatibility)
        group.MapGet("/delayed", GetTrafficDelayed)
             .WithName("GetTrafficDelayed")
             .WithSummary("Returns aircraft states with a configurable delay (default 60 s) from the in-memory buffer.");

        // GET /api/traffic/smooth
        group.MapGet("/smooth", GetTrafficSmooth)
             .WithName("GetTrafficSmooth")
             .WithSummary(
                 "Returns a current-time traffic snapshot whose positions are derived from " +
                 "the Gaussian smoothed track — same quality as /api/tracks/{icao}/interpolated/smooth. " +
                 "Aircraft without a usable smoothed track are omitted. " +
                 "Add ?trail=true to include a short trailing polyline per aircraft.");

        // GET /api/traffic/delayed/smooth
        group.MapGet("/delayed/smooth", GetTrafficDelayedSmooth)
             .WithName("GetTrafficDelayedSmooth")
             .WithSummary(
                 "Returns a delayed traffic snapshot whose positions are derived from " +
                 "the Gaussian smoothed track — same delay semantics as /api/traffic/delayed " +
                 "but with high-quality smoothed coordinates. " +
                 "Add ?trail=true to include a short trailing polyline per aircraft.");

        // GET /api/traffic/stats
        group.MapGet("/stats", GetTrafficStats)
             .WithName("GetTrafficStats")
             .WithSummary("Returns OpenSky rate-limit state, poll counters, and trajectory cache size.");

        // GET /api/traffic/{icao24}/footprint-profile
        group.MapGet("/{icao24}/footprint-profile", GetFootprintProfile)
             .WithName("GetFootprintProfile")
             .WithSummary(
                 "Returns the precomputed polar noise footprint profile for a selected aircraft. " +
                 "The profile is cached by altitude bucket (±300 ft) and weather snapshot. " +
                 "The frontend translates/rotates the polar isolines on each animation tick.");

        // GET /api/traffic/revision
        group.MapGet("/revision", (
            [FromServices] TrafficRevisionService rev) =>
        {
            return Results.Ok(new
            {
                revision     = rev.Revision,
                updatedAtUtc = rev.UpdatedAtUtc,
            });
        })
        .WithName("GetTrafficRevision")
        .WithSummary("Returns the current traffic revision number and the UTC time of the last snapshot ingest.");

        // GET /api/traffic/level
        group.MapGet("/level", ([FromServices] TrajectoryStoreService store) =>
                Results.Ok(new TrackLevelDto(store.Level)))
             .WithName("GetTrackLevel")
             .WithSummary("Highest trajectory level used by the map and every noise figure.");

        // PUT /api/traffic/level: shared by all visitors and by the noise history.
        group.MapPut("/level", (
                [FromBody]     TrackLevelDto          req,
                [FromServices] TrajectoryStoreService store,
                [FromServices] LiveSnapshotService    live) =>
             {
                 if (!Enum.IsDefined(req.Level)) return Results.BadRequest("Unknown level.");
                 store.Level = req.Level;
                 live.Refresh();
                 return Results.Ok(new TrackLevelDto(store.Level));
             })
             .WithName("SetTrackLevel")
             .WithSummary("Moves the map and every noise figure to a level: SmoothedInterpolated, Interpolated or Raw.")
             .RequireAuthorization("AdminPanel");

        // GET /api/traffic/window/view
        group.MapGet("/window/view", GetWindowView)
             .WithName("GetWindowView")
             .WithSummary(
                 "Returns the aircraft to show with their track around the display time. " +
                 "Computed once per poll, the same for every visitor.");

        return app;
    }

    // ─── Handlers ─────────────────────────────────────────────────────────────

    private static async Task<IResult> GetTraffic(
        double            lamin,
        double            lomin,
        double            lamax,
        double            lomax,
        OpenSkyService    svc,
        CancellationToken ct)
    {
        var result = await svc.GetStatesAsync(lamin, lomin, lamax, lomax, ct);

        return result is not null
            ? Results.Ok(result)
            : Results.Problem(
                title:      "OpenSky unavailable",
                detail:     "Could not retrieve traffic data from OpenSky Network.",
                statusCode: 502);
    }

    private static IResult GetTrafficDelayed(
        [FromServices] TrafficBufferService           buffer,
        [FromServices] IOptions<TrafficPollerOptions> opts)
    {
        var delay    = opts.Value.DisplayDelay;
        var utcNow   = DateTime.UtcNow;
        var snapshot = buffer.GetSnapshotForDelayedView(utcNow, delay);

        if (snapshot is null)
            return Results.NoContent();   // 204 – buffer not yet warm

        var response = new DelayedTrafficResponse(
            CapturedAtUtc: snapshot.CapturedAtUtc,
            DelaySeconds:  (utcNow - snapshot.CapturedAtUtc).TotalSeconds,
            Aircraft:      snapshot.Aircraft);

        return Results.Ok(response);
    }

    /// <summary>GET /api/traffic/smooth — current-time smoothed snapshot.</summary>
    private static IResult GetTrafficSmooth(
        [FromServices] SmoothedTrafficSamplerService sampler,
        bool trail = false)
    {
        var snapshotTime = DateTime.UtcNow;
        var aircraft     = sampler.GetSmoothedSnapshot(snapshotTime, includeTrail: trail);

        if (aircraft.Count == 0)
            return Results.NoContent();   // 204 – store not yet warm

        var snapshotTrunc = snapshotTime.AddTicks(-(snapshotTime.Ticks % TimeSpan.TicksPerSecond));
        var response = new SmoothedTrafficResponse(
            SnapshotUtc:   new DateTimeOffset(DateTime.SpecifyKind(snapshotTrunc, DateTimeKind.Utc), TimeSpan.Zero),
            IsDelayed:     false,
            DelaySeconds:  0,
            AircraftCount: aircraft.Count,
            Aircraft:      aircraft);

        return Results.Ok(response);
    }

    /// <summary>GET /api/traffic/delayed/smooth — delayed smoothed snapshot.</summary>
    private static IResult GetTrafficDelayedSmooth(
        [FromServices] SmoothedTrafficSamplerService  sampler,
        [FromServices] IOptions<TrafficPollerOptions> opts,
        bool trail = false)
    {
        var delaySeconds = (int)opts.Value.DisplayDelay.TotalSeconds;
        var aircraft     = sampler.GetDelayedSmoothedSnapshot(delaySeconds, includeTrail: trail);

        if (aircraft.Count == 0)
            return Results.NoContent();   // 204 – store not yet warm

        var snapshotTime  = DateTime.UtcNow.AddSeconds(-delaySeconds);
        var snapshotTrunc = snapshotTime.AddTicks(-(snapshotTime.Ticks % TimeSpan.TicksPerSecond));
        var response = new SmoothedTrafficResponse(
            SnapshotUtc:   new DateTimeOffset(DateTime.SpecifyKind(snapshotTrunc, DateTimeKind.Utc), TimeSpan.Zero),
            IsDelayed:     true,
            DelaySeconds:  delaySeconds,
            AircraftCount: aircraft.Count,
            Aircraft:      aircraft);

        return Results.Ok(response);
    }

    private static IResult GetTrafficStats(
        [FromServices] OpenSkyService          openSky,
        [FromServices] TrajectoryStoreService  trajectoryStore,
        [FromServices] TrafficBufferService    buffer)
    {
        var isLimited  = openSky.IsRateLimited;
        var retryUntil = openSky.RateLimitRetryAfterUtc;
        var lastPoll   = openSky.LastPoll;

        var allTracks  = trajectoryStore.GetAll();
        var trackedAc  = allTracks.Count;
        var totalPts   = allTracks.Values.Sum(t => { lock (t) { return t.Points.Count; } });

        var stats = new
        {
            rateLimitRemaining       = openSky.RateLimitRemaining,
            isRateLimited            = isLimited,
            rateLimitRetryAfterUtc   = isLimited ? retryUntil.UtcDateTime : (DateTime?)null,
            retryAfterSeconds        = isLimited
                ? (int)Math.Ceiling((retryUntil - DateTimeOffset.UtcNow).TotalSeconds)
                : 0,
            lastPollUtc              = openSky.LastPollUtc,
            lastAircraftCount        = openSky.LastAircraftCount,
            totalPollCount           = openSky.TotalPollCount,
            lastPoll = lastPoll is null ? null : new
            {
                pollUtc               = lastPoll.PollUtc,
                rawAircraftCount      = lastPoll.RawAircraftCount,
                validAirborneCount    = lastPoll.ValidAirborneCount,
                outlierCount          = lastPoll.OutlierCount,
                onGroundCount         = lastPoll.RawAircraftCount
                                        - (lastPoll.ValidAirborneCount < 0 ? 0 : lastPoll.ValidAirborneCount)
                                        - (lastPoll.OutlierCount       < 0 ? 0 : lastPoll.OutlierCount),
                rateLimitAtPoll       = lastPoll.RateLimitRemaining,
                bbox = new
                {
                    lamin = lastPoll.Lamin,
                    lomin = lastPoll.Lomin,
                    lamax = lastPoll.Lamax,
                    lomax = lastPoll.Lomax,
                },
            },
            trackedAircraftCount     = trackedAc,
            totalCachedPositions     = totalPts,
            bufferDepth              = buffer.Count,
            serverUtc                = DateTime.UtcNow,
        };

        return Results.Ok(stats);
    }

    /// <summary>
    /// GET /api/traffic/{icao24}/footprint-profile
    ///
    /// Computes (or retrieves from cache) the polar noise footprint profile for
    /// the given aircraft.  Uses the latest traffic snapshot to look up the
    /// aircraft state, resolves its acoustic parameters, and runs a polar binary
    /// search to find the SPL isolines at 40/50/60/70 dB.
    ///
    /// Optional query parameter:
    ///   altFt — override the altitude used for the profile (feet).  When absent,
    ///            the altitude from the latest buffered snapshot is used.
    ///
    /// Returns 404 when the aircraft is not in the current traffic snapshot.
    /// Returns 422 when the aircraft is on the ground.
    /// </summary>
    private static async Task<IResult> GetFootprintProfile(
        string                                         icao24,
        [FromServices] TrafficBufferService            buffer,
        [FromServices] VirtualNoiseComputerService     noiseComputer,
        [FromServices] FootprintProfileService         footprint,
        [FromServices] MetarService                    metar,
        [FromServices] IOptions<TrafficPollerOptions>  opts,
        double?                                        altFt             = null,
        CancellationToken                              ct                = default)
    {
        // ── 1. Get the latest aircraft snapshot from the buffer ───────────────
        var snapshot = buffer.GetLatestSnapshot();
        if (snapshot is null)
            return Results.Problem(
                title:      "Buffer not warm",
                detail:     "No traffic snapshot available yet.  Please retry in a few seconds.",
                statusCode: 503);

        var ac = snapshot.Aircraft.FirstOrDefault(
            a => string.Equals(a.Icao24, icao24, StringComparison.OrdinalIgnoreCase));

        if (ac is null)
            return Results.NotFound(new
            {
                error    = $"Aircraft '{icao24}' not found in the latest traffic snapshot.",
                snapshot = snapshot.CapturedAtUtc,
            });

        if (ac.OnGround)
            return Results.UnprocessableEntity(new
            {
                error = $"Aircraft '{icao24}' is on the ground — footprint not applicable.",
            });

        if (ac.Latitude is null || ac.Longitude is null)
            return Results.Problem(
                title:      "No position",
                detail:     $"Aircraft '{icao24}' has no position data in the current snapshot.",
                statusCode: 503);

        // ── 2. Determine altitude ─────────────────────────────────────────────
        // Use caller-supplied altFt if provided; otherwise derive from snapshot.
        // Both are above sea level; the model needs a height above ground.
        var meteo    = metar.CurrentMeteo;
        if ((altFt * 0.3048 ?? ac.BaroAltitude) is not { } altitude_m)
            return Results.UnprocessableEntity(new
            {
                error = $"Aircraft '{icao24}' reports no altitude — footprint not applicable.",
            });
        var height_m = noiseComputer.HeightAboveGround_m(altitude_m);

        // ── 3. Resolve acoustic parameters ────────────────────────────────────
        AircraftAcousticParameters acParams;
        try
        {
            acParams = noiseComputer.ResolveAcousticParams(ac, height_m);
        }
        catch (OperationCanceledException)
        {
            return Results.Problem("Request cancelled.", statusCode: 499);
        }

        // ── 4. Compute / retrieve cached footprint profile ────────────────────
        var profile = footprint.GetOrCompute(
            acParams,
            height_m / 0.3048,
            meteo);

        return Results.Ok(profile);
    }

    /// <summary>
    /// GET /api/traffic/window/view: reads what <see cref="LiveSnapshotService"/> prepared after
    /// the last poll. Each track goes on to that poll, so it covers the display time until the next.
    /// </summary>
    private static IResult GetWindowView(
        [FromServices] Tier2SmoothCacheService        tier2,
        [FromServices] Tier1InterpolatedCacheService  tier1,
        [FromServices] TrajectoryStoreService         trajectoryStore,
        [FromServices] IRawPresenceService            rawPresence)
    {
        var snapshot = tier2.GetCurrentSnapshot();

        if (snapshot is null)
            return Results.NoContent();   // 204 — cache not yet warm

        var aircraft = snapshot.Entries.Values
            .Select(e => new WindowViewItem(
                Icao24:           e.Icao24,
                Callsign:         rawPresence.GetCallsign(e.Icao24),
                Lat:              e.Position.Lat,
                Lon:              e.Position.Lon,
                Altitude:         e.Position.AltM,
                Heading:          e.Position.HeadingDeg,
                Velocity:         e.SpeedMps,
                VerticalRate:     e.VerticalRateMps,
                OnGround:         e.OnGround,
                Timestamp:        new DateTimeOffset(e.Position.TimestampUtc, TimeSpan.Zero),
                TierUsed:         e.TierUsed.ToString(),
                Trail:            e.Trail.Select(ToTrailPoint).ToArray(),
                SelectedPointUtc: new DateTimeOffset(e.Position.TimestampUtc, TimeSpan.Zero),
                NextPointUtc:     e.NextPoint is null
                    ? null
                    : new DateTimeOffset(e.NextPoint.TimestampUtc, TimeSpan.Zero),
                ForwardTrail:     (e.ForwardTrail ?? []).Select(ToTrailPoint).ToArray()))
            .ToList();

        // Compute aggregate stats for the debug window
        var smoothLatest = tier2.GetLatestPositionUtc();
        var allRaw       = trajectoryStore.GetAll();

        var response = new WindowViewResponse(
            DisplayTimeUtc:      snapshot.DisplayTimeUtc,
            DisplayLagSeconds:   snapshot.DisplayLagSeconds,
            AircraftCount:       aircraft.Count,
            Aircraft:            aircraft,
            CacheComputedAtUtc:  snapshot.ComputedAtUtc,
            ServerNowUtc:        DateTimeOffset.UtcNow,
            SmoothCount:         aircraft.Count,
            SmoothLatestPointUtc: smoothLatest,
            InterpCount:         tier1.LastAircraftCount,
            RawCount:            allRaw.Count,
            Level:               trajectoryStore.Level);

        return Results.Ok(response);
    }

    private static WindowTrailPoint ToTrailPoint(InterpolatedPoint p)
    {
        // Between smoothed or filtered positions, speed and heading follow from the track itself.
        var sample = p.Tier == PositionTier.Raw;
        return new WindowTrailPoint(
            new DateTimeOffset(p.TimestampUtc, TimeSpan.Zero), p.Lat, p.Lon, p.AltM,
            sample ? p.HeadingDeg : null, sample ? p.SpeedMs : null, sample ? p.VerticalRateMs : null, p.OnGround);
    }
}
