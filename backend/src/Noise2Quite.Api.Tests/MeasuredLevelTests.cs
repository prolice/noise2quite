using Noise2Quite.Acoustics;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// The model against published levels: the loudest moment (LAmax, dB(A)) of an aircraft passing
/// overhead. Each type uses its own certified averages from noise_raw.csv.
///
/// Known gap, not covered here: level flight is treated as an arrival, and gives about 52 dB(A)
/// for a 737-800 at 1 830 m where 57 to 59 were measured.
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
}
