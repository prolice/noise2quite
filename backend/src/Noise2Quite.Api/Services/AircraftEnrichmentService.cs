using Noise2Quite.Api.Models;
namespace Noise2Quite.Api.Services;
/// <summary>
/// Full enrichment pipeline:
///
///  Phase 0  (parallel)
///    ├── OpenSky metadata  → typecode + model  (most authoritative)
///    └── OpenSky flights   → origin/destination + authoritative callsign
///
///  Phase 0b planes.dat resolution
///    Takes metadata.typecode (ICAO) + metadata.model and resolves them
///    to a canonical full name via planes.dat (e.g. "B738" → "Boeing 737-800").
///    This canonical name is used as the primary noise-DB probe, which
///    eliminates false-positives from raw Levenshtein on short type codes.
///
///  Phase 1  typeHint → Wikidata ICAO / IATA / label
///  Phase 1b typeHint → noise DB via planes.dat candidates
///
///  Phase 2  callsign → prefix ICAO / stripped label / noise direct
///
///  Phase 3  Wikidata result → noise DB via planes.dat candidates
/// </summary>
public sealed class AircraftEnrichmentService
{
    private readonly WikidataAircraftService            _wikidata;
    private readonly NoiseDataService                   _noise;
    private readonly OpenSkyFlightInfoService           _flightInfo;
    private readonly OpenSkyMetadataService             _metadata;
    private readonly PlanesDatService                   _planesDat;
    private readonly ILogger<AircraftEnrichmentService> _log;
    public AircraftEnrichmentService(
        WikidataAircraftService            wikidata,
        NoiseDataService                   noise,
        OpenSkyFlightInfoService           flightInfo,
        OpenSkyMetadataService             metadata,
        PlanesDatService                   planesDat,
        ILogger<AircraftEnrichmentService> log)
    {
        _wikidata  = wikidata;
        _noise     = noise;
        _flightInfo = flightInfo;
        _metadata  = metadata;
        _planesDat = planesDat;
        _log       = log;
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
        // ── Phase 0: parallel metadata + flight route ─────────────────────────
        hintsTried.Add($"opensky-meta:{icao24}");
        hintsTried.Add($"opensky-flight:{icao24}");
        var metaTask  = SafeGetMetadataAsync(icao24, ct);
        var routeTask = SafeGetFlightRouteAsync(icao24, callsign, ct);
        await Task.WhenAll(metaTask, routeTask);
        var metadata    = metaTask.Result;
        var flightRoute = routeTask.Result;
        // Prefer authoritative callsign from flight record
        if (flightRoute?.Callsign is { Length: > 0 } fc) callsign = fc;
        // Override typeHint with metadata typecode (most reliable)
        if (!string.IsNullOrWhiteSpace(metadata?.Typecode))
            typeHint = metadata.Typecode!.Trim().ToUpperInvariant();
        else if (string.IsNullOrWhiteSpace(typeHint) && !string.IsNullOrWhiteSpace(metadata?.Model))
            typeHint = metadata.Model!.Trim();
        // ── Phase 0b: planes.dat → noise DB (metadata-driven, highest precision) ─
        // Use typecode + model to get canonical full name from planes.dat,
        // then probe the noise DB with that name first.
        // This avoids false positives from raw Levenshtein on short ICAO codes.
        if (metadata is not null &&
            (!string.IsNullOrWhiteSpace(metadata.Typecode) || !string.IsNullOrWhiteSpace(metadata.Model)))
        {
            var candidates = _planesDat.GetNoiseCandidates(metadata.Typecode, metadata.Model);
            foreach (var candidate in candidates)
            {
                hintsTried.Add($"planesdat-noise:{candidate}");
                noiseData = _noise.Lookup(candidate);
                if (noiseData is not null)
                {
                    noiseQuery = candidate;
                    source     = "planesdat-metadata";
                    break;
                }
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
            // Phase 1b: typeHint → planes.dat → noise DB (only if no metadata path succeeded)
            if (noiseData is null)
            {
                var pEntry = _planesDat.Resolve(h);
                if (pEntry is not null)
                {
                    hintsTried.Add($"planesdat-typehint:{pEntry.FullName}");
                    noiseData  = _noise.Lookup(pEntry.FullName);
                    noiseQuery = pEntry.FullName;
                    if (noiseData is not null && source == "none") source = "planesdat-typehint";
                }
            }
            // Last resort: raw typeHint direct to noise DB
            if (noiseData is null)
            {
                hintsTried.Add($"noise-direct:{h}");
                noiseData  = _noise.Lookup(h);
                noiseQuery = h;
                if (noiseData is not null && source == "none") source = "noise-direct";
            }
        }
        // ── Phase 2: callsign fallbacks ───────────────────────────────────────
        if (wikidataType is null && noiseData is null && !string.IsNullOrWhiteSpace(callsign))
        {
            var cs = callsign.Trim().ToUpperInvariant();
            if (cs.Length >= 2)
            {
                foreach (var len in new[] { 4, 3, 2 }.Where(l => l <= cs.Length))
                {
                    var prefix = cs[..len];
                    hintsTried.Add($"callsign-prefix:{prefix}");
                    wikidataType = await _wikidata.GetByIcaoDesignatorAsync(prefix, ct);
                    if (wikidataType is not null) { source = "wikidata-callsign-icao"; break; }
                }
            }
            if (wikidataType is null)
            {
                var stripped = cs.TrimEnd('0','1','2','3','4','5','6','7','8','9');
                if (stripped.Length >= 2 && stripped != cs)
                {
                    hintsTried.Add($"callsign-stripped:{stripped}");
                    wikidataType = await _wikidata.GetByLabelAsync(stripped, ct);
                    if (wikidataType is not null) source = "wikidata-callsign-label";
                }
            }
            if (noiseData is null)
            {
                hintsTried.Add($"callsign-noise:{cs}");
                noiseData  = _noise.Lookup(cs);
                noiseQuery = cs;
                if (noiseData is not null && source == "none") source = "noise-callsign";
            }
        }
        // ── Phase 3: Wikidata result → planes.dat → noise DB ─────────────────
        if (wikidataType is not null && noiseData is null)
        {
            // Build candidates: try planes.dat for each Wikidata string first
            var wdStrings = new[]
                { wikidataType.ModelName, wikidataType.Label, wikidataType.IcaoDesignator }
                .Where(s => !string.IsNullOrWhiteSpace(s)).Cast<string>();
            foreach (var wdStr in wdStrings)
            {
                // Try planes.dat resolution first
                var pEntry = _planesDat.Resolve(wdStr);
                if (pEntry is not null)
                {
                    hintsTried.Add($"planesdat-wikidata:{pEntry.FullName}");
                    noiseData = _noise.Lookup(pEntry.FullName);
                    if (noiseData is not null)
                    {
                        noiseQuery = pEntry.FullName;
                        source     = "planesdat-wikidata";
                        break;
                    }
                }
                // Direct noise lookup as fallback
                hintsTried.Add($"wikidata-noise:{wdStr}");
                noiseData = _noise.Lookup(wdStr);
                if (noiseData is not null) { noiseQuery = wdStr; break; }
            }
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
    private async Task<OpenSkyAircraftMetadata?> SafeGetMetadataAsync(string i, CancellationToken ct)
    {
        try { return await _metadata.GetMetadataAsync(i, ct); }
        catch (Exception ex) { _log.LogWarning(ex, "[Enrichment] Meta failed {I}.", i); return null; }
    }
    private async Task<FlightRouteInfo?> SafeGetFlightRouteAsync(string i, string? cs, CancellationToken ct)
    {
        try { return await _flightInfo.GetFlightRouteAsync(i, cs, ct); }
        catch (Exception ex) { _log.LogWarning(ex, "[Enrichment] Route failed {I}.", i); return null; }
    }
}