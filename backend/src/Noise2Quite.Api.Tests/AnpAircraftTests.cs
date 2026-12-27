using Noise2Quite.Acoustics;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>Noise tables of Directive (EU) 2015/996, appendix I, and the levels the model gets from them.</summary>
public class AnpAircraftTests
{
    private static AnpAircraft Anp(string designator) => AircraftTypeMatchingTests.Noise.Tables(designator)!;

    /// <summary>Piston aircraft: no certificate in EPNdB, and tables that differ more between a landing and a climb.</summary>
    private static readonly string[] Light = ["BE58", "C172", "C182", "PA30", "GASEPF", "GASEPV"];

    public static TheoryData<string> All => [.. AnpAircraft.Designators, .. AnpAircraft.Substitutes.Keys];

    private static AircraftAcousticParameters Source(string designator, double height, double? verticalRate, double speed, bool rolling = false)
        => AircraftAcousticCalibrator.SelectAndBuild(
            AircraftAcousticCalibrator.FromReference(FallbackNoiseReference.For(null), anp: Anp(designator)),
            new AircraftSnapshotState { Alt_m = height, GroundSpeed_mps = speed, VerticalRate_mps = verticalRate, TakeoffRoll = rolling }, designator);

    private static double Level(AircraftAcousticParameters source, double height, double north, double speed, double verticalRate, AirAbsorption? air = null)
        => AircraftNoiseModel.ComputeAircraftNoiseWithDetail(new Vec3(0, north, height), new Vec3(0, speed, verticalRate),
            new Vec3(0, 0, 1.2), source, air ?? AirAbsorption.Standard).Lp_dB;

    /// <summary>Loudest moment of a pass overhead.</summary>
    private static double Peak(string designator, double height, double verticalRate, double speed)
    {
        var source = Source(designator, height, verticalRate, speed);
        return Enumerable.Range(-200, 401).Max(i => Level(source, height, i * 20, speed, verticalRate));
    }

    [Theory]
    [InlineData("B738", 5_000,  304.8, 77.2)]
    [InlineData("B738", 4_500,  304.8, 76.9)]    // halfway between two thrusts
    [InlineData("B738", 100,    304.8, 76.1)]    // held at the lowest
    [InlineData("A320", 6_000,  1920.24, 52.4)]
    [InlineData("DH8A", 1_662.5, 304.8, null)]   // 35 % of 4 750 lb
    public void ApproachNoise_IsTheOneOfTheTable(string designator, double thrust, double distance, double? expected)
    {
        var level = Anp(designator).ApproachNoise(thrust).Level_dB(distance);
        if (expected is { } e) Assert.Equal(e, level, 0.051);
        else Assert.Equal(Anp(designator).ApproachNoise(0).Level_dB(distance), level, 6);   // the first row of the table
    }

    [Theory]
    [InlineData("B738", 13_000, 304.8, 82.0)]
    [InlineData("B738", 13_000, 431.05, 78.25)]  // halfway between 1 000 and 2 000 ft, on a logarithmic scale
    [InlineData("B738", 99_000, 304.8, 91.9)]
    [InlineData("B38M", 16_000, 304.8, 80.1)]
    [InlineData("A320", 15_500, 304.8, 83.6)]
    public void DepartureNoise_IsTheOneOfTheTable(string designator, double thrust, double distance, double expected)
        => Assert.Equal(expected, Anp(designator).DepartureNoise(thrust).Level_dB(distance), 0.051);

    [Fact]
    public void Max8_GivesBackThePublishedAverageOfTheDepartureThrusts()
    {
        // 90.1 dB(A) at 122 m, quoted by https://encyclopedia.pub/entry/history/compare_revision/16597/-1
        var thrusts = new[] { 10_000, 13_000, 16_000, 19_000, 22_000, 24_500 };
        Assert.Equal(90.1, thrusts.Average(t => Anp("B38M").DepartureNoise(t).Level_dB(122)), 0.05);
        Assert.Equal(71.9, thrusts.Average(t => Anp("B38M").DepartureNoise(t).Level_dB(671)), 0.15);
    }

    [Fact]
    public void RatedThrusts_BoundTheClimb()
    {
        // 737-800 at 82 m/s (160 kt) and 300 m, eq. B-1: 21 660 lb at takeoff, 18 410 lb in the climb.
        Assert.InRange(Anp("B738").DepartureThrust_lb(82, 50, 300), 21_400, 21_900);
        Assert.InRange(Anp("B738").DepartureThrust_lb(82, 0, 300), 0.8 * 18_200, 0.8 * 18_600);
        // On the runway: 90 % of the takeoff rating at that speed.
        Assert.InRange(Anp("B738").DepartureThrust_lb(82, 0, 0), 0.9 * 21_300, 0.9 * 21_600);
    }

    [Theory]
    // Average of 19 departures 8.5 km from brake release, Manchester (Filippone et al., 2019);
    // the height is an assumption. Average arrival at Spellbrook, near Stansted (2022).
    [InlineData("B738", 650, 8,    85, 75.8)]
    [InlineData("B738", 330, -3.8, 72, 73.0)]
    public void MeasuredPasses_AreMatched(string designator, double height, double verticalRate, double speed, double expected)
    {
        var peak = Peak(designator, height, verticalRate, speed);
        Assert.InRange(peak, expected - 3.5, expected + 3.5);
    }

    [Theory]
    // Same cases as MeasuredLevelTests.LevelFlight, where the certified levels are 0.5 to 5.3 dB too low.
    [InlineData("B738", 600,  93,  69.7)]
    [InlineData("B738", 1830, 93,  55.7)]
    [InlineData("B738", 3000, 118, 48.3)]
    [InlineData("A320", 1830, 93,  53.3)]
    [InlineData("A321", 1830, 93,  53.2)]
    [InlineData("E190", 1830, 93,  54.1)]
    [InlineData("A333", 1830, 93,  58.6)]
    public void LevelFlight_IsTheOneOfTheOfficialMethod(string designator, double height, double speed, double expected)
        => Assert.Equal(expected, Peak(designator, height, 0, speed), 0.3);

    [Theory]
    [MemberData(nameof(All))]
    public void EveryType_IsUsable(string designator)
    {
        // Far is quieter than near, a jet is louder leaving than arriving, and nothing is out of scale.
        // The tables give several turboprops the same level both ways, within 1 dB.
        var turboprop = designator is "AT75" or "AT76" or "B190" or "C208" or "D328" or "DH8A" or "DH8C" or "E120";
        double Lw(double vz, double speed) => Source(designator, 300, vz, speed).Lw_dB;
        Assert.InRange(Lw(-3.8, 72), 50, 90);
        Assert.InRange(Lw(10, 80) - Lw(-3.8, 72), turboprop ? -1 : Light.Contains(designator) ? 3 : 4, 20);
        var curve = Source(designator, 300, 10, 80).Curve!;
        for (var d = 20.0; d < 20_000; d *= 1.2)
            Assert.True(curve.Level_dB(d * 1.2) < curve.Level_dB(d));
        Assert.False(string.IsNullOrEmpty(Anp(designator).Id));
        Assert.Contains(designator, CertifiedTypes.Designators.Concat(["C208", "B190", .. Light]), StringComparer.OrdinalIgnoreCase);
    }

    [Theory]
    [MemberData(nameof(All))]
    public void EveryType_ChangesWithoutJumps(string designator)
    {
        void Smooth(IEnumerable<double> levels, double most)
        {
            if (Light.Contains(designator)) most = 1.3;
            var previous = double.NaN;
            foreach (var level in levels)
            {
                if (!double.IsNaN(previous)) Assert.InRange(Math.Abs(level - previous), 0, most);
                previous = level;
            }
        }
        // Lift-off, crossing heights, levelling off, speeding up: the level at 450 m.
        Smooth([Source(designator, 10, null, 80, rolling: true).Lw_dB,
            .. Enumerable.Range(1, 300).Select(i => Source(designator, i * 10, 10, 80).Lw_dB)], 0.8);
        Smooth(Enumerable.Range(1, 300).Select(i => Source(designator, i * 10, -3.8, 72).Lw_dB), 0.8);
        foreach (var height in new[] { 150, 600, 1500, 3000 })
            Smooth(Enumerable.Range(-60, 200).Select(i => Source(designator, height, i * 0.1, 90).Lw_dB), 1.0);
        Smooth(Enumerable.Range(50, 100).Select(v => Source(designator, 900, 0, v).Lw_dB), 0.8);
    }

    [Fact]
    public void Weather_StillCounts()
    {
        var source = Source("B738", 2000, 8, 100);
        var dry    = Level(source, 2000, 0, 100, 8, AirAbsorption.For(10, 20));
        var humid  = Level(source, 2000, 0, 100, 8, AirAbsorption.For(15, 80));
        Assert.True(humid - dry > 1);
    }

    [Fact]
    public void UnknownMotion_StaysBetweenArrivalAndDeparture()
    {
        var unknown = Source("B738", 600, null, 0).Lw_dB;
        Assert.InRange(unknown, Source("B738", 600, -3.8, 72).Lw_dB, Source("B738", 600, 8, 82).Lw_dB);
    }

    [Theory]
    [InlineData("L1T", "PC12", "CNA208")]
    [InlineData("L2P", "DA42", "BEC58P")]
    [InlineData("L1P", "P28A", "GASEPF")]
    [InlineData("L1P", "SR22", "GASEPV")]
    [InlineData("A1P", "LA4",  "GASEPF")]
    [InlineData("L1P", null,   "GASEPF")]
    public void LightAircraftWithoutTables_UseThoseOfTheirClass(string icaoClass, string? designator, string expected)
    {
        var tables = AircraftTypeMatchingTests.Noise.Tables(designator, icaoClass) ?? AnpAircraft.ForLight(icaoClass, designator);
        Assert.Equal(expected, tables!.Id);
        Assert.Contains("as the closest type", tables.Description);
    }

    [Theory]
    [InlineData("L1P", "GLID")]   // gliders and microlights are classed L1P
    [InlineData("L1P", "ULAC")]
    [InlineData("L1E", "PIVE")]
    [InlineData("L2T", "BE20")]
    [InlineData("L2J", "ZZZZ")]
    [InlineData("H1T", "EC30")]
    [InlineData(null,  "PC12")]
    public void OtherClasses_HaveNoTables(string? icaoClass, string designator)
        => Assert.Null(AircraftTypeMatchingTests.Noise.Tables(designator, icaoClass));

    [Fact]
    public void OwnTablesAndCertificates_ComeBeforeTheClass()
    {
        Assert.Equal("CNA172", AircraftTypeMatchingTests.Noise.Tables("C172", "L1P")!.Description);
        Assert.Equal("737800", AircraftTypeMatchingTests.Noise.Tables("B738", "L1P")!.Description);
    }

    [Fact]
    public void GainingSpeed_TakesThrust_WithinTheRatings()
    {
        // Flaps coming in: 6 m/s of climb and 0.7 m/s² at 85 m/s need the thrust of a climb at 6 + 85 × 0.7 / 9.81 = 12.1 m/s.
        var anp = Anp("B738");
        Assert.Equal(anp.DepartureThrust_lb(85, 6 + 85 * 0.7 / 9.80665, 600), anp.DepartureThrust_lb(85, 6, 600, 0.7), 1e-6);
        Assert.True(anp.DepartureThrust_lb(85, 6, 600, 0.7) > 1.1 * anp.DepartureThrust_lb(85, 6, 600));
        Assert.Equal(anp.DepartureThrust_lb(85, 50, 600),  anp.DepartureThrust_lb(85, 6, 600, 2), 1e-6);    // no more than takeoff
        Assert.Equal(anp.DepartureThrust_lb(85, 0.6, 600), anp.DepartureThrust_lb(85, 6, 600, -2), 1e-6);   // no less than a reduced climb
    }

    [Fact]
    public void ThrustFromPower_FollowsEquationB5_UpToTheStaticThrust()
    {
        // BEC58P: 326 × 0.9 × 310 hp / 120 kt = 758 lb; below about 117 kt, the 779 lb of the table of aircraft.
        Assert.Equal(758, Anp("BE58").DepartureThrust_lb(120 * 0.514444, 0, 0), 1.0);
        Assert.Equal(779, Anp("BE58").DepartureThrust_lb(30, 0, 0), 1e-6);
    }

    [Fact]
    public void OtherTypes_KeepTheirCertifiedLevels()
    {
        Assert.Null(AnpAircraft.Find("A20N"));
        Assert.Null(AnpAircraft.Find(null));
        Assert.NotNull(AnpAircraft.Find(" b738 "));
    }
}
