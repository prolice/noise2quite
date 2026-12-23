using Noise2Quite.Acoustics;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>Types without tables that borrow those of a similar one: ECAC Doc 29, vol. 1, section 6.4.4.</summary>
public class AnpSubstituteTests
{
    private static readonly NoiseDataService Noise = AircraftTypeMatchingTests.Noise;

    public static TheoryData<string> Types => [.. AnpAircraft.Substitutes.Keys];

    [Fact]
    public void A320Neo_IsA737MaxShiftedByTheCertifiedDifference()
    {
        var neo = Noise.Tables("A20N")!;
        var max = AnpAircraft.Find("B38M")!;
        // Means of noise_raw.csv: 80.5, 86.4 and 92.4 EPNdB, against 81.5, 88.1 and 94.0.
        Assert.Equal((80.5 + 86.4 - 81.5 - 88.1) / 2, neo.Adjustment!.Value.Departure_dB, 0.11);
        Assert.Equal(92.4 - 94.0, neo.Adjustment!.Value.Approach_dB, 0.11);
        // Every thrust and distance moves by the same amount, and the thrust does not change.
        foreach (var distance in new[] { 100.0, 450, 3000 })
        {
            Assert.Equal(neo.Adjustment.Value.Departure_dB,
                neo.DepartureNoise(16_000).Level_dB(distance) - max.DepartureNoise(16_000).Level_dB(distance), 6);
            Assert.Equal(neo.Adjustment.Value.Approach_dB,
                neo.ApproachNoise(4_000).Level_dB(distance) - max.ApproachNoise(4_000).Level_dB(distance), 6);
        }
        Assert.Equal(max.ApproachThrust_lb(72, -3.8, 300), neo.ApproachThrust_lb(72, -3.8, 300));
        Assert.StartsWith("7378MAX as the closest type (-1.", neo.Description);
    }

    [Theory]
    [MemberData(nameof(Types))]
    public void EveryPair_FollowsTheRules(string missing)
    {
        var substitute = AnpAircraft.Substitutes[missing];
        Assert.Null(AnpAircraft.Find(missing));
        Assert.NotNull(AnpAircraft.Find(substitute));
        var (a, b) = (Noise.Lookup(missing)!, Noise.Lookup(substitute)!);
        Assert.InRange(a.MaxMtowTonnes / b.MaxMtowTonnes, 1 / 1.3, 1.3);
        Assert.True(a.MaxMtowTonnes > 30);
        var shift = Noise.Tables(missing)!.Adjustment!.Value;
        Assert.InRange(shift.Departure_dB, -5, 5);
        Assert.InRange(shift.Approach_dB, -5, 5);
    }

    [Fact]
    public void OtherTypes_AreLeftAlone()
    {
        Assert.Null(Noise.Tables("B738")!.Adjustment);   // its own tables
        Assert.Equal("737800", Noise.Tables(" b738 ")!.Description);
        Assert.Null(Noise.Tables("E290"));               // too far from the E190
        Assert.Null(Noise.Tables("DH8D"));               // propellers
        Assert.Null(Noise.Tables(null));
    }

    [Theory]
    [InlineData(330, -3.8, 72)]   // arrival
    [InlineData(900, 0, 93)]      // level flight
    [InlineData(650, 8, 85)]      // departure
    public void Method_BeatsTheCertificates_OnTypesThatHaveTables(double height, double verticalRate, double speed)
    {
        // Aircraft whose own tables are known, and their neighbour in another family or generation.
        (string Type, string Neighbour)[] pairs =
        [
            ("B38M", "A319"), ("A320", "B737"), ("A319", "A320"), ("A321", "B752"), ("B737", "A320"), ("B788", "A359"),
            ("A359", "B788"), ("A333", "B773"), ("B772", "A333"), ("A306", "B762"), ("B763", "B762"), ("CRJ9", "F100"),
            ("B712", "F100"), ("B738", "B737"), ("B77W", "B773"), ("E190", "E195"), ("MD90", "MD81"), ("A310", "B762"),
        ];
        AircraftNoiseReference Certificate(string type)
        {
            var row = Noise.Lookup(type)!;
            return new()
            {
                AircraftType = type, TakeOff_EPNdB = row.AvgTakeoffEpndb, Sideline_EPNdB = row.AvgSidelineEpndb,
                Approach_EPNdB = row.AvgApproachEpndb, MaxMtow_Tons = row.MaxMtowTonnes,
            };
        }
        double Level(string type, AnpAircraft? tables) => AircraftAcousticCalibrator.SelectAndBuild(
            AircraftAcousticCalibrator.FromReference(Certificate(type), anp: tables),
            new AircraftSnapshotState { Alt_m = height, GroundSpeed_mps = speed, VerticalRate_mps = verticalRate }, type).Lw_dB;
        double Error(Func<(string Type, string Neighbour), AnpAircraft?> tables) => Math.Sqrt(pairs.Average(p =>
            Math.Pow(Level(p.Type, tables(p)) - Level(p.Type, AnpAircraft.Find(p.Type)), 2)));

        var substitute  = Error(p => AnpAircraft.Find(p.Neighbour)!.StandingFor(Certificate(p.Type), Certificate(p.Neighbour)));
        var certificate = Error(_ => null);
        Assert.True(substitute < certificate, $"{substitute:F1} dB against {certificate:F1}");
        Assert.InRange(substitute, 0, verticalRate > 0 ? 3.0 : 1.7);
    }
}
