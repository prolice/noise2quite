namespace Noise2Quite.Acoustics;

// ─── Computation mode ─────────────────────────────────────────────────────────

/// <summary>
/// Controls which geometric-spreading formula is used inside
/// <see cref="AircraftNoiseModel"/>.
///
/// <list type="bullet">
///   <item><description>
///     <b>LegacyPhpMode</b> — original PHP port.
///     Geometric spreading: <c>20·log10(d) + 11</c>  (absolute, assumes true Lw).
///     Use this when <see cref="AircraftAcousticParameters.Lw_dB"/> really is a
///     sound-power level (dB re 1 pW, free-field spherical spreading from a point source).
///   </description></item>
///   <item><description>
///     <b>CalibratedEpnDbMode</b> — physics-correct path for EPNdB-derived source levels.
///     Geometric spreading: <c>20·log10(d / r_ref)</c>  (relative to the ICAO
///     certification measurement distance <c>r_ref</c>).
///     The "Lw" stored in <see cref="AircraftAcousticParameters.Lw_dB"/> in this mode
///     is actually <em>Lp at the reference point</em> back-calculated from EPNdB,
///     so the spreading term must be relative, not absolute.
///     Requires <see cref="AircraftAcousticParameters.ReferenceDistance_m"/> ≠ null.
///   </description></item>
/// </list>
/// </summary>
public enum NoiseComputationMode
{
    /// <summary>Original PHP port — absolute 20·log10(d)+11 spreading (true Lw path).</summary>
    LegacyPhpMode,

    /// <summary>EPNdB-calibrated path — relative 20·log10(d/r_ref) spreading.</summary>
    CalibratedEpnDbMode,
}

// ─── Input models ─────────────────────────────────────────────────────────────

/// <summary>
/// Acoustic certification reference data for one aircraft type.
/// Sourced from noise_raw.csv (EPNdB levels from the official certification database).
/// </summary>
public sealed class AircraftNoiseReference
{
    /// <summary>ICAO type designator or full type name (e.g. "B738", "Boeing 737-800").</summary>
    public required string AircraftType       { get; init; }

    /// <summary>Certified take-off noise level (EPNdB).</summary>
    public double TakeOff_EPNdB  { get; init; }

    /// <summary>Certified sideline noise level (EPNdB).</summary>
    public double Sideline_EPNdB { get; init; }

    /// <summary>Certified approach noise level (EPNdB).</summary>
    public double Approach_EPNdB { get; init; }

    /// <summary>Maximum take-off weight (metric tonnes).</summary>
    public double MaxMtow_Tons   { get; init; }

    /// <summary>Propeller aircraft are about as loud ahead as behind, unlike jets.</summary>
    public bool   IsPropeller    { get; init; }

    /// <summary>Number of certification samples from which the averages are derived.</summary>
    public int    SamplesCount   { get; init; }
}

/// <summary>
/// Physics parameters fed into the acoustic propagation model for one aircraft.
/// Can be constructed directly or via
/// <see cref="AircraftAcousticParameters.FromReference"/>.
/// </summary>
public sealed class AircraftAcousticParameters
{
    // ── Source level ───────────────────────────────────────────────────────────

    /// <summary>
    /// Source level at origin (dB).
    ///
    /// Interpretation depends on <see cref="ComputationMode"/>:
    /// <list type="bullet">
    ///   <item><description>
    ///     <b>LegacyPhpMode</b>: true sound-power level Lw (dB re 1 pW).
    ///     Typical commercial jet at takeoff: 140–160 dB.
    ///   </description></item>
    ///   <item><description>
    ///     <b>CalibratedEpnDbMode</b>: back-calculated Lp at the ICAO reference
    ///     microphone distance (<see cref="ReferenceDistance_m"/>).
    ///     Produced by <see cref="AircraftAcousticCalibrator.FromReference"/>.
    ///   </description></item>
    /// </list>
    /// </summary>
    public double Lw_dB { get; init; } = 140.0;

    /// <summary>
    /// Computation mode that governs the geometric-spreading formula.
    /// See <see cref="NoiseComputationMode"/> for a full description.
    /// </summary>
    public NoiseComputationMode ComputationMode { get; init; } = NoiseComputationMode.LegacyPhpMode;

    /// <summary>
    /// ICAO certification reference distance (metres) used in
    /// <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>.
    ///
    /// Must be non-null when <see cref="ComputationMode"/> is
    /// <see cref="NoiseComputationMode.CalibratedEpnDbMode"/>.
    /// Set by <see cref="AircraftAcousticCalibrator.SelectAndBuild"/>.
    ///
    /// Typical values (from ICAO Annex 16):
    ///   450 m — takeoff / sideline microphones
    ///   120 m — approach microphone
    /// </summary>
    public double? ReferenceDistance_m { get; init; }

    /// <summary>
    /// Level by distance from the tables of the directive, at the current thrust. When set, it
    /// replaces the spreading and the average absorption computed from <see cref="Lw_dB"/>, which
    /// is then the level it gives at <see cref="ReferenceDistance_m"/>.
    /// </summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public NoiseCurve? Curve { get; init; }

    // ── Propagation parameters ─────────────────────────────────────────────────

    /// <summary>
    /// Share of the takeoff-roll directivity to apply: 1 while rolling, fading to 0 as the
    /// aircraft climbs, 0 otherwise. See <see cref="AircraftNoiseModel.RollDirectivity_dB"/>.
    /// </summary>
    public double RollDirectivity { get; init; }

    /// <summary>
    /// Share of the climb directivity to apply, from 0 to 1. With <see cref="RollDirectivity"/>
    /// it never exceeds 1. See <see cref="AircraftNoiseModel.ClimbDirectivity_dB"/>.
    /// </summary>
    public double ClimbDirectivity { get; init; }

    /// <summary>Optional aircraft identifier (ICAO24 or type).</summary>
    public string? AircraftId { get; init; }

    // ── Constants ─────────────────────────────────────────────────────────────

    /// <summary>
    /// Per-aircraft Lp contributions below this threshold (dB) are skipped
    /// during energetic summation.  Prevents sub-audible distant aircraft
    /// from artificially inflating the aggregate level.
    /// Physical basis: 10 dB ≈ threshold of very quiet rural environment.
    /// </summary>
    public const double MinContributionLp_dB = 10.0;

    // ── Legacy factory ────────────────────────────────────────────────────────

    /// <summary>
    /// [LEGACY] Constructs acoustic parameters from certification data using a
    /// simple additive offset (EPNdB + constant → Lw_dB).
    ///
    /// <para>
    /// This factory sets <see cref="ComputationMode"/> =
    /// <see cref="NoiseComputationMode.LegacyPhpMode"/> and uses the absolute
    /// spreading formula <c>20·log10(d) + 11</c>.  The EPNdB → Lw mapping is a
    /// coarse empirical constant that does NOT correctly account for the ICAO
    /// measurement geometry.
    /// </para>
    ///
    /// <para>
    /// Prefer <see cref="AircraftAcousticCalibrator.FromReference"/> +
    /// <see cref="AircraftAcousticCalibrator.SelectAndBuild"/> for all new code.
    /// This method is retained for backward compatibility.
    /// </para>
    /// </summary>
    /// <param name="reference">Certification reference row.</param>
    /// <param name="phase">"takeoff" | "sideline" | "approach"</param>
    /// <param name="epndbToLwOffset">
    ///   Empirical offset added to the EPNdB value to derive Lw_dB.  Default 50 dB.
    /// </param>
    [Obsolete("Use AircraftAcousticCalibrator.FromReference + SelectAndBuild instead.")]
    public static AircraftAcousticParameters FromReference(
        AircraftNoiseReference reference,
        string phase             = "takeoff",
        double epndbToLwOffset   = 50.0)
    {
        var epndb = phase.ToLowerInvariant() switch
        {
            "sideline" => reference.Sideline_EPNdB,
            "approach" => reference.Approach_EPNdB,
            _          => reference.TakeOff_EPNdB,
        };

        return new AircraftAcousticParameters
        {
            AircraftId        = reference.AircraftType,
            Lw_dB             = epndb + epndbToLwOffset,
            ComputationMode   = NoiseComputationMode.LegacyPhpMode,
            ReferenceDistance_m = null,
        };
    }
}

/// <summary>
/// Aircraft position and kinematic state at one instant in time.
/// Sourced from ADS-B / OpenSky state vectors.
/// </summary>
public sealed class AircraftSnapshotState
{
    /// <summary>Geodetic latitude (decimal degrees, WGS-84).</summary>
    public double LatDeg          { get; init; }

    /// <summary>Geodetic longitude (decimal degrees, WGS-84).</summary>
    public double LonDeg          { get; init; }

    /// <summary>
    /// Height above ground (metres). Not an altitude above sea level: the ground
    /// elevation must already be subtracted, see <see cref="AircraftHeight"/>.
    /// </summary>
    public double Alt_m           { get; init; }

    /// <summary>True track over ground (degrees, 0 = North, clockwise).</summary>
    public double Track_deg       { get; init; }

    /// <summary>Ground speed (m/s).</summary>
    public double GroundSpeed_mps { get; init; }

    /// <summary>
    /// Vertical rate (m/s, positive = climbing, negative = descending).
    /// Optional — used by <see cref="AircraftNoiseModel"/> to construct the
    /// full 3-D velocity vector for directivity angle computation.
    /// When null the velocity is treated as purely horizontal.
    /// </summary>
    public double? VerticalRate_mps { get; init; }

    /// <summary>Change of the ground speed (m/s²). It takes thrust, see <see cref="AnpAircraft.DepartureThrust_lb"/>. Zero when unknown.</summary>
    public double Acceleration_mps2 { get; init; }

    /// <summary>On the runway at takeoff power, before lift-off.</summary>
    public bool TakeoffRoll { get; init; }
}

/// <summary>Noise receiver (a monitoring point on the ground).</summary>
public sealed class Receiver
{
    /// <summary>Unique identifier for this receiver.</summary>
    public required string Id     { get; init; }

    /// <summary>Share of the lateral attenuation that applies: 1 over soft ground, 0 over hard ground.</summary>
    public double SoftGround      { get; init; } = 1.0;

    /// <summary>Geodetic latitude (decimal degrees, WGS-84).</summary>
    public double LatDeg          { get; init; }

    /// <summary>Geodetic longitude (decimal degrees, WGS-84).</summary>
    public double LonDeg          { get; init; }

    /// <summary>Microphone height above ground (metres). Default 1.5 m.</summary>
    public double Height_m        { get; init; } = 1.5;
}

/// <summary>Meteorological conditions at the time of the snapshot.</summary>
public sealed class Meteo
{
    /// <summary>Air temperature (°C). Null when unknown.</summary>
    public double? Temperature_C { get; init; }

    /// <summary>Relative humidity (%). Null when unknown.</summary>
    public double? RelativeHumidity_pct { get; init; }

    /// <summary>
    /// Station QNH pressure (hPa).  Used to correct ADS-B barometric altitude to
    /// geometric (MSL) altitude.  Null when METAR data is unavailable.
    /// </summary>
    public double? Qnh_hPa      { get; init; }

    private AirAbsorption? _air;

    /// <summary>Absorption of the air, from the average atmosphere of Doc 29 when the weather is unknown.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public AirAbsorption Air => _air ??= Temperature_C is { } t && RelativeHumidity_pct is { } h
        ? AirAbsorption.For(t, h, Qnh_hPa ?? 1013.25)
        : AirAbsorption.Standard;
}

// ─── Output models ────────────────────────────────────────────────────────────

/// <summary>
/// Sound pressure level computed at one receiver from one aircraft.
/// </summary>
public sealed class NoiseAtReceiverResult
{
    /// <summary>Receiver identifier.</summary>
    public required string ReceiverId       { get; init; }

    /// <summary>Aircraft identifier (ICAO24 or type).</summary>
    public string?         AircraftId       { get; init; }

    /// <summary>Computed sound-pressure level at the receiver (dB re 20 µPa).</summary>
    public double          Lp_dB           { get; init; }

    /// <summary>Slant distance from aircraft to receiver (metres).</summary>
    public double          Distance_m      { get; init; }

    /// <summary>Slant distance from where the sound now heard was emitted (metres).</summary>
    public double          EmissionDistance_m { get; init; }

    /// <summary>Angle above the horizon the sound arrives from (degrees).</summary>
    public double          Elevation_deg   { get; init; }

    /// <summary>Receiver latitude (decimal degrees).</summary>
    public double          ReceiverLatDeg  { get; init; }

    /// <summary>Receiver longitude (decimal degrees).</summary>
    public double          ReceiverLonDeg  { get; init; }

    /// <summary>Aircraft latitude at the time of the snapshot (decimal degrees).</summary>
    public double          SnapshotLatDeg  { get; init; }

    /// <summary>Aircraft longitude at the time of the snapshot (decimal degrees).</summary>
    public double          SnapshotLonDeg  { get; init; }
}

/// <summary>
/// Aggregated noise result at one receiver from all aircraft in a traffic snapshot.
/// </summary>
public sealed class ReceiverNoiseAggregate
{
    /// <summary>The receiver for which noise was computed.</summary>
    public required Receiver                       Receiver { get; init; }

    /// <summary>Per-aircraft contributions.</summary>
    public required IReadOnlyList<NoiseAtReceiverResult> Details { get; init; }

    /// <summary>
    /// Energetic sum of all per-aircraft contributions (dB).
    /// Computed as: 10 · log₁₀(Σ 10^(Lp_i / 10)).
    /// </summary>
    public double                                  LpTotal_dB { get; init; }
}

/// <summary>
/// One entry in a multi-aircraft traffic snapshot:
/// acoustic parameters paired with the current kinematic state.
/// </summary>
public sealed class TrafficEntry
{
    /// <summary>Source-level and propagation parameters for this aircraft.</summary>
    public required AircraftAcousticParameters Aircraft { get; init; }

    /// <summary>Current position and velocity.</summary>
    public required AircraftSnapshotState      Snapshot { get; init; }
}

