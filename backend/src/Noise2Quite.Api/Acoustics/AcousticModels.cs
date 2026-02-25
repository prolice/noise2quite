namespace Noise2Quite.Acoustics;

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
    /// <summary>
    /// Baseline sound-power level at source (dB re 1 pW).
    /// Typical commercial jet: 140–160 dB.
    /// </summary>
    public double  Lw_dB             { get; init; } = 140.0;

    /// <summary>
    /// Maximum directivity gain towards the rear arc (dB).
    /// Default 6 dB (same as PHP model).
    /// </summary>
    public double  DirectivityMax_dB { get; init; } = 6.0;

    /// <summary>
    /// Atmospheric absorption coefficient (dB/m).
    /// PHP model default: 0.5 dB/km → 0.0005 dB/m.
    /// </summary>
    public double  Alpha_dB_per_m    { get; init; } = 0.0005;

    /// <summary>
    /// Ground absorption coefficient [0, 1].
    /// 0 = hard ground (max reflection), 1 = fully absorbing.
    /// </summary>
    public double  GroundAbsCoeff    { get; init; } = 0.7;

    /// <summary>Optional aircraft identifier (ICAO24 or type).</summary>
    public string? AircraftId        { get; init; }

    // ── Factory ───────────────────────────────────────────────────────────────

    /// <summary>
    /// Constructs acoustic parameters from a certification noise reference.
    ///
    /// EPNdB → Lw_dB mapping strategy (placeholder — can be refined with a
    /// physics-based emission model when better data are available):
    ///
    ///   Lw_dB ≈ EPNdB_phase + EpndbToLwOffset
    ///
    /// The offset (default 50 dB) is a coarse empirical constant that accounts for
    /// the difference between EPNdB (perceived, weighted, integrated over time) and
    /// the instantaneous broad-band sound-power level in dB.
    ///
    /// Replace <paramref name="epndbToLwOffset"/> with a MTOW-based lookup table
    /// or a regression model once more accurate calibration data are available.
    /// </summary>
    /// <param name="reference">Certification reference row.</param>
    /// <param name="phase">"takeoff" | "sideline" | "approach"</param>
    /// <param name="epndbToLwOffset">
    ///   Empirical offset added to the EPNdB value to derive Lw_dB.
    ///   Default 50 dB.
    /// </param>
    public static AircraftAcousticParameters FromReference(
        AircraftNoiseReference reference,
        string phase               = "takeoff",
        double epndbToLwOffset     = 50.0,
        double directivityMax_dB   = 6.0,
        double alpha_dB_per_m      = 0.0005,
        double groundAbsCoeff      = 0.7)
    {
        var epndb = phase.ToLowerInvariant() switch
        {
            "sideline" => reference.Sideline_EPNdB,
            "approach" => reference.Approach_EPNdB,
            _          => reference.TakeOff_EPNdB,   // default: takeoff
        };

        // ⚠ Placeholder mapping — document the calibration gap clearly:
        // EPNdB is a perceived, A-weighted, time-integrated metric;
        // Lw_dB is an instantaneous broad-band sound power level.
        // The simple additive offset below is intentionally conservative.
        // TODO: replace with a proper emission model (e.g. ANP database lookup).
        var lw = epndb + epndbToLwOffset;

        return new AircraftAcousticParameters
        {
            AircraftId        = reference.AircraftType,
            Lw_dB             = lw,
            DirectivityMax_dB = directivityMax_dB,
            Alpha_dB_per_m    = alpha_dB_per_m,
            GroundAbsCoeff    = groundAbsCoeff,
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
    public double LatDeg         { get; init; }

    /// <summary>Geodetic longitude (decimal degrees, WGS-84).</summary>
    public double LonDeg         { get; init; }

    /// <summary>Barometric altitude above MSL (metres).</summary>
    public double Alt_m          { get; init; }

    /// <summary>True track over ground (degrees, 0 = North, clockwise).</summary>
    public double Track_deg      { get; init; }

    /// <summary>Ground speed (m/s).</summary>
    public double GroundSpeed_mps { get; init; }
}

/// <summary>Noise receiver (a monitoring point on the ground).</summary>
public sealed class Receiver
{
    /// <summary>Unique identifier for this receiver.</summary>
    public required string Id     { get; init; }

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
    /// <summary>Wind speed at 10 m height (m/s).</summary>
    public double WindSpeed_mps { get; init; }

    /// <summary>
    /// Meteorological wind direction (degrees, FROM which the wind blows, 0 = North).
    /// </summary>
    public double WindDir_deg   { get; init; }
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

    /// <summary>Receiver latitude (decimal degrees).</summary>
    public double          ReceiverLatDeg  { get; init; }

    /// <summary>Receiver longitude (decimal degrees).</summary>
    public double          ReceiverLonDeg  { get; init; }

    /// <summary>Aircraft latitude at the time of the snapshot (decimal degrees).</summary>
    public double          SnapshotLatDeg  { get; init; }

    /// <summary>Aircraft longitude at the time of the snapshot (decimal degrees).</summary>
    public double          SnapshotLonDeg  { get; init; }

    /// <summary>Wind speed used in this calculation (m/s).</summary>
    public double          WindSpeed_mps   { get; init; }

    /// <summary>Wind direction used in this calculation (degrees FROM).</summary>
    public double          WindDir_deg     { get; init; }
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

