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

    // ── Canonical influence-zone parameters ───────────────────────────────────
    //
    // MaxAltKm — ceiling above which aircraft are excluded regardless of
    //            horizontal distance (irrelevant high-altitude transits).

    private const double MaxAltKm = 15.0;

    /// <summary>
    /// CANONICAL influence-zone filter used by every compute path.
    ///
    /// An aircraft contributes to a VNP when its 3-D slant distance
    /// (horizontal great-circle distance + altitude component) is within the
    /// VNP's influence radius AND the aircraft is below <see cref="MaxAltKm"/>.
    ///
    /// Using slant distance is physically correct:
    ///   • A low-flying aircraft 3 km away is CLOSER (louder) than a high-flying
    ///     one at the same horizontal distance — the cone model wrongly excluded
    ///     low-altitude aircraft because t ≈ 0 shrank coneRadius to ~groundMin.
    ///   • The SlantDistance shown in the debug panel is this exact value.
    ///   • High-altitude transits (>MaxAltKm) are excluded by the alt cap.
    ///
    /// This is the SINGLE authoritative definition — all paths below call it.
    /// </summary>
    /// <param name="horizKm">Horizontal great-circle distance (km).</param>
    /// <param name="altM">Aircraft geometric altitude above MSL (m).</param>
    /// <param name="influenceRadiusKm">VNP influence radius (km).</param>
    /// <returns>True when the aircraft should contribute to this VNP.</returns>
    private static bool IsAircraftInInfluenceZone(
        double horizKm,
        double altM,
        double influenceRadiusKm)
    {
        // ── 1. Fast reject: well outside horizontal perimeter ─────────────────
        if (horizKm > influenceRadiusKm + 1.0) return false;

        // ── 2. Altitude cap: ignore high-altitude en-route transits ───────────
        if (altM > MaxAltKm * 1000.0) return false;

        // ── 3. Slant-distance gate ────────────────────────────────────────────
        // slantKm = √(horizKm² + altKm²)
        var altKm    = altM / 1000.0;
        var slantKm  = Math.Sqrt(horizKm * horizKm + altKm * altKm);

        return slantKm <= influenceRadiusKm;
    }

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

        // Wrap each per-point compute in a try/catch so one failure does not
        // sink the whole WhenAll (the previous ContinueWith+t.Result variant
        // re-raised AggregateException on faulted tasks).
        async Task<PointNoiseLiveItem> SafeComputeAsync(PointMeta meta)
        {
            try
            {
                return await ComputePointToLiveItemAsync(meta, capturedAtUtc, aircraft, ct)
                    .ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _log.LogWarning(ex, "[NoiseComputer] ComputeAll failed for point {Id}.", meta.Id);
                return new PointNoiseLiveItem(
                    PointId:       meta.Id,
                    LpTotal_dB:    0.0,
                    AircraftCount: 0,
                    CapturedAtUtc: capturedAtUtc,
                    HasData:       false);
            }
        }

        return await Task.WhenAll(metas.Select(SafeComputeAsync)).ConfigureAwait(false);
    }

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
            if (ac.OnGround) continue;

            var horizKm = HaversineKm(meta.Lat, meta.Lon, ac.Latitude.Value, ac.Longitude.Value);
            // ── Canonical filter — identical to every other compute path ─────
            var geoAlt1 = CorrectBaroToGeometric(ac.BaroAltitude ?? 300.0, _metar.CurrentMeteo?.Qnh_hPa);
            if (!IsAircraftInInfluenceZone(horizKm, geoAlt1, meta.InfluenceRadiusKm)) continue;

            var acParams  = await ResolveAcousticParamsAsync(ac, geoAlt1, ct);
            var acSnapshot = new AircraftSnapshotState
            {
                LatDeg           = ac.Latitude.Value,
                LonDeg           = ac.Longitude.Value,
                Alt_m            = geoAlt1,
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

        async Task<PointNoiseLiveItem> SafeComputeAsync(PointMeta meta)
        {
            try
            {
                return await ComputePointFromVisibleAsync(meta, capturedAtUtc, aircraft, ct)
                    .ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _log.LogWarning(ex,
                    "[NoiseComputer] ComputeFromVisible failed for point {Id}.", meta.Id);
                return new PointNoiseLiveItem(
                    PointId: meta.Id, LpTotal_dB: 0.0,
                    AircraftCount: 0, CapturedAtUtc: capturedAtUtc, HasData: false);
            }
        }

        return await Task.WhenAll(metas.Select(SafeComputeAsync)).ConfigureAwait(false);
    }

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

        var contributions = new List<AircraftNoiseContribution>();
        var linearSum     = 0.0;

        foreach (var ac in aircraft)
        {
            ct.ThrowIfCancellationRequested();
            if (ac.OnGround) continue;

            var horizKm = HaversineKm(meta.Lat, meta.Lon, ac.Latitude, ac.Longitude);
            // ── Canonical filter — identical to every other compute path ─────
            var altM = CorrectBaroToGeometric(ac.BaroAltitude ?? 300.0, _metar.CurrentMeteo?.Qnh_hPa);
            if (!IsAircraftInInfluenceZone(horizKm, altM, meta.InfluenceRadiusKm)) continue;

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

            var acParams = await ResolveAcousticParamsAsync(syntheticState, altM, ct);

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

            contributions.Add(new AircraftNoiseContribution(
                Icao24:     ac.Icao24,
                Callsign:   ac.Callsign,
                Lp_dB:      result.Lp_dB,
                Distance_m: result.Distance_m));

            linearSum += Math.Pow(10.0, result.Lp_dB / 10.0);
        }

        var lpTotal = linearSum > 0.0 ? 10.0 * Math.Log10(linearSum) : 0.0;

        return new PointNoiseLiveItem(
            PointId:       meta.Id,
            LpTotal_dB:    double.IsFinite(lpTotal) ? lpTotal : 0.0,
            AircraftCount: contributions.Count,
            CapturedAtUtc: capturedAtUtc,
            HasData:       contributions.Count > 0,
            Contributions: contributions);
    }

    /// <summary>
    /// Returns a full step-by-step acoustic trace for a single aircraft → single VNP pair.
    /// Called by POST /api/points/noise/debug.
    ///
    /// Uses <see cref="AircraftNoiseModel.ComputeAircraftNoiseWithDetail"/> — the same
    /// authoritative routine as the production path — so the intermediate terms
    /// (Adiv, Aatm, Agr, Ameteo, directivity, Lp) are IDENTICAL to what the live map shows.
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
        var horizKm = HaversineKm(meta.Lat, meta.Lon, ac.Latitude, ac.Longitude);
        // Apply the same QNH baro→geometric correction used in the production paths
        var alt_m   = CorrectBaroToGeometric(ac.BaroAltitude ?? 300.0, _metar.CurrentMeteo?.Qnh_hPa);
        // Use the CANONICAL filter so the debug "passed" flag matches production behaviour
        var passed  = IsAircraftInInfluenceZone(horizKm, alt_m, meta.InfluenceRadiusKm);

        // ── Step 2: resolve acoustic parameters (same pipeline as production) ──
        string? resolvedPrefix = null;
        string? resolvedType   = null;
        bool    noiseDbFound   = false;
        double? epndbTo        = null;
        double? epndbSl        = null;
        double? epndbAp        = null;
        double? maxMtow        = null;
        string  selectedPhase  = "Default";
        string  phaseReason    = "No noise DB match — using DefaultParams (Lw=140 dB)";
        double  lw_dB          = DefaultParams.Lw_dB;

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

        var openSkyMeta = _metadata.Lookup(ac.Icao24);
        PlanesDatEntry? entry = null;

        if (openSkyMeta is not null)
        {
            if (!string.IsNullOrWhiteSpace(openSkyMeta.Typecode))
            {
                entry = _planesDat.Resolve(openSkyMeta.Typecode);
                if (entry is not null) resolvedPrefix = $"typecode:{openSkyMeta.Typecode}";
            }
            if (entry is null && !string.IsNullOrWhiteSpace(openSkyMeta.Model))
            {
                entry = _planesDat.Resolve(openSkyMeta.Model);
                if (entry is not null) resolvedPrefix = $"model:{openSkyMeta.Model}";
            }
        }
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
                var phase      = PhaseSelector.SelectPhase(acSnapshot);
                selectedPhase  = phase.ToString();
                phaseReason    = phase switch
                {
                    CertificationPhase.Approach =>
                        $"Alt {alt_m:F0} m ≤ {PhaseSelector.AltApproachMax_m} m and descending",
                    CertificationPhase.Takeoff  =>
                        $"Alt {alt_m:F0} m ≤ {PhaseSelector.AltLowThreshold_m} m and climbing",
                    _                           =>
                        $"Alt {alt_m:F0} m > {PhaseSelector.AltLowThreshold_m} m (en-route / default)",
                };
                acParams = AircraftAcousticCalibrator.SelectAndBuild(calibrated, acSnapshot, ac.Icao24, ac.VerticalRate);
                lw_dB    = acParams.Lw_dB;
            }
        }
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
        }

        // ── Step 3: propagation — use the SAME authoritative routine as production ──
        // Build the Cartesian frame exactly as ComputeVirtualNoiseSnapshot does.
        var receiver = new Receiver
        {
            Id       = meta.Id,
            LatDeg   = meta.Lat,
            LonDeg   = meta.Lon,
            Height_m = ReceiverHeight_m,
        };

        const double ER      = 6_371_000.0;
        var latR_rad         = meta.Lat * Math.PI / 180.0;
        var dxA              = (ac.Longitude - meta.Lon) * Math.Cos(latR_rad) * ER * Math.PI / 180.0;
        var dyA              = (ac.Latitude  - meta.Lat) * ER * Math.PI / 180.0;
        var aircraftPos      = new Noise2Quite.Acoustics.Vec3(dxA, dyA, alt_m);
        var receiverPos      = new Noise2Quite.Acoustics.Vec3(0.0, 0.0, ReceiverHeight_m);

        var trackRad         = (ac.TrueTrack ?? 0.0) * Math.PI / 180.0;
        var speed            = ac.Velocity ?? 0.0;
        var aircraftVel      = new Noise2Quite.Acoustics.Vec3(
            speed * Math.Sin(trackRad),
            speed * Math.Cos(trackRad),
            ac.VerticalRate ?? 0.0);

        var meteo            = _metar.CurrentMeteo;
        var windSpeed        = meteo?.WindSpeed_mps ?? 0.0;
        var windDir          = meteo?.WindDir_deg   ?? 0.0;
        var windToRad        = ((windDir + 180.0) % 360.0) * Math.PI / 180.0;
        var windVec          = new Noise2Quite.Acoustics.Vec3(
            windSpeed * Math.Sin(windToRad),
            windSpeed * Math.Cos(windToRad),
            0.0);

        // ── This is the single call to the authoritative routine ──
        var detail = AircraftNoiseModel.ComputeAircraftNoiseWithDetail(
            aircraftPos, aircraftVel, receiverPos,
            lw_dB,
            acParams.Alpha_dB_per_m,
            acParams.GroundAbsCoeff,
            windVec,
            acParams.DirectivityMax_dB,
            acParams.ComputationMode,
            acParams.ReferenceDistance_m ?? 1.0);

        return new NoiseDebugResult(
            AircraftIcao24:           ac.Icao24,
            AircraftCallsign:         ac.Callsign,
            PointId:                  meta.Id,
            PointName:                meta.Name,
            ResolvedViaPrefix:        resolvedPrefix,
            ResolvedAircraftType:     resolvedType,
            NoiseDbFound:             noiseDbFound,
            Epndb_TakeOff:            epndbTo,
            Epndb_Sideline:           epndbSl,
            Epndb_Approach:           epndbAp,
            MaxMtow_Tons:             maxMtow,
            SelectedPhase:            selectedPhase,
            PhaseReason:              phaseReason,
            Lw_dB:                    lw_dB,
            HorizDistance_km:         horizKm,
            SlantDistance_m:          detail.Distance_m,
            AircraftAlt_m:            alt_m,
            ReceiverHeight_m:         ReceiverHeight_m,
            InfluenceRadiusKm:        meta.InfluenceRadiusKm,
            PassedInfluenceFilter:    passed,
            Directivity_dB:           detail.Directivity_dB,
            DirectivityAngle_deg:     detail.DirectivityAngle_deg,
            GeometricSpreading_dB:    detail.GeometricSpreading_dB,
            AtmosphericAbsorption_dB: detail.AtmosphericAbsorption_dB,
            GroundEffect_dB:          detail.GroundEffect_dB,
            MeteoEffect_dB:           detail.MeteoEffect_dB,
            WindSpeed_mps:            meteo is not null ? windSpeed : null,
            WindDir_deg:              meteo is not null ? windDir   : null,
            TotalAttenuation_dB:      detail.TotalAttenuation_dB,
            Lp_dB:                    detail.Lp_dB,
            ComputedAtUtc:            DateTime.UtcNow
        );
    }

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

    // ─── Public parameter resolution (used by FootprintProfileService) ──────────

    /// <summary>
    /// Public wrapper around <see cref="ResolveAcousticParamsAsync"/> for external callers
    /// (e.g. <see cref="FootprintProfileService"/>).
    ///
    /// Resolves <see cref="AircraftAcousticParameters"/> for an <see cref="AircraftState"/>
    /// using the same pipeline as the noise-computation paths.
    ///
    /// <paramref name="geoAlt_m"/> must be the QNH-corrected geometric altitude (metres).
    /// </summary>
    public Task<AircraftAcousticParameters> ResolveAcousticParamsPublicAsync(
        AircraftState ac, double geoAlt_m, CancellationToken ct = default)
        => ResolveAcousticParamsAsync(ac, geoAlt_m, ct);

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
            if (ac.OnGround) continue;

            var horizKm = HaversineKm(meta.Lat, meta.Lon, ac.Latitude.Value, ac.Longitude.Value);
            // ── Canonical filter — identical to every other compute path ─────
            var geoAlt2 = CorrectBaroToGeometric(ac.BaroAltitude ?? 300.0, _metar.CurrentMeteo?.Qnh_hPa);
            if (!IsAircraftInInfluenceZone(horizKm, geoAlt2, meta.InfluenceRadiusKm)) continue;

            var acParams   = await ResolveAcousticParamsAsync(ac, geoAlt2, ct);
            var acSnapshot = new AircraftSnapshotState
            {
                LatDeg           = ac.Latitude.Value,
                LonDeg           = ac.Longitude.Value,
                Alt_m            = geoAlt2,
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
    ///
    /// <paramref name="geoAlt_m"/> is the QNH-corrected geometric altitude already computed
    /// by the caller — it is used for phase selection so all paths agree on the phase.
    /// </summary>
    private async Task<AircraftAcousticParameters> ResolveAcousticParamsAsync(
        AircraftState     ac,
        double            geoAlt_m,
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

                // Phase selection uses the QNH-corrected geometric altitude (geoAlt_m)
                // so every path agrees on takeoff / approach / en-route.
                var acSnapshot = new AircraftSnapshotState
                {
                    LatDeg           = ac.Latitude!.Value,
                    LonDeg           = ac.Longitude!.Value,
                    Alt_m            = geoAlt_m,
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
    /// Converts a barometric (QNH-referenced) altitude to a geometric (MSL) altitude.
    ///
    /// ADS-B "baro_altitude" is pressure altitude corrected to local QNH by the aircraft's
    /// altimeter setting.  When QNH ≠ 1013.25 hPa there is a systematic offset:
    ///   ΔZ ≈ (QNH − 1013.25) × 27.3 ft/hPa × 0.3048 m/ft
    ///       = (QNH − 1013.25) × 8.32 m/hPa    (International Standard Atmosphere approx.)
    ///
    /// The correction is bounded to ±300 m to prevent runaway values from bad METAR data.
    ///
    /// When QNH is not available the input altitude is returned unchanged.
    /// </summary>
    private static double CorrectBaroToGeometric(double baroAlt_m, double? qnh_hPa)
    {
        if (!qnh_hPa.HasValue) return baroAlt_m;
        const double StdQnh    = 1013.25;
        const double Scale_mPerHPa = 8.32;   // ≈ 27.3 ft/hPa × 0.3048 m/ft
        var delta = (qnh_hPa.Value - StdQnh) * Scale_mPerHPa;
        delta = Math.Clamp(delta, -300.0, 300.0);
        return baroAlt_m + delta;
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

