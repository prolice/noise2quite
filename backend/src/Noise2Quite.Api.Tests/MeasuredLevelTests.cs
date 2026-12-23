using Noise2Quite.Acoustics;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// The model against published levels: the loudest moment (LAmax, dB(A)) of an aircraft passing
/// overhead. Each type uses its own certified averages from noise_raw.csv.
///
/// Known gap, not covered here: one Dutch test flight of a 737-800, level at 1 830 m, was measured
/// 3 to 4 dB above the official method, so above this model too.
/// </summary>
public class MeasuredLevelTests
{
    private const double Climb = 8, Descent = -3.5;

    [Theory]
    // EASA ANP database, average over the departure thrusts of the table, quoted by
    // https://encyclopedia.pub/entry/history/compare_revision/16597/-1
    [InlineData("737 MAX 8", 81.5, 88.0, 94.1, 122,  Climb, 90.1)]
    [InlineData("737 MAX 8", 81.5, 88.0, 94.1, 671,  Climb, 71.9)]
    [InlineData("737 MAX 8", 81.5, 88.0, 94.1, 2286, Climb, 55.6)]
    [InlineData("A320-211",  84.4, 93.9, 96.0, 122,  Climb, 95.6)]
    [InlineData("A320-211",  84.4, 93.9, 96.0, 732,  Climb, 73.4)]
    [InlineData("A320-211",  84.4, 93.9, 96.0, 1981, Climb, 60.2)]
    // Average of 19 departures 8.5 km from brake release, Manchester (Filippone et al., 2019).
    // The height was not published: 650 m is an assumption.
    [InlineData("737-800",   85.1, 93.7, 96.3, 650,  Climb, 75.8)]
    // Average arrival at Spellbrook, about 6 km from Stansted (2022): 330 m on a 3° slope.
    [InlineData("737-800",   85.1, 93.7, 96.3, 330,  Descent, 73.0)]
    public void OverheadPass_MatchesPublishedLevel(
        string type, double flyover, double lateral, double approach, double height, double verticalRate, double expected)
    {
        var profile = AircraftAcousticCalibrator.FromReference(new AircraftNoiseReference
        {
            AircraftType = type, TakeOff_EPNdB = flyover, Sideline_EPNdB = lateral, Approach_EPNdB = approach, MaxMtow_Tons = 79,
        });
        var state  = new AircraftSnapshotState { Alt_m = height, VerticalRate_mps = verticalRate };
        var source = AircraftAcousticCalibrator.SelectAndBuild(profile, state, type);
        var peak   = Enumerable.Range(-150, 301).Max(i => AircraftNoiseModel.ComputeAircraftNoiseWithDetail(
            new Vec3(0, i * 20, height), new Vec3(0, 85, verticalRate), new Vec3(0, 0, 1.2), source, AirAbsorption.Standard).Lp_dB);

        Assert.InRange(peak, expected - 3, expected + 3);
    }

    [Theory]
    // LAmax of Directive (EU) 2015/996, appendix I, table I-9, at the thrust given by its eq. B-12
    // for 90 % of the maximum landing weight: 5° of flaps up to 1 830 m, none at 3 000 m.
    [InlineData("737-800",  85.1, 93.7, 96.3, 600,  93,  69.7)]
    [InlineData("737-800",  85.1, 93.7, 96.3, 1830, 93,  55.7)]
    [InlineData("737-800",  85.1, 93.7, 96.3, 3000, 118, 48.3)]
    [InlineData("A320-211", 84.4, 93.9, 96.0, 600,  93,  67.5)]
    [InlineData("A320-211", 84.4, 93.9, 96.0, 1830, 93,  53.3)]
    [InlineData("A320-211", 84.4, 93.9, 96.0, 3000, 118, 45.7)]
    [InlineData("A321-232", 86.0, 94.2, 95.5, 600,  93,  68.0)]
    [InlineData("A321-232", 86.0, 94.2, 95.5, 1830, 93,  53.2)]
    [InlineData("A321-232", 86.0, 94.2, 95.5, 3000, 118, 45.0)]
    [InlineData("ERJ-190",  83.4, 92.2, 92.3, 600,  93,  67.6)]
    [InlineData("ERJ-190",  83.4, 92.2, 92.3, 1830, 93,  54.1)]
    [InlineData("ERJ-190",  83.4, 92.2, 92.3, 3000, 118, 46.6)]
    [InlineData("A330-343", 89.0, 97.3, 97.0, 600,  93,  72.3)]
    [InlineData("A330-343", 89.0, 97.3, 97.0, 1830, 93,  58.6)]
    [InlineData("A330-343", 89.0, 97.3, 97.0, 3000, 118, 50.6)]
    public void LevelFlight_StaysJustBelowTheOfficialMethod(
        string type, double flyover, double lateral, double approach, double height, double speed, double expected)
    {
        var profile = AircraftAcousticCalibrator.FromReference(new AircraftNoiseReference
        {
            AircraftType = type, TakeOff_EPNdB = flyover, Sideline_EPNdB = lateral, Approach_EPNdB = approach, MaxMtow_Tons = 79,
        });
        var state  = new AircraftSnapshotState { Alt_m = height, GroundSpeed_mps = speed, VerticalRate_mps = 0 };
        var source = AircraftAcousticCalibrator.SelectAndBuild(profile, state, type);
        var peak   = Enumerable.Range(-150, 301).Max(i => AircraftNoiseModel.ComputeAircraftNoiseWithDetail(
            new Vec3(0, i * 20, height), new Vec3(0, speed, 0), new Vec3(0, 0, 1.2), source, AirAbsorption.Standard).Lp_dB);

        // The model stays 0.5 to 5.5 dB lower, by the same amount at every height: this comes from
        // the approach level it starts from, not from the thrust.
        Assert.InRange(peak, expected - 5.5, expected);
    }

    [Fact]
    public void Climb_RisesAndFallsLikeTheRecordedDepartures()
    {
        // Mean of the 17 readable curves of the same Manchester departures, 5, 10 and 15 s before
        // and after the loudest moment, relative to it. Digitised from fig. 9 of the paper.
        // Only the shape is tested: when each aircraft was overhead was not published.
        (int Second, double Level)[] recorded =
            [(-15, -13.7), (-10, -7.5), (-5, -2.7), (5, -4.8), (10, -11.7), (15, -17.5)];
        const double height = 650, speed = 85, climb = 8, background = 45.4;

        var profile = AircraftAcousticCalibrator.FromReference(new AircraftNoiseReference
        {
            AircraftType = "737-800", TakeOff_EPNdB = 85.1, Sideline_EPNdB = 93.7, Approach_EPNdB = 96.3, MaxMtow_Tons = 79,
        });
        double Level(double second)
        {
            var h      = height + climb * second;
            var source = AircraftAcousticCalibrator.SelectAndBuild(
                profile, new AircraftSnapshotState { Alt_m = h, VerticalRate_mps = climb }, "737-800");
            var lp     = AircraftNoiseModel.ComputeAircraftNoiseWithDetail(new Vec3(0, speed * second, h),
                new Vec3(0, speed, climb), new Vec3(0, 0, 1.2), source, AirAbsorption.Standard).Lp_dB;
            return 10 * Math.Log10(Math.Pow(10, lp / 10) + Math.Pow(10, background / 10));
        }

        var loudest = Enumerable.Range(-100, 201).Select(i => i / 10.0).MaxBy(Level);
        Assert.InRange(loudest, 1.0, 5.0);   // seconds after the pass
        foreach (var (second, level) in recorded)
            Assert.InRange(Level(loudest + second) - Level(loudest) - level, -3.0, 3.0);
    }
}
