namespace Noise2Quite.Acoustics;

/// <summary>
/// Engine thrust of a jet that is not climbing away, from its track, and what it adds to the
/// certified approach level.
///
/// ADS-B does not give the thrust. It is what balances drag and weight at a constant speed:
/// Directive (EU) 2015/996, appendix B, eq. B-12 and B-25, the method of ECAC Doc 29. Every
/// number below is a median over the 85 certified jets of its appendix I (the ANP database),
/// so no figure per type is needed.
///
/// The acceleration is left out here, and counted for departures in <see cref="AnpAircraft.DepartureThrust_lb"/>. On recorded flights around Charleroi it changed the level by
/// less than 0.4 dB in 95 % of the level flight samples.
/// </summary>
public static class ThrustEstimate
{
    /// <summary>
    /// Weight per engine over maximum sea-level thrust, at 90 % of the maximum landing weight.
    /// </summary>
    public const double WeightOverThrust = 2.5;

    /// <summary>Share of the maximum thrust on a 3° approach, where the certified level is measured.</summary>
    public const double ApproachShare = 0.16;

    // Ground speed (m/s) → drag over lift. The coefficients are those of the directive for flaps
    // fully out with the gear down, 15°, 5°, 1° and retracted. The speeds are an assumption, close to
    // the default approach of the A320: 140, 160, 180, 200 and 230 kt.
    private static readonly (double X, double Y)[] DragOverLiftBySpeed =
        [(72, 0.120), (82, 0.093), (93, 0.080), (103, 0.068), (118, 0.062)];

    // Share of maximum thrust → LAmax above the approach level (dB). The same from 300 m to
    // 1 900 m within 1 dB, so the distance does not matter.
    private static readonly (double X, double Y)[] GainByShare =
        [(ApproachShare, 0), (0.20, 0.3), (0.25, 1.1), (0.30, 1.9), (0.35, 2.9), (0.40, 4.2),
         (0.50, 6.3), (0.60, 8.3), (0.70, 10.4), (0.80, 12.2), (0.90, 13.6)];

    /// <summary>Drag over lift for the flaps an airliner usually has at this ground speed.</summary>
    public static double DragOverLift(double groundSpeed_mps) => Interpolate(DragOverLiftBySpeed, groundSpeed_mps);

    /// <summary>
    /// Corrected net thrust per engine, as a share of its maximum at sea level. Zero when the
    /// aircraft would need none. The height above ground stands for the altitude.
    /// </summary>
    public static double Share(double groundSpeed_mps, double verticalRate_mps, double height_m)
    {
        var gradient = verticalRate_mps / Math.Max(groundSpeed_mps, 1.0);
        var pressure = Math.Pow(1.0 - 2.25577e-5 * Math.Clamp(height_m, 0.0, 11_000.0), 5.25588);   // ICAO atmosphere
        return Math.Max(0.0, WeightOverThrust * (DragOverLift(groundSpeed_mps) + gradient) / pressure);
    }

    /// <summary>
    /// What a thrust adds to the approach level (dB). Never negative: below the approach thrust
    /// the airframe makes most of the noise and the tables are flat.
    /// </summary>
    public static double Gain_dB(double share) => Interpolate(GainByShare, share);

    private static double Interpolate((double X, double Y)[] curve, double x)
    {
        if (x <= curve[0].X) return curve[0].Y;
        for (var i = 1; i < curve.Length; i++)
        {
            if (x > curve[i].X) continue;
            var (a, b) = (curve[i - 1], curve[i]);
            return a.Y + (b.Y - a.Y) * (x - a.X) / (b.X - a.X);
        }
        return curve[^1].Y;
    }
}
