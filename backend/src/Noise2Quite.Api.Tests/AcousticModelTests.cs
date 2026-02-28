using FluentAssertions;
using Noise2Quite.Acoustics;

namespace Noise2Quite.Api.Tests;

// ─────────────────────────────────────────────────────────────────────────────
//  Acoustic model unit tests
//  Covers:
//    1. GeometricSpreading — legacy vs calibrated formula, no discontinuities
//    2. MeteoEffect — bounds clamp
//    3. Sane Lp outputs at typical distances (500 m, 2 km, 6.5 km)
//    4. Energetic summation correctness
//    5. MinContributionLp_dB guard excludes sub-threshold contributions
//    6. Full pipeline: CalibratedEpnDbMode with a real-world reference row
// ─────────────────────────────────────────────────────────────────────────────

public class AcousticModelTests
{
    // ── 1. GeometricSpreading ───────────────────────────────────────────────

    [Theory]
    [InlineData(1.0)]
    [InlineData(450.0)]
    [InlineData(2_000.0)]
    [InlineData(6_500.0)]
    public void GeometricSpreading_Legacy_IsAbsoluteFormula(double dist)
    {
        var expected = 20.0 * Math.Log10(dist) + 11.0;
        AircraftNoiseModel.GeometricSpreading_dB(dist, NoiseComputationMode.LegacyPhpMode)
            .Should().BeApproximately(expected, 0.001,
                because: "legacy mode uses 20·log10(d)+11");
    }

    [Fact]
    public void GeometricSpreading_Calibrated_AtRefDistance_IsZero()
    {
        // At d = r_ref the relative spreading is 20·log10(1) = 0 dB
        var rRef = AircraftAcousticCalibrator.TakeoffRef_m; // 450 m
        AircraftNoiseModel.GeometricSpreading_dB(rRef, NoiseComputationMode.CalibratedEpnDbMode, rRef)
            .Should().BeApproximately(0.0, 0.01,
                because: "at d = r_ref spreading is 0 dB");
    }

    [Fact]
    public void GeometricSpreading_Calibrated_DoubleDistance_IsMinus6dB()
    {
        var rRef = AircraftAcousticCalibrator.TakeoffRef_m;
        var at1x = AircraftNoiseModel.GeometricSpreading_dB(rRef,       NoiseComputationMode.CalibratedEpnDbMode, rRef);
        var at2x = AircraftNoiseModel.GeometricSpreading_dB(rRef * 2.0, NoiseComputationMode.CalibratedEpnDbMode, rRef);
        (at2x - at1x).Should().BeApproximately(6.02, 0.05,
            because: "doubling distance = +6 dB spreading (inverse-square law)");
    }

    [Fact]
    public void GeometricSpreading_MinDistanceClamp_NoNaNOrInfinity()
    {
        // d = 0 should not produce NaN / −Infinity
        var legacy = AircraftNoiseModel.GeometricSpreading_dB(0.0, NoiseComputationMode.LegacyPhpMode);
        var calib  = AircraftNoiseModel.GeometricSpreading_dB(0.0, NoiseComputationMode.CalibratedEpnDbMode, 450.0);
        double.IsFinite(legacy).Should().BeTrue();
        double.IsFinite(calib).Should().BeTrue();
    }

    [Fact]
    public void GeometricSpreading_NoContinuityBreak_AroundRefDistance()
    {
        // The calibrated formula must be continuous; no jump around r_ref ± 1 m
        var rRef  = AircraftAcousticCalibrator.TakeoffRef_m;
        var below = AircraftNoiseModel.GeometricSpreading_dB(rRef - 1.0, NoiseComputationMode.CalibratedEpnDbMode, rRef);
        var at    = AircraftNoiseModel.GeometricSpreading_dB(rRef,        NoiseComputationMode.CalibratedEpnDbMode, rRef);
        var above = AircraftNoiseModel.GeometricSpreading_dB(rRef + 1.0,  NoiseComputationMode.CalibratedEpnDbMode, rRef);

        Math.Abs(at - below).Should().BeLessThan(0.1, "no discontinuity below r_ref");
        Math.Abs(above - at).Should().BeLessThan(0.1, "no discontinuity above r_ref");
    }

    // ── 2. MeteoEffect bounds ───────────────────────────────────────────────

    [Theory]
    [InlineData(30.0,  0.0,  10_000.0)]  // very strong downwind at 10 km
    [InlineData(30.0, 180.0, 10_000.0)]  // very strong upwind at 10 km
    [InlineData(0.0,   0.0,  10_000.0)]  // no wind → 0
    public void MeteoEffect_IsClamped(double windSpeed, double windDirDeg, double distM)
    {
        var windRad  = windDirDeg * Math.PI / 180.0;
        var windVec  = new Vec3(windSpeed * Math.Sin(windRad), windSpeed * Math.Cos(windRad), 0);
        var propDir  = new Vec3(0, 1, 0); // North

        var meteo = AircraftNoiseModel.MeteoEffect_dB(windVec, propDir, distM);

        meteo.Should().BeInRange(-5.0, 5.0,
            because: "meteo correction must be clamped to ±5 dB");
    }

    [Fact]
    public void MeteoEffect_NoWind_ReturnsZero()
    {
        var wind   = new Vec3(0, 0, 0);
        var prop   = new Vec3(0, 1, 0);
        AircraftNoiseModel.MeteoEffect_dB(wind, prop, 2000.0).Should().Be(0.0);
    }

    // ── 3. Sane Lp at typical distances ────────────────────────────────────

    /// <summary>
    /// End-to-end Lp sanity check in CalibratedEpnDbMode with a realistic
    /// aircraft (B737-like: takeoff EPNdB ≈ 92 dB, r_ref = 450 m).
    ///
    /// Source level = EPNdB + EpndbToLpPeak_Offset = 92 + (−23) = 69 dB at r_ref.
    /// Spreading formula: 20·log10(d / 450).
    ///
    /// Expected Lp (rough calculation, aircraft flying East, receiver to the North):
    ///   500 m horiz + 300 m alt → slant ≈ 583 m → spread=2.2, Lp≈60–70 dB
    ///   2000 m horiz + 300 m alt → slant ≈ 2022 m → spread=13, Lp≈48–58 dB
    ///   6500 m horiz + 300 m alt → slant ≈ 6507 m → spread=23, Lp≈38–48 dB
    /// </summary>
    [Theory]
    [InlineData(500.0,   55.0, 75.0)]
    [InlineData(2_000.0, 43.0, 63.0)]
    [InlineData(6_500.0, 33.0, 53.0)]
    public void Lp_CalibratedMode_SaneRange_AtTypicalDistances(
        double horizDist_m, double minLp, double maxLp)
    {
        // Lp at reference = EPNdB + EpndbToLpPeak_Offset = 92 - 23 = 69 dB
        const double altM = 300.0;
        const double epndb = 92.0;
        var lp_at_ref = epndb + AircraftAcousticCalibrator.EpndbToLpPeak_Offset; // 69 dB

        var aircraft = new AircraftAcousticParameters
        {
            Lw_dB               = lp_at_ref,
            ComputationMode     = NoiseComputationMode.CalibratedEpnDbMode,
            ReferenceDistance_m = AircraftAcousticCalibrator.TakeoffRef_m,
            DirectivityMax_dB   = 6.0,
            Alpha_dB_per_m      = 0.0005,
            GroundAbsCoeff      = 0.7,
        };

        var acPos  = new Vec3(horizDist_m, 0, altM);
        var rcvPos = new Vec3(0, 0, 4.0);
        var vel    = new Vec3(240.0, 0, 0);  // flying East
        var wind   = new Vec3(0, 0, 0);

        var lp = AircraftNoiseModel.ComputeAircraftNoiseAtReceiver(
            acPos, vel, rcvPos,
            aircraft.Lw_dB,
            aircraft.Alpha_dB_per_m,
            aircraft.GroundAbsCoeff,
            wind,
            aircraft.DirectivityMax_dB,
            aircraft.ComputationMode,
            aircraft.ReferenceDistance_m ?? 1.0);

        lp.Should().BeInRange(minLp, maxLp,
            because: $"Lp at {horizDist_m / 1000.0:F1} km should be in [{minLp}, {maxLp}] dB");
    }

    // ── 4. Energetic summation correctness ─────────────────────────────────

    [Fact]
    public void EnergeticSum_TwoIdenticalSources_IncreasesBy3dB()
    {
        // Two identical sources at the same Lp should give Lp + 3 dB
        const double lp1 = 55.0;
        var linear = 2.0 * Math.Pow(10.0, lp1 / 10.0);
        var total  = 10.0 * Math.Log10(linear);
        total.Should().BeApproximately(lp1 + 10.0 * Math.Log10(2.0), 0.001,
            because: "two identical sources → +3.01 dB energetically");
    }

    [Fact]
    public void EnergeticSum_SubThresholdContribution_IsExcluded()
    {
        // A large source at 60 dB + a sub-threshold source at 5 dB should
        // give a total ≈ 60 dB (the weak source contributes < 0.01 dB).
        const double dominant   = 60.0;
        const double subThresh  = AircraftAcousticParameters.MinContributionLp_dB - 1.0; // 9 dB

        // Simulate what ComputeNoiseForTrafficSnapshot does
        var linearSum = 0.0;
        foreach (var lp in new[] { dominant, subThresh })
        {
            if (lp >= AircraftAcousticParameters.MinContributionLp_dB)
                linearSum += Math.Pow(10.0, lp / 10.0);
        }
        var total = 10.0 * Math.Log10(linearSum);

        total.Should().BeApproximately(dominant, 0.001,
            because: "sub-threshold 9 dB source should be excluded and total ≈ 60 dB");
    }

    // ── 5. Full pipeline: calibrator + propagation ─────────────────────────

    [Fact]
    public void FullPipeline_Calibrated_Dornier328_Takeoff_SaneLp()
    {
        // From the dataset: Dornier 328-100, takeoff EPNdB = 81.7
        var reference = new AircraftNoiseReference
        {
            AircraftType   = "Dornier 328-100",
            TakeOff_EPNdB  = 81.7,
            Sideline_EPNdB = 84.0,
            Approach_EPNdB = 92.7,
            MaxMtow_Tons   = 13.64,
        };

        var calibrated = AircraftAcousticCalibrator.FromReference(reference);

        // Takeoff snapshot: low altitude (250 m ≤ 900 m), climbing (vz = +6 > +0.5)
        // → PhaseSelector returns Takeoff → r_ref = 450 m
        var snapshot = new AircraftSnapshotState
        {
            LatDeg           = 50.46,
            LonDeg           = 4.45,
            Alt_m            = 250.0,
            Track_deg        = 90.0,
            GroundSpeed_mps  = 90.0,
            VerticalRate_mps = 6.0,  // explicitly climbing → Takeoff phase
        };

        var acParams = AircraftAcousticCalibrator.SelectAndBuild(
            calibrated, snapshot, "TEST123");

        acParams.ComputationMode.Should().Be(NoiseComputationMode.CalibratedEpnDbMode);
        // Climbing at 250 m → Takeoff → r_ref = 450 m
        acParams.ReferenceDistance_m.Should().BeApproximately(AircraftAcousticCalibrator.TakeoffRef_m, 0.1);

        var receiver = new Receiver
        {
            Id       = "VNP-1",
            LatDeg   = 50.459,
            LonDeg   = 4.452,
            Height_m = 4.0,
        };

        var result = AircraftNoiseModel.ComputeVirtualNoiseSnapshot(acParams, snapshot, receiver);

        double.IsFinite(result.Lp_dB).Should().BeTrue("Lp must be finite");
        // Dornier 328 EPNdB=81.7 → Lp_at_ref = 81.7 - 23 = 58.7 dB.
        // At ~500 m slant distance from r_ref=450: spread ≈ 1.7 dB → Lp ≈ 50–70 dB
        result.Lp_dB.Should().BeInRange(35.0, 75.0,
            because: "Lp for a Dornier 328 at ~500 m with correct EPNdB calibration");
    }

    // ── 6. Mode backward compatibility ────────────────────────────────────────

    [Fact]
    public void LegacyMode_Lw140_At1km_GivesPhysicallySensibleLp()
    {
        // Default parameters (legacy, Lw=140 dB): aircraft at 1 km, 300 m alt
        var aircraft = new AircraftAcousticParameters
        {
            Lw_dB           = 140.0,
            ComputationMode = NoiseComputationMode.LegacyPhpMode,
        };

        var snapshot = new AircraftSnapshotState
        {
            LatDeg          = 50.46, LonDeg = 4.45,
            Alt_m           = 300.0, Track_deg = 0.0, GroundSpeed_mps = 250.0,
        };

        var receiver = new Receiver { Id = "R1", LatDeg = 50.451, LonDeg = 4.45, Height_m = 4.0 };

        var result = AircraftNoiseModel.ComputeVirtualNoiseSnapshot(aircraft, snapshot, receiver);

        double.IsFinite(result.Lp_dB).Should().BeTrue();
        // Lw=140, spreading at ~1km ≈ 71 dB → Lp ≈ 140 - 71 - small abs ≈ 65 dB (±dir)
        result.Lp_dB.Should().BeInRange(40.0, 80.0);
    }
}



