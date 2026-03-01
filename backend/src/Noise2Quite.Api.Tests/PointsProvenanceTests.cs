using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Tests for PointsProvenanceService and divergence analysis.
/// Coverage: GetLatest null/round-trip, independent per-use-case storage,
/// divergence flags (windows/tier/route/step/density), spatial distance
/// computation (Haversine), worst-point selection, last-write-wins semantics.
/// </summary>
public sealed class PointsProvenanceTests
{
    // ── Helpers ───────────────────────────────────────────────────────────────

    private static PointsPipelineTrace MakeTrace(
        string       icao24,
        TrackUseCase useCase,
        string       tier        = "SmoothedInterpolated",
        double       windowSec   = 600,
        int          step        = 4,
        string       route       = "/api/tracks/{icao24}/interpolated/smooth",
        string       method      = "GetSmoothedInterpolatedTrack",
        int          pointsOut   = 100,
        PointSample[]? first5   = null,
        PointSample[]? last5    = null)
    {
        var from = DateTime.UtcNow.AddSeconds(-windowSec);
        var to   = DateTime.UtcNow;

        return new PointsPipelineTrace(
            Icao24:                icao24,
            UseCase:               useCase,
            CapturedAtUtc:         DateTime.UtcNow,
            EntryClass:            "TracksEndpoints",
            EntryMethod:           method,
            HttpRoute:             route,
            WindowFrom:            from,
            WindowTo:              to,
            WindowSec:             windowSec,
            StepSeconds:           step,
            TierServed:            tier,
            TierFallbackReason:    string.Empty,
            SourceRawCount:        50,
            PointsOut:             pointsOut,
            InterpolationRatioOut: pointsOut / (windowSec / step),
            GapAvgSec:             4.0,
            GapMaxSec:             8.0,
            DurationMs:            12,
            FirstPointUtc:         from,
            LastPointUtc:          to,
            SampleFirst5:          first5 ?? [],
            SampleLast5:           last5  ?? []
        );
    }

    // ── Tests ─────────────────────────────────────────────────────────────────

    [Fact]
    public void GetLatest_Unknown_ReturnsNull()
    {
        var svc = new PointsProvenanceService();
        Assert.Null(svc.GetLatest("abc123", TrackUseCase.FollowLive));
    }

    [Fact]
    public void Record_FollowLive_RoundTrips()
    {
        var svc   = new PointsProvenanceService();
        var trace = MakeTrace("aabbcc", TrackUseCase.FollowLive);
        svc.Record(trace);

        var got = svc.GetLatest("aabbcc", TrackUseCase.FollowLive);
        Assert.NotNull(got);
        Assert.Equal(TrackUseCase.FollowLive, got.UseCase);
        Assert.Equal("aabbcc", got.Icao24);
    }

    [Fact]
    public void Record_FullTrack_RoundTrips()
    {
        var svc   = new PointsProvenanceService();
        var trace = MakeTrace("ddeeff", TrackUseCase.FullTrack, windowSec: 1800);
        svc.Record(trace);

        var got = svc.GetLatest("ddeeff", TrackUseCase.FullTrack);
        Assert.NotNull(got);
        Assert.Equal(TrackUseCase.FullTrack, got.UseCase);
        Assert.Equal(1800, got.WindowSec);
    }

    [Fact]
    public void FollowLive_And_FullTrack_StoredIndependently()
    {
        var svc    = new PointsProvenanceService();
        var follow = MakeTrace("112233", TrackUseCase.FollowLive,  windowSec: 600);
        var full   = MakeTrace("112233", TrackUseCase.FullTrack,   windowSec: 1800);
        svc.Record(follow);
        svc.Record(full);

        var gotFollow = svc.GetLatest("112233", TrackUseCase.FollowLive);
        var gotFull   = svc.GetLatest("112233", TrackUseCase.FullTrack);

        Assert.NotNull(gotFollow);
        Assert.NotNull(gotFull);
        Assert.Equal(600,  gotFollow.WindowSec);
        Assert.Equal(1800, gotFull.WindowSec);
    }

    [Fact]
    public void GetDiagnostics_BothTraces_ReturnsDivergence()
    {
        var svc = new PointsProvenanceService();
        svc.Record(MakeTrace("445566", TrackUseCase.FollowLive, windowSec: 600));
        svc.Record(MakeTrace("445566", TrackUseCase.FullTrack,  windowSec: 1800));

        var (follow, full, div) = svc.GetDiagnostics("445566");
        Assert.NotNull(follow);
        Assert.NotNull(full);
        Assert.NotNull(div);
    }

    [Fact]
    public void GetDiagnostics_OnlyFollow_NullDivergence()
    {
        var svc = new PointsProvenanceService();
        svc.Record(MakeTrace("778899", TrackUseCase.FollowLive));

        var (follow, full, div) = svc.GetDiagnostics("778899");
        Assert.NotNull(follow);
        Assert.Null(full);
        Assert.Null(div);
    }

    [Fact]
    public void Divergence_WindowsDiffer_WhenWindowsAreDifferent()
    {
        var follow = MakeTrace("x", TrackUseCase.FollowLive, windowSec: 600);
        var full   = MakeTrace("x", TrackUseCase.FullTrack,  windowSec: 1800);
        var div    = PointsProvenanceService.ComputeDivergence(follow, full);
        Assert.True(div.WindowsDiffer);
        Assert.Equal(600,  div.FollowWindowSec);
        Assert.Equal(1800, div.FullTrackWindowSec);
    }

    [Fact]
    public void Divergence_SourcesDiffer_WhenTiersDiffer()
    {
        var follow = MakeTrace("x", TrackUseCase.FollowLive, tier: "SmoothedInterpolated");
        var full   = MakeTrace("x", TrackUseCase.FullTrack,  tier: "Interpolated");
        var div    = PointsProvenanceService.ComputeDivergence(follow, full);
        Assert.True(div.SourcesDiffer);
    }

    [Fact]
    public void Divergence_MaxDistance_CorrectForKnownCoords()
    {
        // Brussels to Antwerp ~45 km
        var ts = DateTime.UtcNow;
        var followPt = new PointSample(ts, 50.850, 4.351, null);  // Brussels
        var fullPt   = new PointSample(ts, 51.220, 4.402, null);  // Antwerp

        var follow = MakeTrace("x", TrackUseCase.FollowLive, first5: [followPt], last5: []);
        var full   = MakeTrace("x", TrackUseCase.FullTrack,  first5: [fullPt],   last5: []);

        var div = PointsProvenanceService.ComputeDivergence(follow, full);
        Assert.True(div.MaxDistanceM > 40_000 && div.MaxDistanceM < 50_000,
            $"Expected ~45 000 m but got {div.MaxDistanceM:F0} m");
    }

    [Fact]
    public void Divergence_PointsAboveThreshold_CountedCorrectly()
    {
        var ts1 = DateTime.UtcNow;
        var ts2 = DateTime.UtcNow.AddSeconds(4);

        var fp1 = new PointSample(ts1, 50.850, 4.351, null);   // Brussels
        var fp2 = new PointSample(ts2, 48.857, 2.352, null);   // Paris

        var tp1 = new PointSample(ts1, 50.851, 4.352, null);   // ~100 m from Brussels
        var tp2 = new PointSample(ts2, 51.220, 4.402, null);   // Antwerp (>200 km from Paris)

        var follow = MakeTrace("x", TrackUseCase.FollowLive, first5: [fp1, fp2], last5: []);
        var full   = MakeTrace("x", TrackUseCase.FullTrack,  first5: [tp1, tp2], last5: []);

        var div = PointsProvenanceService.ComputeDivergence(follow, full, thresholdM: 200);
        Assert.Equal(1, div.PointsAboveThreshold);
    }

    [Fact]
    public void Divergence_WorstPoint_IsLargestDelta()
    {
        var ts1 = DateTime.UtcNow;
        var ts2 = DateTime.UtcNow.AddSeconds(4);

        var fp1 = new PointSample(ts1, 50.850, 4.351, null);  // tiny delta
        var tp1 = new PointSample(ts1, 50.851, 4.352, null);

        var fp2 = new PointSample(ts2, 50.850, 4.351, null);  // large delta (~45 km)
        var tp2 = new PointSample(ts2, 51.220, 4.402, null);

        var follow = MakeTrace("x", TrackUseCase.FollowLive, first5: [fp1, fp2], last5: []);
        var full   = MakeTrace("x", TrackUseCase.FullTrack,  first5: [tp1, tp2], last5: []);

        var div = PointsProvenanceService.ComputeDivergence(follow, full);
        Assert.NotNull(div.WorstDeltaM);
        Assert.True(div.WorstDeltaM > 40_000,
            $"Worst delta should be ~45 km, got {div.WorstDeltaM:F0} m");
        Assert.Equal(ts2, div.WorstTimestampUtc);
    }

    [Fact]
    public void Divergence_IdenticalTraces_ZeroDistances()
    {
        var ts = DateTime.UtcNow;
        var pt = new PointSample(ts, 50.850, 4.351, null);
        var follow = MakeTrace("x", TrackUseCase.FollowLive, first5: [pt], last5: []);
        var full   = MakeTrace("x", TrackUseCase.FullTrack,  first5: [pt], last5: []);

        var div = PointsProvenanceService.ComputeDivergence(follow, full);
        Assert.Equal(0.0, div.MaxDistanceM,  precision: 3);
        Assert.Equal(0.0, div.MeanDistanceM, precision: 3);
    }

    [Fact]
    public void Record_OverwritesLastWrite()
    {
        var svc = new PointsProvenanceService();
        var t1  = MakeTrace("aabbcc", TrackUseCase.FollowLive, pointsOut: 10);
        var t2  = MakeTrace("aabbcc", TrackUseCase.FollowLive, pointsOut: 99);
        svc.Record(t1);
        svc.Record(t2);

        var got = svc.GetLatest("aabbcc", TrackUseCase.FollowLive);
        Assert.NotNull(got);
        Assert.Equal(99, got.PointsOut);
    }

    [Fact]
    public void Divergence_EntryPointsDiffer_WhenRoutesDiffer()
    {
        var follow = MakeTrace("x", TrackUseCase.FollowLive,
            route: "/api/tracks/{icao24}/interpolated/smooth");
        var full   = MakeTrace("x", TrackUseCase.FullTrack,
            route: "/api/tracks/{icao24}/interpolated");

        var div = PointsProvenanceService.ComputeDivergence(follow, full);
        Assert.True(div.EntryPointsDiffer);
    }
}


