using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
namespace Noise2Quite.Api.Endpoints;
public static class AcousticEndpoints
{
    public static void MapAcousticEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/noise").WithTags("Acoustics").WithOpenApi();
        group.MapPost("snapshot",   ComputeSnapshot)
             .WithName("ComputeNoiseSnapshot")
             .WithSummary("Compute Lp at one receiver from one aircraft.")
             .Produces<NoiseAtReceiverResult>(200).Produces(400);
        group.MapPost("receivers",  ComputeAtReceivers)
             .WithName("ComputeNoiseAtReceivers")
             .WithSummary("Compute Lp at many receivers from one aircraft.")
             .Produces<IReadOnlyList<NoiseAtReceiverResult>>(200).Produces(400);
        group.MapPost("traffic",    ComputeTraffic)
             .WithName("ComputeNoiseForTraffic")
             .WithSummary("Energetic sum at many receivers from many aircraft.")
             .Produces<IReadOnlyList<ReceiverNoiseAggregate>>(200).Produces(400);
        group.MapPost("from-cert",  ComputeFromCert)
             .WithName("ComputeNoiseFromCertification")
             .WithSummary("Derive acoustic params from noise_raw.csv and compute Lp.")
             .Produces<NoiseAtReceiverResult>(200).Produces(204).Produces(400);
    }
    private static IResult ComputeSnapshot(NoiseSnapshotRequest req)
    {
        if (!req.Validate(out var err)) return Results.BadRequest(new { error = err });
        return Results.Ok(AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
            req.Aircraft, req.Snapshot, req.Receiver, req.Meteo));
    }
    private static IResult ComputeAtReceivers(NoiseAtReceiversRequest req)
    {
        if (req.Receivers is not { Count: > 0 })
            return Results.BadRequest(new { error = "At least one receiver is required." });
        return Results.Ok(AircraftNoiseModel.ComputeNoiseForAircraftAtReceivers(
            req.Aircraft, req.Snapshot, req.Receivers, req.Meteo));
    }
    private static IResult ComputeTraffic(NoiseTrafficRequest req)
    {
        if (req.Traffic is not { Count: > 0 })
            return Results.BadRequest(new { error = "At least one traffic entry is required." });
        if (req.Receivers is not { Count: > 0 })
            return Results.BadRequest(new { error = "At least one receiver is required." });
        return Results.Ok(AircraftNoiseModel.ComputeNoiseForTrafficSnapshot(
            req.Traffic, req.Receivers, req.Meteo));
    }
    private static IResult ComputeFromCert(NoiseCertRequest req, NoiseDataService noiseSvc)
    {
        var noiseRow = noiseSvc.Lookup(req.AircraftType);
        if (noiseRow is null) return Results.NoContent();
        var reference = new AircraftNoiseReference
        {
            AircraftType   = noiseRow.MatchedType,
            TakeOff_EPNdB  = noiseRow.AvgTakeoffEpndb,
            Sideline_EPNdB = noiseRow.AvgSidelineEpndb,
            Approach_EPNdB = noiseRow.AvgApproachEpndb,
            MaxMtow_Tons   = noiseRow.MaxMtowTonnes,
            SamplesCount   = noiseRow.SampleCount,
        };
        // Proper ICAO Annex 16 calibration – replaces flat +50 dB placeholder
        var calibrated = AircraftAcousticCalibrator.FromReference(
            reference,
            directivityMax_dB: req.DirectivityMax_dB ?? 6.0,
            alpha_dB_per_km:   (req.Alpha_dB_per_m   ?? 0.0005) * 1000.0,
            groundAbsCoeff:    req.GroundAbsCoeff     ?? 0.7);
        var paramsForPhase = AircraftAcousticCalibrator.SelectAndBuild(
            calibrated,
            req.Snapshot,
            req.AircraftId ?? noiseRow.MatchedType);
        return Results.Ok(AircraftNoiseModel.ComputeVirtualNoiseSnapshot(
            paramsForPhase, req.Snapshot, req.Receiver, req.Meteo));
    }
}
public sealed record NoiseSnapshotRequest(
    AircraftAcousticParameters Aircraft,
    AircraftSnapshotState      Snapshot,
    Receiver                   Receiver,
    Meteo?                     Meteo = null)
{
    public bool Validate(out string error)
    {
        error = string.Empty;
        if (Aircraft is null) { error = "aircraft is required."; return false; }
        if (Snapshot  is null) { error = "snapshot is required.";  return false; }
        if (Receiver  is null) { error = "receiver is required.";  return false; }
        return true;
    }
}
public sealed record NoiseAtReceiversRequest(
    AircraftAcousticParameters  Aircraft,
    AircraftSnapshotState       Snapshot,
    IReadOnlyList<Receiver>     Receivers,
    Meteo?                      Meteo = null);
public sealed record NoiseTrafficRequest(
    IReadOnlyList<TrafficEntry> Traffic,
    IReadOnlyList<Receiver>     Receivers,
    Meteo?                      Meteo = null);
public sealed record NoiseCertRequest(
    string                AircraftType,
    AircraftSnapshotState Snapshot,
    Receiver              Receiver,
    Meteo?                Meteo             = null,
    string?               AircraftId        = null,
    string?               Phase             = null,
    double?               EpndbToLwOffset   = null,
    double?               DirectivityMax_dB  = null,
    double?               Alpha_dB_per_m     = null,
    double?               GroundAbsCoeff     = null);

