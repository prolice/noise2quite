namespace Noise2Quite.Api.Models;

// ─── Overlay Upload Layer Types ────────────────────────────────────────────────

/// <summary>
/// Whitelist of supported overlay layer types for uploaded GeoJSON files.
/// Both frontend and backend must keep this enum in sync.
/// </summary>
public enum OverlayLayerType
{
    RunwaysOverlay,
    NavaidsOverlay,
    FixesOverlay,
    ProceduresSID,
    ProceduresSTAR,
    AirspaceCTR,
    AirspaceOther,
    GenericOverlay,
}

// ─── Upload DTOs ───────────────────────────────────────────────────────────────

/// <summary>Full metadata returned after upload or from list endpoint.</summary>
public sealed record OverlayUploadDto(
    string          Id,
    OverlayLayerType LayerType,
    string?         Icao,
    string          OriginalFileName,
    string          StoredFileName,
    int             FeatureCount,
    string[]        GeometryTypes,
    DateTime        CreatedAtUtc,
    bool            Enabled
);

/// <summary>Persisted metadata for one upload (stored in uploads.json).</summary>
public sealed class OverlayUploadRecord
{
    public string           Id               { get; set; } = string.Empty;
    public OverlayLayerType LayerType        { get; set; }
    public string?          Icao             { get; set; }
    public string           OriginalFileName { get; set; } = string.Empty;
    public string           StoredFileName   { get; set; } = string.Empty;
    public int              FeatureCount     { get; set; }
    public string[]         GeometryTypes    { get; set; } = [];
    public DateTime         CreatedAtUtc     { get; set; }
    public bool             Enabled          { get; set; } = true;

    public OverlayUploadDto ToDto() => new(
        Id, LayerType, Icao, OriginalFileName, StoredFileName,
        FeatureCount, GeometryTypes, CreatedAtUtc, Enabled);
}

/// <summary>Request body for the enable/disable toggle endpoint.</summary>
public sealed record SetOverlayEnabledRequest(bool Enabled);

