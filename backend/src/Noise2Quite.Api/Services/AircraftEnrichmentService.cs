using Noise2Quite.Api.Models;
namespace Noise2Quite.Api.Services;
/// <summary>
/// Full enrichment pipeline:
///
///  Phase 0  (parallel)
///    ├── OpenSky metadata  → typecode + model  (most authoritative)
///    └── OpenSky flights   → origin/destination + authoritative callsign
///
///  Phase 0b registry typecode / model → noise DB (sure matches only)
///
///  Phase 1  typeHint → Wikidata ICAO / IATA / label
///  Phase 1b typeHint → noise DB
///
///  Phase 2  Wikidata result → noise DB
/// </summary>
public sealed class AircraftEnrichmentService
{
    private readonly WikidataAircraftService            _wikidata;
    private readonly NoiseDataService                   _noise;
    private readonly OpenSkyFlightInfoService           _flightInfo;
    private readonly AircraftCsvMetadataService         _csvMeta;
    private readonly ILogger<AircraftEnrichmentService> _log;
    public AircraftEnrichmentService(
        WikidataAircraftService            wikidata,
        NoiseDataService                   noise,
        OpenSkyFlightInfoService           flightInfo,
        AircraftCsvMetadataService         csvMeta,
        ILogger<AircraftEnrichmentService> log)
    {
        _wikidata   = wikidata;
        _noise      = noise;
        _flightInfo = flightInfo;
        _csvMeta    = csvMeta;
        _log        = log;
    }
    public async Task<AircraftTypeResponse> EnrichAsync(
        string icao24, string? typeHint, string? callsign = null,
        string? originCountry = null, CancellationToken ct = default)
    {
        WikidataAircraftType? wikidataType = null;
        NoiseDataResponse?    noiseData    = null;
        string?               noiseQuery   = null;
        string                source       = "none";
        var                   hintsTried   = new List<string>();
        // ── Phase 0: CSV metadata (sync, O(1)) + flight route (async) ────────
        hintsTried.Add($"csv-meta:{icao24}");
        hintsTried.Add($"opensky-flight:{icao24}");
        var metadata    = _csvMeta.Lookup(icao24);
        var flightRoute = await SafeGetFlightRouteAsync(icao24, callsign, ct);
        // Prefer authoritative callsign from flight record
        if (flightRoute?.Callsign is { Length: > 0 } fc) callsign = fc;
        // Override typeHint with metadata typecode (most reliable)
        if (!string.IsNullOrWhiteSpace(metadata?.Typecode))
            typeHint = metadata.Typecode!.Trim().ToUpperInvariant();
        else if (string.IsNullOrWhiteSpace(typeHint) && !string.IsNullOrWhiteSpace(metadata?.Model))
            typeHint = metadata.Model!.Trim();
        // ── Phase 0b: registry → noise DB (same rule as the noise computation) ─
        if (metadata is not null)
        {
            hintsTried.Add($"noise-metadata:{metadata.Typecode}/{metadata.Model}");
            noiseData = _noise.ForAircraft(metadata.Typecode, metadata.Model);
            if (noiseData is not null)
            {
                noiseQuery = noiseData.MatchedType;
                source     = "noise-metadata";
            }
        }
        // ── Phase 1: typeHint → Wikidata ──────────────────────────────────────
        if (!string.IsNullOrWhiteSpace(typeHint))
        {
            var h = typeHint.Trim();
            hintsTried.Add($"typeHint:{h}");
            if (h.Length is >= 2 and <= 6 && h == h.ToUpperInvariant())
            {
                wikidataType = await _wikidata.GetByIcaoDesignatorAsync(h, ct);
                if (wikidataType is not null) source = "wikidata-icao";
            }
            if (wikidataType is null && h.Length == 3)
            {
                wikidataType = await _wikidata.GetByIataCodeAsync(h, ct);
                if (wikidataType is not null) source = "wikidata-iata";
            }
            if (wikidataType is null)
            {
                wikidataType = await _wikidata.GetByLabelAsync(h, ct);
                if (wikidataType is not null) source = "wikidata-label";
            }
            // Phase 1b: typeHint → noise DB (only if the registry gave nothing)
            if (noiseData is null)
            {
                hintsTried.Add($"noise-typehint:{h}");
                noiseData = _noise.ForAircraft(h, h);
                if (noiseData is not null)
                {
                    noiseQuery = h;
                    if (source == "none") source = "noise-typehint";
                }
            }
        }
        // The callsign is never used to find the type: "BAW" is an airline, not a BAe 146.
        // ── Phase 2: Wikidata result → noise DB ─────────────────
        if (wikidataType is not null && noiseData is null)
        {
            hintsTried.Add($"noise-wikidata:{wikidataType.IcaoDesignator}/{wikidataType.Label}");
            noiseData = _noise.ForAircraft(wikidataType.IcaoDesignator, wikidataType.ModelName)
                     ?? _noise.ForAircraft(null, wikidataType.Label);
            noiseQuery = noiseData?.MatchedType;
        }
        _log.LogDebug(
            "[Enrichment] {I} src={S} meta=({T}/{M}) wiki='{W}' noise='{N}' route={R}",
            icao24, source, metadata?.Typecode, metadata?.Model,
            wikidataType?.Label, noiseData?.MatchedType,
            flightRoute is not null
                ? $"{flightRoute.OriginAirport?.Icao}->{flightRoute.DestinationAirport?.Icao}"
                : "none");
        return new AircraftTypeResponse(
            Icao24: icao24, WikidataType: wikidataType, NoiseData: noiseData,
            NoiseQueryString: noiseQuery, TypeSource: source, HintsTried: hintsTried,
            FlightRoute: flightRoute, Metadata: metadata);
    }
    private async Task<FlightRouteInfo?> SafeGetFlightRouteAsync(string i, string? cs, CancellationToken ct)
    {
        try { return await _flightInfo.GetFlightRouteAsync(i, cs, ct); }
        catch (Exception ex) { _log.LogWarning(ex, "[Enrichment] Route failed {I}.", i); return null; }
    }
}
