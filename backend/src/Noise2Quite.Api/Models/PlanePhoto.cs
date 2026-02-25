namespace Noise2Quite.Api.Models;

// ─── Planespotters API raw shapes ──────────────────────────────────────────────

/// <summary>Raw response envelope from the Planespotters public API.</summary>
internal sealed record PlanespottersResponse(
    List<PlanespottersPhotoRaw>? Photos
);

internal sealed record PlanespottersPhotoRaw(
    PlanespottersThumbnail? Thumbnail,
    PlanespottersThumbnail? ThumbnailLarge,
    string?                 Link,
    string?                 Photographer,
    PlanespottersAircraft?  Aircraft,
    PlanespottersAirline?   Airline
);

internal sealed record PlanespottersThumbnail(string? Src);

internal sealed record PlanespottersAircraft(
    string?                    Reg,
    PlanespottersAircraftType? Type
);

internal sealed record PlanespottersAircraftType(string? Icao);

internal sealed record PlanespottersAirline(string? Name);

// ─── Public DTO ───────────────────────────────────────────────────────────────

/// <summary>
/// Photo information for a single aircraft, proxied from Planespotters.
/// Returned by GET /api/aircraft/{icao24}/photo.
/// </summary>
public sealed record PlanePhotoResponse(
    /// <summary>Large thumbnail image URL (hosted on Planespotters CDN).</summary>
    string  ThumbnailSrc,

    /// <summary>Link to the full photo page on planespotters.net.</summary>
    string  Link,

    /// <summary>Photographer display name.</summary>
    string  Photographer,

    /// <summary>Aircraft registration (e.g. "OO-SNB"), if available.</summary>
    string? AircraftReg,

    /// <summary>ICAO type code (e.g. "B738"), if available.</summary>
    string? AircraftType,

    /// <summary>Airline name, if available.</summary>
    string? Airline
);

