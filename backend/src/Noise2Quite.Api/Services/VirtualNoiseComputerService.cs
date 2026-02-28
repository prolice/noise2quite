using Microsoft.Extensions.Options;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Computes the energetic-sum noise level at every virtual noise point
/// for each new traffic snapshot.
///
/// Per-point pipeline:
///   1. Resolve influence radius (km) for the point based on its distance
///      from the reference airport (closer → larger circle, max 5 km).
///   2. Filter the traffic snapshot: keep only aircraft whose ground position
///      is within that influence radius.
///   3. For each in-range aircraft: derive <see cref="AircraftAcousticParameters"/>
///      from the noise DB (via <see cref="NoiseDataService"/> + <see cref="PlanesDatService"/>),
///      run <see cref="AircraftNoiseModel.ComputeVirtualNoiseSnapshot"/>.
///   4. Energetically sum all per-aircraft Lp values:
///        Lp_total = 10·log₁₀(Σ 10^(Lp_i/10))
///   5. Push a <see cref="NoiseObservation"/> into <see cref="NoiseHistoryService"/>.
///
/// This service is stateless — call <see cref="ComputeAndStoreAsync"/> from
/// the background poller after each new snapshot.
/// </summary>
public sealed class VirtualNoiseComputerService
{
    private const double EarthRadius_m   = 6_371_000.0;
    private const double EarthRadius_km  = EarthRadius_m / 1000.0;

    /// <summary>
    /// Microphone / receiver height above ground (metres) used for all virtual
    /// noise point calculations.  4 m approximates a first-floor window height,
    /// consistent with ISO 1996-2 community noise monitoring practice.
    /// Applied uniformly across all computation paths to ensure consistency.
    /// </summary>
    private const double ReceiverHeight_m = 4.0;

    /// <summary>
    /// Default acoustic parameters used when the aircraft type is not found in the noise DB.
    /// Lw_dB = 140 dB is a conservative estimate for a commercial jet.
    /// </summary>
    private static readonly AircraftAcousticParameters DefaultParams = new()
    {
        Lw_dB             = 140.0,
        DirectivityMax_dB = 6.0,
        Alpha_dB_per_m    = 0.0005,
        GroundAbsCoeff    = 0.7,
    };

    private readonly PointsDataService                    _points;
    private readonly NoiseHistoryService                  _history;
    private readonly NoiseDataService                     _noise;
    private readonly PlanesDatService                     _planesDat;
    private readonly AircraftCsvMetadataService           _metadata;
    private readonly AirportReferenceOptions              _airport;
    private readonly MetarService                         _metar;
    private readonly ILogger<VirtualNoiseComputerService> _log;

    // ── Live point list ───────────────────────────────────────────────────────
    // Rebuilt from PointsDataService on every access so CRUD changes
    // (new/updated/deleted points) are picked up immediately — no restart needed.
    // PointsDataService.GetAllRaw() is guarded by a ReaderWriterLockSlim so this
    // is safe to call from parallel noise-tick threads.
    private IReadOnlyList<PointMeta> _pointMetas => BuildPointMetas();

    public VirtualNoiseComputerService(
        PointsDataService                       points,
        NoiseHistoryService                     history,
        NoiseDataService                        noise,
        PlanesDatService                        planesDat,
        AircraftCsvMetadataService              metadata,
        IOptions<TrafficPollerOptions>          opts,
        MetarService                            metar,
        ILogger<VirtualNoiseComputerService>    log)
    {
        _points    = points;
        _history   = history;
        _noise     = noise;
        _planesDat = planesDat;
        _metadata  = metadata;
        _airport   = opts.Value.AirportReference;
        _metar     = metar;
        _log       = log;

        _log.LogInformation(
            "[NoiseComputer] Initialised. Airport ref: ({Lat},{Lon}). Points loaded live from PointsDataService.",
            _airport.Lat, _airport.Lon);
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Processes one traffic snapshot: for every virtual noise point compute
    /// the energetic noise level and store it in the 24h history.
    /// Called by <see cref="TrafficPollerService"/> every 15 s (raw ADS-B cadence).
    /// </summary>
    public async Task ComputeAndStoreAsync(AircraftSnapshot snapshot, CancellationToken ct = default)
    {
        if (snapshot.Aircraft.Count == 0) return;
        foreach (var meta in _pointMetas)
        {
            try
            {
                var obs = await ComputePointForAircraftAsync(meta, snapshot.CapturedAtUtc, snapshot.Aircraft, ct);
                _history.Push(meta.Id, obs);
            }
            catch (Exception ex)
            {
                _log.LogWarning(ex, "[NoiseComputer] Failed to compute point {Id}.", meta.Id);
            }
        }
    }

    /// <summary>
    /// Synchronous shim kept for callers that have not yet been migrated to async.
    /// Runs the async pipeline on the thread-pool and blocks.
    /// </summary>
    public void ComputeAndStore(AircraftSnapshot snapshot)
        => ComputeAndStoreAsync(snapshot).GetAwaiter().GetResult();

    /// <summary>
    /// Computes the noise level at every virtual point for a given aircraft list
    /// WITHOUT writing to any store.  Called by <see cref="NoiseTickerService"/>
    /// every second with dead-reckoned positions.
    ///
    /// Each point is computed concurrently via Task.WhenAll.
    /// </summary>
    public async Task<IReadOnlyList<PointNoiseLiveItem>> ComputeAllAsync(
        DateTime                     capturedAtUtc,
        IReadOnlyList<AircraftState> aircraft,
        CancellationToken            ct = default)
    {
        var metas = _pointMetas;
        var tasks = metas.Select(meta => ComputePointToLiveItemAsync(meta, capturedAtUtc, aircraft, ct)
            .ContinueWith(t =>
            {
                if (t.IsFaulted)
                {
                    _log.LogWarning(t.Exception, "[NoiseComputer] ComputeAll failed for point {Id}.", meta.Id);
                    return new PointNoiseLiveItem(
                        PointId:       meta.Id,
                        LpTotal_dB:    0.0,
                        AircraftCount: 0,
                        CapturedAtUtc: capturedAtUtc,
                        HasData:       false);
                }
                return t.Result;
            }, TaskScheduler.Default));

        return await Task.WhenAll(tasks);
    }

    /// <summary>
    /// Synchronous shim for <see cref="ComputeAllAsync"/>.
    /// </summary>
    public IReadOnlyList<PointNoiseLiveItem> ComputeAll(
        DateTime                     capturedAtUtc,
        IReadOnlyList<AircraftState> aircraft)
        => ComputeAllAsync(capturedAtUtc, aircraft).GetAwaiter().GetResult();

    /// <summary>
    /// Inner compute kernel — called by both the async ComputeAllAsync path
    /// (tick, 1 Hz) and by ComputePointForAircraftAsync (15s full-contribution path).
    /// Returns a lightweight <see cref="PointNoiseLiveItem"/> with no per-aircraft detail.
    /// </summary>
    private async Task<PointNoiseLiveItem> ComputePointToLiveItemAsync(
        PointMeta                    meta,
        DateTime                     capturedAtUtc,
        IReadOnlyList<AircraftState> aircraft,
        CancellationToken            ct)
    {
        var receiver = new Receiver
        {
            Id       = meta.Id,
            LatDeg   = meta.Lat,
            LonDeg   = meta.Lon,
            Height_m = ReceiverHeight_m,
        };

        var linearSum    = 0.0;
        var acCount      = 0;

        foreach (var ac in aircraft)
        {
            if (ac.Latitude is null || ac.Longitude is null) continue;

            var distKm = HaversineKm(meta.Lat, meta.Lon, ac.Latitude.Value, ac.Longitude.Value);
            if (distKm > meta.InfluenceRadiusKm) continue;

            var acParams = await ResolveAcousticParamsAsync(ac, ct);
            var acSnapshot = new AircraftSnapshotState
            {
                LatDeg           = ac.Latitude.Value,
                LonDeg           = ac.Longitude.Value,
                Alt_m            = ac.BaroAltitude ?? 300.0,
                Track_deg        = ac.TrueTrack    ?? 0.0,
                GroundSpeed_mps  = ac.Velocity     ?? 0.0,
                VerticalRate_mps = ac.VerticalRate,
            };

            var result = AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
                acParams, acSnapshot, receiver, meteo: _metar.CurrentMeteo);

            if (result.Lp_dB < AircraftAcousticParameters.MinContributionLp_dB) continue;
            linearSum += Math.Pow(10.0, result.Lp_dB / 10.0);
            acCount++;
        }

        var lpTotal = linearSum > 0.0 ? 10.0 * Math.Log10(linearSum) : 0.0;

        _log.LogTrace(
            "[NoiseComputer] {Id}: {N} aircraft, Lp={Lp:F1} dB",
            meta.Id, acCount, lpTotal);

        return new PointNoiseLiveItem(
            PointId:       meta.Id,
            LpTotal_dB:    double.IsFinite(lpTotal) ? lpTotal : 0.0,
            AircraftCount: acCount,
            CapturedAtUtc: capturedAtUtc,
            HasData:       acCount > 0);
    }

    /// <summary>
    /// Computes noise levels at all virtual points from the exact aircraft
    /// positions currently rendered on the frontend map.
    ///
    /// Key differences from <see cref="ComputeAllAsync"/> (server-side ticker):
    ///
    ///   • Positions come from the client (already interpolated / dead-reckoned
    ///     by the Angular animation loop) — guaranteed to match what the user sees.
    ///   • In delayed mode the client sends ~30-second-old interpolated positions;
    ///     in live mode it sends dead-reckoned positions. Both are correct here.
    ///
    ///   • Influence-radius filter uses the HORIZONTAL ground distance only for
    ///     the pre-filter check (fast), but the acoustic model receives the full
    ///     3-D position so geometric spreading uses the real slant range.
    ///
    ///   • Phase selection (takeoff / sideline / approach) is derived from the
    ///     altitude supplied by the client, ensuring the correct Lw is used.
    ///
    /// This method does NOT write to the history store.
    /// Called from POST /api/points/noise/compute.
    /// </summary>
    public async Task<IReadOnlyList<PointNoiseLiveItem>> ComputeFromVisibleAsync(
        DateTime                              capturedAtUtc,
        IReadOnlyList<VisibleAircraftPosition> aircraft,
        CancellationToken                     ct = default)
    {
        var metas = _pointMetas;
        var tasks = metas.Select(meta => ComputePointFromVisibleAsync(meta, capturedAtUtc, aircraft, ct)
            .ContinueWith(t =>
            {
                if (t.IsFaulted)
                {
                    _log.LogWarning(t.Exception,
                        "[NoiseComputer] ComputeFromVisible failed for point {Id}.", meta.Id);
                    return new PointNoiseLiveItem(
                        PointId: meta.Id, LpTotal_dB: 0.0,
                        AircraftCount: 0, CapturedAtUtc: capturedAtUtc, HasData: false);
                }
                return t.Result;
            }, TaskScheduler.Default));

        return await Task.WhenAll(tasks);
    }

    /// <summary>
    /// Synchronous shim for <see cref="ComputeFromVisibleAsync"/>.
    /// </summary>
    public IReadOnlyList<PointNoiseLiveItem> ComputeFromVisible(
        DateTime                              capturedAtUtc,
        IReadOnlyList<VisibleAircraftPosition> aircraft)
        => ComputeFromVisibleAsync(capturedAtUtc, aircraft).GetAwaiter().GetResult();

    /// <summary>
    /// Inner kernel for <see cref="ComputeFromVisibleAsync"/> — one point, all visible aircraft.
    /// </summary>
    private async Task<PointNoiseLiveItem> ComputePointFromVisibleAsync(
        PointMeta                             meta,
        DateTime                              capturedAtUtc,
        IReadOnlyList<VisibleAircraftPosition> aircraft,
        CancellationToken                     ct)
    {
        var receiver = new Receiver
        {
            Id       = meta.Id,
            LatDeg   = meta.Lat,
            LonDeg   = meta.Lon,
            Height_m = ReceiverHeight_m,
        };

        var linearSum = 0.0;
        var acCount   = 0;

        // ── Cone params (narrow near ground, widening with altitude, capped at InfluenceRadiusKm) ──
        const double maxAltKm = 15.0;

        var groundMinKm = Math.Clamp(meta.InfluenceRadiusKm * 0.10, 0.2, 1.0);
        groundMinKm = Math.Min(groundMinKm, meta.InfluenceRadiusKm);

        foreach (var ac in aircraft)
        {
            ct.ThrowIfCancellationRequested();
            if (ac.OnGround) continue;

            var horizKm = HaversineKm(meta.Lat, meta.Lon, ac.Latitude, ac.Longitude);
            if (horizKm > meta.InfluenceRadiusKm + 1.0)
                continue;

            var syntheticState = new AircraftState(
                Icao24:        ac.Icao24,
                Callsign:      ac.Callsign,
                OriginCountry: null,
                Longitude:     ac.Longitude,
                Latitude:      ac.Latitude,
                BaroAltitude:  ac.BaroAltitude,
                Velocity:      ac.Velocity,
                TrueTrack:     ac.TrueTrack,
                OnGround:      false);

            var acParams = await ResolveAcousticParamsAsync(syntheticState, ct);

            var altM = ac.BaroAltitude ?? 300.0;

            var acSnapshot = new AircraftSnapshotState
            {
                LatDeg           = ac.Latitude,
                LonDeg           = ac.Longitude,
                Alt_m            = altM,
                Track_deg        = ac.TrueTrack      ?? 0.0,
                GroundSpeed_mps  = ac.Velocity       ?? 0.0,
                VerticalRate_mps = ac.VerticalRate,
            };

            var result = AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
                acParams, acSnapshot, receiver, meteo: _metar.CurrentMeteo);

            if (result.Lp_dB < AircraftAcousticParameters.MinContributionLp_dB) continue;

            // ── Cone gating ──────────────────────────────────────────────────────────
            var altAglM = Math.Max(0.0, altM - receiver.Height_m);
            var altKm   = Math.Clamp(altAglM / 1000.0, 0.0, maxAltKm);
            var t       = altKm / maxAltKm;
            var allowedRadiusKm = groundMinKm + (meta.InfluenceRadiusKm - groundMinKm) * t;

            if (horizKm > allowedRadiusKm)
                continue;

            linearSum += Math.Pow(10.0, result.Lp_dB / 10.0);
            acCount++;
        }

        var lpTotal = linearSum > 0.0 ? 10.0 * Math.Log10(linearSum) : 0.0;

        return new PointNoiseLiveItem(
            PointId:       meta.Id,
            LpTotal_dB:    double.IsFinite(lpTotal) ? lpTotal : 0.0,
            AircraftCount: acCount,
            CapturedAtUtc: capturedAtUtc,
            HasData:       acCount > 0);
    }

    /// <summary>
    /// Returns a full step-by-step acoustic trace for a single aircraft → single VNP pair.
    /// Called by POST /api/points/noise/debug.
    /// </summary>
    public async Task<NoiseDebugResult?> ComputeDebugAsync(
        VisibleAircraftPosition ac,
        string                  pointId,
        CancellationToken       ct = default)
    {
        var meta = _pointMetas.FirstOrDefault(m =>
            string.Equals(m.Id, pointId, StringComparison.OrdinalIgnoreCase));
        if (meta is null) return null;

        // ── Step 1: geometry ─────────────────────────────────────────────────
        var horizKm   = HaversineKm(meta.Lat, meta.Lon, ac.Latitude, ac.Longitude);
        var alt_m     = ac.BaroAltitude ?? 300.0;
        var slant_m   = Math.Sqrt(horizKm * horizKm * 1_000_000.0 + alt_m * alt_m);

        // ── Step 2: influence filter ─────────────────────────────────────────
        var passed = horizKm <= meta.InfluenceRadiusKm + 10.0;

        // ── Step 3: aircraft resolution via metadata ─────────────────────────
        string? resolvedPrefix = null;
        string? resolvedType   = null;
        bool    noiseDbFound   = false;
        double? epndbTo        = null;
        double? epndbSl        = null;
        double? epndbAp        = null;
        double? maxMtow        = null;
        string  selectedPhase  = "Default";
        string  phaseReason    = "No noise DB match — using DefaultParams (Lw=140 dB)";

        double lw_dB = DefaultParams.Lw_dB;

        var acSnapshot = new AircraftSnapshotState
        {
            LatDeg           = ac.Latitude,
            LonDeg           = ac.Longitude,
            Alt_m            = alt_m,
            Track_deg        = ac.TrueTrack      ?? 0.0,
            GroundSpeed_mps  = ac.Velocity       ?? 0.0,
            VerticalRate_mps = ac.VerticalRate,
        };

        AircraftAcousticParameters? acParams = null;

        // ── Metadata-first resolution (icao24 → typecode/model → planes.dat) ─
        // Mirrors the AircraftEnrichmentService Phase 0 / Phase 0b pipeline.
        var openSkyMeta = _metadata.Lookup(ac.Icao24);
        PlanesDatEntry? entry = null;

        if (openSkyMeta is not null)
        {
            // Priority 1: ICAO type designator (most authoritative, e.g. "B738")
            if (!string.IsNullOrWhiteSpace(openSkyMeta.Typecode))
            {
                entry = _planesDat.Resolve(openSkyMeta.Typecode);
                if (entry is not null) resolvedPrefix = $"typecode:{openSkyMeta.Typecode}";
            }
            // Priority 2: model string (e.g. "737-8AS")
            if (entry is null && !string.IsNullOrWhiteSpace(openSkyMeta.Model))
            {
                entry = _planesDat.Resolve(openSkyMeta.Model);
                if (entry is not null) resolvedPrefix = $"model:{openSkyMeta.Model}";
            }
        }

        // Priority 3: callsign prefix fallback (airline code heuristic)
        if (entry is null && !string.IsNullOrWhiteSpace(ac.Callsign))
        {
            var cs = ac.Callsign.Trim().ToUpperInvariant();
            for (var len = Math.Min(4, cs.Length); len >= 2; len--)
            {
                var prefix = cs[..len];
                entry = _planesDat.Resolve(prefix);
                if (entry is not null) { resolvedPrefix = $"callsign-prefix:{prefix}"; break; }
            }
        }

        if (entry is not null)
        {
            var noiseRow = _noise.Lookup(entry.FullName) ?? _noise.Lookup(entry.IcaoCode);
            if (noiseRow is not null)
            {
                resolvedType = noiseRow.MatchedType;
                noiseDbFound = true;
                epndbTo      = noiseRow.AvgTakeoffEpndb;
                epndbSl      = noiseRow.AvgSidelineEpndb;
                epndbAp      = noiseRow.AvgApproachEpndb;
                maxMtow      = noiseRow.MaxMtowTonnes;

                var reference = new AircraftNoiseReference
                {
                    AircraftType   = noiseRow.MatchedType,
                    TakeOff_EPNdB  = noiseRow.AvgTakeoffEpndb,
                    Sideline_EPNdB = noiseRow.AvgSidelineEpndb,
                    Approach_EPNdB = noiseRow.AvgApproachEpndb,
                    MaxMtow_Tons   = noiseRow.MaxMtowTonnes,
                    SamplesCount   = noiseRow.SampleCount,
                };

                var calibrated = AircraftAcousticCalibrator.FromReference(reference, 6.0, 0.5, 0.7);

                var phase = PhaseSelector.SelectPhase(acSnapshot);
                selectedPhase = phase.ToString();
                phaseReason   = phase switch
                {
                    CertificationPhase.Approach =>
                        $"Alt {alt_m:F0} m ≤ {PhaseSelector.AltApproachMax_m} m and descending",
                    CertificationPhase.Takeoff  =>
                        $"Alt {alt_m:F0} m ≤ {PhaseSelector.AltLowThreshold_m} m and climbing",
                    _                           =>
                        $"Alt {alt_m:F0} m > {PhaseSelector.AltLowThreshold_m} m (en-route / default)",
                };

                acParams = AircraftAcousticCalibrator.SelectAndBuild(
                    calibrated, acSnapshot, ac.Icao24, ac.VerticalRate);
                lw_dB    = acParams.Lw_dB;
            }
        }

        // Fallback
        if (acParams is null)
        {
            acParams = new AircraftAcousticParameters
            {
                AircraftId        = ac.Icao24,
                Lw_dB             = DefaultParams.Lw_dB,
                DirectivityMax_dB = DefaultParams.DirectivityMax_dB,
                Alpha_dB_per_m    = DefaultParams.Alpha_dB_per_m,
                GroundAbsCoeff    = DefaultParams.GroundAbsCoeff,
            };
            lw_dB = DefaultParams.Lw_dB;
        }

        // ── Step 4: propagation ──────────────────────────────────────────────
        var receiver = new Receiver
        {
            Id       = meta.Id,
            LatDeg   = meta.Lat,
            LonDeg   = meta.Lon,
            Height_m = ReceiverHeight_m,
        };

        var result = AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
            acParams, acSnapshot, receiver, meteo: _metar.CurrentMeteo);

        // ── Step 5: recompute individual components for trace ────────────────
        var latR = meta.Lat   * Math.PI / 180.0;
        var lonR = meta.Lon   * Math.PI / 180.0;
        var latA = ac.Latitude  * Math.PI / 180.0;
        var lonA = ac.Longitude * Math.PI / 180.0;
        const double ER = 6_371_000.0;
        var dx = (lonA - lonR) * Math.Cos(latR) * ER;
        var dy = (latA - latR) * ER;
        var dz = alt_m;
        var dist3d = Math.Sqrt(dx * dx + dy * dy + (dz - ReceiverHeight_m) * (dz - ReceiverHeight_m));
        dist3d = Math.Max(dist3d, 0.1);

        var trackRad = (ac.TrueTrack ?? 0.0) * Math.PI / 180.0;
        var speed    = ac.Velocity ?? 0.0;
        double dirAngleDeg = 0.0;
        double dir_dB      = 0.0;
        if (speed > 0.1)
        {
            var velX    = speed * Math.Sin(trackRad);
            var velY    = speed * Math.Cos(trackRad);
            var propX   = (0.0 - dx) / dist3d;
            var propY   = (0.0 - dy) / dist3d;
            var propZ   = (ReceiverHeight_m - dz) / dist3d;
            var velNorm = Math.Sqrt(velX * velX + velY * velY);
            var backX   = -velX / velNorm;
            var backY   = -velY / velNorm;
            var cosPsi  = Math.Clamp(backX * propX + backY * propY + 0.0 * propZ, -1.0, 1.0);
            var psi     = Math.Acos(cosPsi);
            dirAngleDeg = psi * 180.0 / Math.PI;
            dir_dB      = AircraftNoiseModel.AircraftDirectivity_dB(psi, acParams.DirectivityMax_dB);
        }

        var geoSpread_dB = AircraftNoiseModel.GeometricSpreading_dB(dist3d);
        var atmAbs_dB    = AircraftNoiseModel.AtmosphericAbsorption_dB(dist3d, acParams.Alpha_dB_per_m);
        var groundEff_dB = AircraftNoiseModel.GroundEffect_dB(dist3d, acParams.GroundAbsCoeff);

        var meteo      = _metar.CurrentMeteo;
        var windSpeed  = meteo?.WindSpeed_mps ?? 0.0;
        var windDir    = meteo?.WindDir_deg   ?? 0.0;
        var windToRad  = ((windDir + 180.0) % 360.0) * Math.PI / 180.0;
        var windVecX   = windSpeed * Math.Sin(windToRad);
        var windVecY   = windSpeed * Math.Cos(windToRad);

        double meteoEff_dB = 0.0;
        if (windSpeed > 0.1 && dist3d > 0)
        {
            var propX2   = (0.0 - dx) / dist3d;
            var propY2   = (0.0 - dy) / dist3d;
            var wNorm    = Math.Sqrt(windVecX * windVecX + windVecY * windVecY);
            var cosPhi   = Math.Clamp((windVecX * propX2 + windVecY * propY2) / wNorm, -1.0, 1.0);
            const double Uref = 10.0;
            const double Cmet = 1.0;
            meteoEff_dB = -Cmet * cosPhi * (windSpeed / Uref) * (dist3d / 1000.0);
        }

        var totalAtt = geoSpread_dB + atmAbs_dB + groundEff_dB + meteoEff_dB;
        var lp_dB    = result.Lp_dB;

        return new NoiseDebugResult(
            AircraftIcao24:         ac.Icao24,
            AircraftCallsign:       ac.Callsign,
            PointId:                meta.Id,
            PointName:              meta.Name,
            ResolvedViaPrefix:      resolvedPrefix,
            ResolvedAircraftType:   resolvedType,
            NoiseDbFound:           noiseDbFound,
            Epndb_TakeOff:          epndbTo,
            Epndb_Sideline:         epndbSl,
            Epndb_Approach:         epndbAp,
            MaxMtow_Tons:           maxMtow,
            SelectedPhase:          selectedPhase,
            PhaseReason:            phaseReason,
            Lw_dB:                  lw_dB,
            HorizDistance_km:       horizKm,
            SlantDistance_m:        dist3d,
            AircraftAlt_m:          alt_m,
            ReceiverHeight_m:       ReceiverHeight_m,
            InfluenceRadiusKm:      meta.InfluenceRadiusKm,
            PassedInfluenceFilter:  passed,
            Directivity_dB:         dir_dB,
            DirectivityAngle_deg:   dirAngleDeg,
            GeometricSpreading_dB:  geoSpread_dB,
            AtmosphericAbsorption_dB: atmAbs_dB,
            GroundEffect_dB:        groundEff_dB,
            MeteoEffect_dB:         meteoEff_dB,
            WindSpeed_mps:          meteo is not null ? windSpeed : null,
            WindDir_deg:            meteo is not null ? windDir   : null,
            TotalAttenuation_dB:    totalAtt,
            Lp_dB:                  lp_dB,
            ComputedAtUtc:          DateTime.UtcNow
        );
    }

    /// <summary>
    /// Synchronous shim for <see cref="ComputeDebugAsync"/>.
    /// </summary>
    public NoiseDebugResult? ComputeDebug(VisibleAircraftPosition ac, string pointId)
        => ComputeDebugAsync(ac, pointId).GetAwaiter().GetResult();

    /// <summary>
    /// Returns the pre-computed influence radius (km) for the given point ID.
    /// Returns <see cref="AirportReferenceOptions.BaseRadiusKm"/> when the ID is not found.
    /// </summary>
    public double GetInfluenceRadius(string pointId)
    {
        var meta = _pointMetas.FirstOrDefault(m =>
            string.Equals(m.Id, pointId, StringComparison.OrdinalIgnoreCase));
        return meta?.InfluenceRadiusKm ?? _airport.BaseRadiusKm;
    }

    // ─── Private ──────────────────────────────────────────────────────────────

    private async Task<NoiseObservation> ComputePointForAircraftAsync(
        PointMeta meta,
        DateTime  capturedAtUtc,
        IReadOnlyList<AircraftState> aircraft,
        CancellationToken ct)
    {
        var receiver = new Receiver
        {
            Id       = meta.Id,
            LatDeg   = meta.Lat,
            LonDeg   = meta.Lon,
            Height_m = ReceiverHeight_m,
        };

        var contributions = new List<AircraftNoiseContribution>();
        var linearSum     = 0.0;

        foreach (var ac in aircraft)
        {
            if (ac.Latitude is null || ac.Longitude is null) continue;

            var distKm = HaversineKm(meta.Lat, meta.Lon, ac.Latitude.Value, ac.Longitude.Value);
            if (distKm > meta.InfluenceRadiusKm) continue;

            var acParams = await ResolveAcousticParamsAsync(ac, ct);
            var acSnapshot = new AircraftSnapshotState
            {
                LatDeg           = ac.Latitude.Value,
                LonDeg           = ac.Longitude.Value,
                Alt_m            = ac.BaroAltitude ?? 300.0,
                Track_deg        = ac.TrueTrack    ?? 0.0,
                GroundSpeed_mps  = ac.Velocity     ?? 0.0,
                VerticalRate_mps = ac.VerticalRate,
            };

            var result = AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
                acParams, acSnapshot, receiver, meteo: _metar.CurrentMeteo);

            if (result.Lp_dB < AircraftAcousticParameters.MinContributionLp_dB) continue;

            contributions.Add(new AircraftNoiseContribution(
                Icao24:     ac.Icao24,
                Callsign:   ac.Callsign,
                Lp_dB:      result.Lp_dB,
                Distance_m: result.Distance_m));

            linearSum += Math.Pow(10.0, result.Lp_dB / 10.0);
        }

        var lpTotal = linearSum > 0.0 ? 10.0 * Math.Log10(linearSum) : 0.0;

        _log.LogDebug(
            "[NoiseComputer] {Id}: {N} aircraft in range, Lp_total={Lp:F1} dB",
            meta.Id, contributions.Count, lpTotal);

        return new NoiseObservation(
            CapturedAtUtc:  capturedAtUtc,
            LpTotal_dB:     lpTotal,
            AircraftCount:  contributions.Count,
            Contributions:  contributions);
    }

    /// <summary>
    /// Resolves <see cref="AircraftAcousticParameters"/> for the given aircraft.
    ///
    /// Resolution pipeline (mirrors AircraftEnrichmentService Phase 0 / 0b):
    ///   1. Fetch OpenSky metadata for <c>ac.Icao24</c> (1-hour cache — fast after first call).
    ///   2. Resolve via <c>metadata.Typecode</c> (ICAO designator, e.g. "B738") — most authoritative.
    ///   3. Resolve via <c>metadata.Model</c>    (raw model string, e.g. "737-8AS").
    ///   4. Fallback: callsign prefix heuristic  (e.g. "EZY" → strips digits → planes.dat).
    ///   5. Fallback: <see cref="DefaultParams"/> (conservative 140 dB Lw).
    /// </summary>
    private async Task<AircraftAcousticParameters> ResolveAcousticParamsAsync(
        AircraftState     ac,
        CancellationToken ct)
    {
        PlanesDatEntry? entry = null;

        // ── 1 + 2: CSV metadata → typecode / model ────────────────────────────
        var openSkyMeta = _metadata.Lookup(ac.Icao24);

        if (openSkyMeta is not null)
        {
            // Priority 1: ICAO type designator (most authoritative, e.g. "B738")
            if (!string.IsNullOrWhiteSpace(openSkyMeta.Typecode))
                entry = _planesDat.Resolve(openSkyMeta.Typecode);

            // Priority 2: model string (e.g. "737-8AS")
            if (entry is null && !string.IsNullOrWhiteSpace(openSkyMeta.Model))
                entry = _planesDat.Resolve(openSkyMeta.Model);
        }

        // ── 3: callsign prefix fallback ───────────────────────────────────────
        if (entry is null && !string.IsNullOrWhiteSpace(ac.Callsign))
        {
            var cs = ac.Callsign.Trim().ToUpperInvariant();
            for (var len = Math.Min(4, cs.Length); len >= 2; len--)
            {
                entry = _planesDat.Resolve(cs[..len]);
                if (entry is not null) break;
            }
        }

        // ── Noise DB lookup ───────────────────────────────────────────────────
        if (entry is not null)
        {
            var noiseRow = _noise.Lookup(entry.FullName) ?? _noise.Lookup(entry.IcaoCode);
            if (noiseRow is not null)
            {
                var reference = new AircraftNoiseReference
                {
                    AircraftType   = noiseRow.MatchedType,
                    TakeOff_EPNdB  = noiseRow.AvgTakeoffEpndb,
                    Sideline_EPNdB = noiseRow.AvgSidelineEpndb,
                    Approach_EPNdB = noiseRow.AvgApproachEpndb,
                    MaxMtow_Tons   = noiseRow.MaxMtowTonnes,
                    SamplesCount   = noiseRow.SampleCount,
                };

                var calibrated = AircraftAcousticCalibrator.FromReference(
                    reference,
                    directivityMax_dB: 6.0,
                    alpha_dB_per_km:   0.5,
                    groundAbsCoeff:    0.7);

                var acSnapshot = new AircraftSnapshotState
                {
                    LatDeg           = ac.Latitude!.Value,
                    LonDeg           = ac.Longitude!.Value,
                    Alt_m            = ac.BaroAltitude ?? 300.0,
                    Track_deg        = ac.TrueTrack    ?? 0.0,
                    GroundSpeed_mps  = ac.Velocity     ?? 0.0,
                    VerticalRate_mps = ac.VerticalRate,
                };

                _log.LogDebug(
                    "[NoiseComputer] {Icao24} resolved to '{Type}' via planes.dat (typecode={T} model={M})",
                    ac.Icao24, noiseRow.MatchedType,
                    openSkyMeta?.Typecode, openSkyMeta?.Model);

                return AircraftAcousticCalibrator.SelectAndBuild(
                    calibrated, acSnapshot, ac.Icao24, ac.VerticalRate);
            }
        }

        // ── 4: DefaultParams ──────────────────────────────────────────────────
        _log.LogDebug(
            "[NoiseComputer] {Icao24} (callsign={CS}, typecode={T}) — no noise DB match, using DefaultParams.",
            ac.Icao24, ac.Callsign, openSkyMeta?.Typecode);

        return new AircraftAcousticParameters
        {
            AircraftId        = ac.Icao24,
            Lw_dB             = DefaultParams.Lw_dB,
            DirectivityMax_dB = DefaultParams.DirectivityMax_dB,
            Alpha_dB_per_m    = DefaultParams.Alpha_dB_per_m,
            GroundAbsCoeff    = DefaultParams.GroundAbsCoeff,
        };
    }

    // ─── Geometry helpers ─────────────────────────────────────────────────────

    /// <summary>
    /// Haversine great-circle distance between two lat/lon points (kilometres).
    /// </summary>
    private static double HaversineKm(
        double lat1, double lon1,
        double lat2, double lon2)
    {
        const double r = EarthRadius_km;
        var dLat = (lat2 - lat1) * Math.PI / 180.0;
        var dLon = (lon2 - lon1) * Math.PI / 180.0;
        var a    = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
                 + Math.Cos(lat1 * Math.PI / 180.0)
                 * Math.Cos(lat2 * Math.PI / 180.0)
                 * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return r * 2.0 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }

    /// <summary>
    /// Computes the influence radius (km) for a point at distance
    /// <paramref name="distToAirportKm"/> from the reference airport.
    ///
    /// Radius varies linearly between <see cref="AirportReferenceOptions.MaxRadiusKm"/>
    /// (at distance ≤ <see cref="AirportReferenceOptions.NearThresholdKm"/>)
    /// and <see cref="AirportReferenceOptions.MinRadiusKm"/>
    /// (at distance ≥ <see cref="AirportReferenceOptions.FarThresholdKm"/>).
    ///
    /// Example with defaults (max=5, min=1, near=5 km, far=30 km):
    ///   0 km  → 5.0 km
    ///   5 km  → 5.0 km
    ///   17 km → 3.0 km  (base)
    ///   30 km → 1.0 km
    ///  >30 km → 1.0 km
    /// </summary>
    private double ComputeInfluenceRadius(double distToAirportKm)
    {
        var a   = _airport;
        if (distToAirportKm <= a.NearThresholdKm) return a.MaxRadiusKm;
        if (distToAirportKm >= a.FarThresholdKm)  return a.MinRadiusKm;

        var t = (distToAirportKm - a.NearThresholdKm)
              / (a.FarThresholdKm  - a.NearThresholdKm);
        return a.MaxRadiusKm + t * (a.MinRadiusKm - a.MaxRadiusKm);
    }

    /// <summary>
    /// Builds the current list of active point metadata directly from
    /// <see cref="PointsDataService"/>.  Called on every noise-computation
    /// cycle so CRUD changes are reflected immediately without restart.
    ///
    /// Only <c>Enabled = true</c> points are included.
    /// If a point has an explicit <c>InfluenceRadiusKm</c> stored in the JSON
    /// that value is used; otherwise it is computed from the airport distance.
    /// </summary>
    private IReadOnlyList<PointMeta> BuildPointMetas()
    {
        var raw  = _points.GetAllRaw();
        var list = new List<PointMeta>(raw.Count);

        foreach (var p in raw)
        {
            if (!p.Enabled) continue;

            var dist   = HaversineKm(p.Lat, p.Lon, _airport.Lat, _airport.Lon);
            var radius = p.InfluenceRadiusKm > 0
                ? p.InfluenceRadiusKm
                : ComputeInfluenceRadius(dist);

            list.Add(new PointMeta(
                Id:               p.Id,
                Name:             p.Name,
                Lat:              p.Lat,
                Lon:              p.Lon,
                DistToAirport_km: dist,
                InfluenceRadiusKm: radius));
        }

        return list.AsReadOnly();
    }

    // ─── Inner types ──────────────────────────────────────────────────────────

    private sealed record PointMeta(
        string Id,
        string Name,
        double Lat,
        double Lon,
        double DistToAirport_km,
        double InfluenceRadiusKm);
}

