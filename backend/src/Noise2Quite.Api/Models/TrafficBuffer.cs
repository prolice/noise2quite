namespace Noise2Quite.Api.Models;

// ─── Buffer DTOs ──────────────────────────────────────────────────────────────

/// <summary>
/// A point-in-time snapshot of aircraft states captured by the background poller.
/// </summary>
public sealed record AircraftSnapshot(
    DateTime                     CapturedAtUtc,
    IReadOnlyList<AircraftState> Aircraft
);

/// <summary>
/// Response DTO for the delayed-traffic endpoint.
/// Includes the original capture time so the client can show "data from X seconds ago".
/// </summary>
public sealed record DelayedTrafficResponse(
    DateTime                     CapturedAtUtc,
    double                       DelaySeconds,
    IReadOnlyList<AircraftState> Aircraft
);


