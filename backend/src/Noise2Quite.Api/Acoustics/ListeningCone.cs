namespace Noise2Quite.Acoustics;

/// <summary>
/// What a station listens to: a vertical cone with its tip at the microphone. An aircraft
/// counts when its sound arrives from inside the cone and from no farther than its length.
///
/// The microphone itself hears all around. The cone is the part of the sky where a measurement
/// can be trusted: lower down, buildings, ground and other noises distort it. For a real microphone,
/// ISO 20906 (4.2) asks for a clear view from 20° above the horizon according to the UK CAA, so a
/// half-angle of 70°. The default here is wider, 80°: nothing hides an aircraft from a computed
/// station, and at 70° some of them lost whole days of landings. The cone never changes the level
/// of an aircraft it lets in. See docs/review/ACOUSTIC_REVIEW.md.
/// </summary>
/// <param name="HalfAngle_deg">Angle between the vertical and the side: 90 is the whole sky.</param>
/// <param name="Length_km">Longest straight-line distance to the aircraft.</param>
public readonly record struct ListeningCone(double HalfAngle_deg, double Length_km)
{
    public const double DefaultHalfAngle_deg = 80.0, NarrowestHalfAngle_deg = 5.0, WidestHalfAngle_deg = 90.0;
    public const double Longest_km = 50.0;

    /// <summary>Higher traffic is only passing by and is never counted.</summary>
    public const double Ceiling_m = 15_000.0;

    /// <param name="elevation_deg">Angle above the horizon the sound arrives from.</param>
    /// <param name="distance_m">Straight-line distance to where the sound was emitted.</param>
    public bool Hears(double elevation_deg, double distance_m)
        => distance_m <= Length_km * 1000.0 && elevation_deg >= 90.0 - HalfAngle_deg;

    /// <summary>On the ground, further than this (m) no aircraft can be heard: see <see cref="MayHear"/>.</summary>
    public double Reach_m => 2.0 * Length_km * 1000.0;

    /// <summary>
    /// False when the aircraft is surely out of the cone, seen from where it is now. Since it
    /// flies slower than sound, it was at most twice as close when it emitted the sound.
    /// </summary>
    public bool MayHear(double horizontal_m, double height_m)
        => height_m <= Ceiling_m
        && Math.Sqrt(horizontal_m * horizontal_m + height_m * height_m) <= Reach_m;
}
