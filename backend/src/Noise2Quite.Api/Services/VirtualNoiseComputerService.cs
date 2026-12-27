using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Computes the noise level at every virtual noise point from the state of the aircraft at
/// one instant. Per point: keep the aircraft inside its listening cone, get the level of
/// each from <see cref="AircraftNoiseModel"/>, and add up their energies:
/// Lp_total = 10·log₁₀(Σ 10^(Lp_i/10)).
///
/// Stateless: <see cref="LiveNoiseService"/> decides when to compute and what to keep.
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
    public const double ReceiverHeight_m = 4.0;

    private readonly PointsDataService                    _points;
    private readonly NoiseDataService                     _noise;
    private readonly AircraftRegistryService           _metadata;
    private readonly MetarService                         _metar;
    private readonly AirportSwitchService                 _airports;
    private readonly AirportsDatService                   _allAirports;
    private readonly ILogger<VirtualNoiseComputerService> _log;

    public VirtualNoiseComputerService(
        PointsDataService                       points,
        NoiseDataService                        noise,
        AircraftRegistryService              metadata,
        MetarService                            metar,
        AirportSwitchService                    airports,
        AirportsDatService                      allAirports,
        ILogger<VirtualNoiseComputerService>    log)
    {
        _points    = points;
        _noise     = noise;
        _metadata  = metadata;
        _metar     = metar;
        _airports  = airports;
        _allAirports = allAirports;
        _log       = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Noise at every enabled point at each of the given instants, in the same order.
    /// Everything that does not change between two of them is resolved only once: the points,
    /// the weather, and the reference levels of each aircraft.
    /// </summary>
    /// <param name="weather">Weather of each instant, for a past period; that of now without it.</param>
    /// <param name="pointIds">Only these points.</param>
    /// <param name="place">Only this place, which is not one of the points.</param>
    public IReadOnlyList<NoiseFrame> Compute(
        IReadOnlyList<(DateTime Utc, IReadOnlyList<AircraftState> Aircraft)> instants,
        Func<DateTime, Meteo>? weather = null, IReadOnlyCollection<string>? pointIds = null, VirtualNoisePoint? place = null)
    {
        var metas  = place is null ? Metas(pointIds) : [MetaOf(place)];
        var now    = _metar.CurrentMeteo;
        var levels = new Dictionary<string, AircraftAcousticParametersV2>(StringComparer.OrdinalIgnoreCase);

        return instants.Select(instant =>
        {
            var sources = new List<Source>(instant.Aircraft.Count);
            foreach (var ac in instant.Aircraft)
            {
                if (ac.Latitude is not { } lat || ac.Longitude is not { } lon) continue;
                if (ac.OnGround && !ac.TakeoffRoll) continue;
                if (ac.BaroAltitude is null && !ac.TakeoffRoll) continue;
                sources.Add(new Source(ac, lat, lon));
            }
            var meteo = weather?.Invoke(instant.Utc) ?? now;
            return new NoiseFrame
            {
                CapturedAtUtc = instant.Utc,
                Items         = metas.Select(m => ComputePoint(m, instant.Utc, sources, meteo, levels)).ToList(),
            };
        }).ToList();
    }

    /// <summary>Changes when one of these points is added, removed or moved: older results are no longer right.</summary>
    public string PointsKey(IReadOnlyCollection<string> pointIds) => string.Join(';', Metas(pointIds).Select(m => m.Series));

    private IReadOnlyList<PointMeta> Metas(IReadOnlyCollection<string>? pointIds)
        => pointIds is null ? BuildPointMetas()
            : BuildPointMetas().Where(m => pointIds.Contains(m.Id, StringComparer.OrdinalIgnoreCase)).ToList();

    private PointNoiseLiveItem ComputePoint(
        PointMeta meta, DateTime utc, List<Source> sources, Meteo meteo,
        Dictionary<string, AircraftAcousticParametersV2> levels)
    {
        List<AircraftNoiseContribution>? heard = null;
        var energy = 0.0;

        foreach (var source in sources)
        {
            var horizKm = HaversineKm(meta.Lat, meta.Lon, source.Lat, source.Lon);
            var ac      = source.Aircraft;
            // The thrust depends on the height above the airport, the distance on that above the station.
            if (SourceHeight_m(ac, meta.Airport_m) is not { } height_m) continue;
            var above_m = AircraftHeight.AboveStation_m(height_m, meta.Airport_m, meta.Ground_m);
            if (!meta.Cone.MayHear(horizKm * 1000.0, above_m)) continue;

            if (!levels.TryGetValue(ac.Icao24, out var profile))
                levels[ac.Icao24] = profile = ProfileOf(ac.Icao24);

            var result = AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
                AircraftAcousticCalibrator.SelectAndBuild(profile, Snapshot(ac, height_m), ac.Icao24, ac.VerticalRate),
                Snapshot(ac, above_m), new Receiver
                {
                    Id = meta.Id, LatDeg = meta.Lat, LonDeg = meta.Lon, Height_m = meta.Settings.MicHeightM,
                    SoftGround = meta.Settings.SoftGroundFor(ac.VerticalRate, ac.TakeoffRoll),
                }, meteo: meteo);

            if (!meta.Cone.Hears(result.Elevation_deg, result.EmissionDistance_m)) continue;
            var level = result.Lp_dB + meta.Settings.CorrectionDb;
            if (!double.IsFinite(level) || level < AircraftAcousticParameters.MinContributionLp_dB) continue;
            energy += Math.Pow(10.0, level / 10.0);
            (heard ??= []).Add(new AircraftNoiseContribution(ac.Icao24, ac.Callsign, level, result.Distance_m));
        }

        return new PointNoiseLiveItem(
            PointId:       meta.Id,
            LpTotal_dB:    heard is null ? 0.0 : 10.0 * Math.Log10(energy),
            AircraftCount: heard?.Count ?? 0,
            CapturedAtUtc: utc,
            HasData:       heard is not null,
            Contributions: heard ?? []) { Series = meta.Series, Settings = meta.Settings };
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
        var meta = BuildPointMetas().FirstOrDefault(m =>
            string.Equals(m.Id, pointId, StringComparison.OrdinalIgnoreCase));
        if (meta is null) return null;

        // ── Step 1: geometry ─────────────────────────────────────────────────
        var horizKm = HaversineKm(meta.Lat, meta.Lon, ac.Latitude, ac.Longitude);
        // Same height above ground as the production paths
        if (SourceHeight_m(ac.BaroAltitude, ac.TakeoffRoll, meta.Airport_m) is not { } alt_m) return null;
        var above_m = AircraftHeight.AboveStation_m(alt_m, meta.Airport_m, meta.Ground_m);

        // ── Step 2: resolve acoustic parameters (same pipeline as production) ──
        string? resolvedType   = null;
        double? epndbTo        = null;
        double? epndbSl        = null;
        double? epndbAp        = null;
        double? maxMtow        = null;

        var acSnapshot = new AircraftSnapshotState
        {
            LatDeg           = ac.Latitude,
            LonDeg           = ac.Longitude,
            Alt_m            = alt_m,
            Track_deg        = ac.TrueTrack      ?? 0.0,
            GroundSpeed_mps  = ac.Velocity       ?? 0.0,
            VerticalRate_mps = ac.VerticalRate,
            Acceleration_mps2 = ac.Acceleration ?? 0.0,
            TakeoffRoll      = ac.TakeoffRoll,
        };

        var openSkyMeta = _metadata.Lookup(ac.Icao24);
        var noiseRow    = _noise.ForAircraft(openSkyMeta?.Typecode, openSkyMeta?.Model);
        var reference   = noiseRow is not null
            ? ToReference(noiseRow, openSkyMeta?.AircraftClass)
            : FallbackNoiseReference.For(openSkyMeta?.AircraftClass, openSkyMeta?.Typecode);
        var noiseDbFound = noiseRow is not null;
        var resolvedPrefix = noiseRow is null ? null
            : noiseRow.MatchedType.Equals(openSkyMeta!.Typecode?.Trim(), StringComparison.OrdinalIgnoreCase)
                ? $"typecode:{openSkyMeta.Typecode}"
                : $"model:{openSkyMeta.Model}";

        // Shown for the default classes too: these are the levels used.
        resolvedType = reference.AircraftType;
        epndbTo = reference.TakeOff_EPNdB;
        epndbSl = reference.Sideline_EPNdB;
        epndbAp = reference.Approach_EPNdB;
        maxMtow = reference.MaxMtow_Tons;

        var anp        = _noise.Tables(openSkyMeta?.Typecode, openSkyMeta?.AircraftClass);
        var calibrated = AircraftAcousticCalibrator.FromReference(reference, anp: anp);
        var phase      = PhaseSelector.SelectPhase(acSnapshot);
        var selectedPhase = phase.ToString();
        var phaseReason = phase switch
        {
            FlightPhase.Departure => $"Climbing at {ac.VerticalRate:F1} m/s, {alt_m:F0} m above ground",
            FlightPhase.Arrival   => $"Descending at {ac.VerticalRate:F1} m/s, {alt_m:F0} m above ground",
            FlightPhase.Level     => $"Level flight, {alt_m:F0} m above ground",
            _                     => "Vertical rate unknown — mean of departure and arrival",
        };
        var acParams = AircraftAcousticCalibrator.SelectAndBuild(calibrated, acSnapshot, ac.Icao24, ac.VerticalRate);
        var lw_dB = acParams.Lw_dB;

        // ── Step 3: propagation — use the SAME authoritative routine as production ──
        // Build the Cartesian frame exactly as ComputeVirtualNoiseSnapshot does.
        var receiver = new Receiver
        {
            Id       = meta.Id,
            LatDeg   = meta.Lat,
            LonDeg   = meta.Lon,
            Height_m = meta.Settings.MicHeightM,
        };

        const double ER      = 6_371_000.0;
        var latR_rad         = meta.Lat * Math.PI / 180.0;
        var dxA              = (ac.Longitude - meta.Lon) * Math.Cos(latR_rad) * ER * Math.PI / 180.0;
        var dyA              = (ac.Latitude  - meta.Lat) * ER * Math.PI / 180.0;
        var aircraftPos      = new Noise2Quite.Acoustics.Vec3(dxA, dyA, above_m);
        var receiverPos      = new Noise2Quite.Acoustics.Vec3(0.0, 0.0, meta.Settings.MicHeightM);

        var trackRad         = (ac.TrueTrack ?? 0.0) * Math.PI / 180.0;
        var speed            = ac.Velocity ?? 0.0;
        var aircraftVel      = new Noise2Quite.Acoustics.Vec3(
            speed * Math.Sin(trackRad),
            speed * Math.Cos(trackRad),
            ac.VerticalRate ?? 0.0);

        var meteo            = _metar.CurrentMeteo;

        // ── This is the single call to the authoritative routine ──
        var detail = AircraftNoiseModel.ComputeAircraftNoiseWithDetail(
            aircraftPos, aircraftVel, receiverPos, acParams, meteo.Air, meta.Settings.SoftGroundFor(ac.VerticalRate, ac.TakeoffRoll));
        var passed = meta.Cone.MayHear(horizKm * 1000.0, above_m)
                  && meta.Cone.Hears(detail.Elevation_deg, detail.Distance_m);

        return new NoiseDebugResult(
            AircraftIcao24:           ac.Icao24,
            AircraftCallsign:         ac.Callsign,
            PointId:                  meta.Id,
            PointName:                meta.Name,
            ResolvedViaPrefix:        resolvedPrefix,
            ResolvedAircraftType:     resolvedType,
            NoiseDbFound:             noiseDbFound,
            DirectiveType:            anp?.Description,
            Epndb_TakeOff:            epndbTo,
            Epndb_Sideline:           epndbSl,
            Epndb_Approach:           epndbAp,
            MaxMtow_Tons:             maxMtow,
            SelectedPhase:            selectedPhase,
            PhaseReason:              phaseReason,
            Lw_dB:                    lw_dB,
            HorizDistance_km:         horizKm,
            SlantDistance_m:          Vec3.Norm(Vec3.Sub(receiverPos, aircraftPos)),
            SoundDelay_s:             detail.SoundDelay_s,
            EmissionDistance_m:       detail.Distance_m,
            AircraftAlt_m:            above_m,
            ReceiverHeight_m:         meta.Settings.MicHeightM,
            Elevation_deg:            detail.Elevation_deg,
            ConeHalfAngleDeg:         meta.Cone.HalfAngle_deg,
            InfluenceRadiusKm:        meta.Cone.Length_km,
            PassedInfluenceFilter:    passed,
            Directivity_dB:           detail.Directivity_dB,
            DirectivityAngle_deg:     detail.DirectivityAngle_deg,
            GeometricSpreading_dB:    detail.GeometricSpreading_dB,
            AtmosphericAbsorption_dB: detail.AtmosphericAbsorption_dB,
            GroundEffect_dB:          detail.GroundEffect_dB,
            Temperature_C:            meteo.Temperature_C,
            RelativeHumidity_pct:     meteo.RelativeHumidity_pct,
            TotalAttenuation_dB:      detail.TotalAttenuation_dB,
            Lp_dB:                    detail.Lp_dB + meta.Settings.CorrectionDb,
            ComputedAtUtc:            DateTime.UtcNow
        );
    }

    // ─── Public parameter resolution (used by FootprintProfileService) ──────────

    /// <summary>
    /// Acoustic parameters of an aircraft for the footprint, resolved as for the points.
    /// <paramref name="height_m"/> comes from <see cref="GroundElevation_m"/>.
    /// </summary>
    public AircraftAcousticParameters ResolveAcousticParams(AircraftState ac, double height_m)
        => AircraftAcousticCalibrator.SelectAndBuild(
            ProfileOf(ac.Icao24), Snapshot(ac, height_m), ac.Icao24, ac.VerticalRate);

    /// <summary>
    /// Height of the source: a rolling aircraft reports no usable altitude. Null when the
    /// altitude is unknown: the noise cannot be computed, and a guess would be a false overflight.
    /// </summary>
    private static double? SourceHeight_m(double? altitude_m, bool takeoffRoll, double ground_m)
        => takeoffRoll ? AircraftHeight.Min_m
         : altitude_m is { } altitude ? AircraftHeight.AboveGround_m(altitude, ground_m)
         : null;

    private static double? SourceHeight_m(AircraftState ac, double ground_m)
        => SourceHeight_m(ac.BaroAltitude, ac.TakeoffRoll, ground_m);

    /// <summary>
    /// Ground (m above sea level) around a place: that of the airport nearest to it, which need not
    /// be the one shown.
    /// </summary>
    public double GroundElevation_m(double lat, double lon)
        => _allAirports.NearestElevation_m(lat, lon) ?? _airports.Current.ElevationM;

    // ─── Private ──────────────────────────────────────────────────────────────

    /// <summary>
    /// Noise of the aircraft: the tables of the directive when it or a close type has them (<see cref="NoiseDataService.Tables"/>),
    /// else certified levels, from its ICAO designator (see <see cref="CertifiedTypes"/>)
    /// or its exact model name, else those of its class (<see cref="FallbackNoiseReference"/>).
    /// The callsign is never used: it says nothing about the type.
    /// </summary>
    private AircraftAcousticParametersV2 ProfileOf(string icao24)
    {
        var meta      = _metadata.Lookup(icao24);
        var row       = _noise.ForAircraft(meta?.Typecode, meta?.Model);
        var reference = row is not null ? ToReference(row, meta?.AircraftClass) : FallbackNoiseReference.For(meta?.AircraftClass, meta?.Typecode);

        _log.LogDebug("[NoiseComputer] {Icao24} (typecode={T}) uses the levels of '{Type}'.",
            icao24, meta?.Typecode, reference.AircraftType);
        return AircraftAcousticCalibrator.FromReference(reference, anp: _noise.Tables(meta?.Typecode, meta?.AircraftClass));
    }

    private static AircraftSnapshotState Snapshot(AircraftState ac, double height_m) => new()
    {
        LatDeg           = ac.Latitude!.Value,
        LonDeg           = ac.Longitude!.Value,
        Alt_m            = height_m,
        Track_deg        = ac.TrueTrack ?? 0.0,
        GroundSpeed_mps  = ac.Velocity  ?? 0.0,
        VerticalRate_mps = ac.VerticalRate,
        Acceleration_mps2 = ac.Acceleration ?? 0.0,
        TakeoffRoll      = ac.TakeoffRoll,
    };

    private static AircraftNoiseReference ToReference(NoiseDataResponse row, string? icaoClass) => new()
    {
        AircraftType   = row.MatchedType,
        TakeOff_EPNdB  = row.AvgTakeoffEpndb,
        Sideline_EPNdB = row.AvgSidelineEpndb,
        Approach_EPNdB = row.AvgApproachEpndb,
        MaxMtow_Tons   = row.MaxMtowTonnes,
        SamplesCount   = row.SampleCount,
        IsPropeller    = FallbackNoiseReference.IsPropeller(icaoClass),
    };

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
    /// Builds the current list of active point metadata directly from
    /// <see cref="PointsDataService"/>.  Called on every noise-computation
    /// cycle so CRUD changes are reflected immediately without restart.
    ///
    /// Only <c>Enabled = true</c> points are included.
    /// </summary>
    private IReadOnlyList<PointMeta> BuildPointMetas()
        => _points.GetAllRaw().Where(p => p.Enabled).Select(MetaOf).ToList();

    private PointMeta MetaOf(VirtualNoisePoint p)
    {
        var cone      = _points.ConeOf(p);
        var airport_m = GroundElevation_m(p.Lat, p.Lon);
        return new PointMeta(
            Id:               p.Id,
            Name:             p.Name,
            Lat:              p.Lat,
            Lon:              p.Lon,
            Airport_m:        airport_m,
            Ground_m:         p.GroundM ?? airport_m,
            Cone:             cone,
            Settings:         p.Settings,
            Series:           NoiseSeries.Of(_airports.Current.Icao, p, cone));
    }

    // ─── Inner types ──────────────────────────────────────────────────────────

    /// <summary>An aircraft that makes noise, with its height above ground.</summary>
    private readonly record struct Source(AircraftState Aircraft, double Lat, double Lon);

    private sealed record PointMeta(
        string Id,
        string Name,
        double Lat,
        double Lon,
        double Airport_m,
        double Ground_m,
        ListeningCone Cone,
        StationSettings Settings,
        string Series);
}

