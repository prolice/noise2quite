using Microsoft.OpenApi.Models;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Endpoints;

public static class OverlayEndpoints
{
    private static readonly System.Text.RegularExpressions.Regex IcaoRegex =
        new(@"^[A-Z0-9]{4}$", System.Text.RegularExpressions.RegexOptions.Compiled);

    // ── Human-readable geometry hint per layer type ────────────────────────
    private static readonly string LayerTypeDoc = string.Join("\n", new[]
    {
        "| Layer type       | Expected geometry types                        |",
        "|------------------|------------------------------------------------|",
        "| RunwaysOverlay   | Polygon, LineString, MultiLineString            |",
        "| NavaidsOverlay   | Point, MultiPoint                              |",
        "| FixesOverlay     | Point, MultiPoint                              |",
        "| ProceduresSID    | LineString, MultiLineString (or Point)         |",
        "| ProceduresSTAR   | LineString, MultiLineString (or Point)         |",
        "| AirspaceCTR      | Polygon, MultiPolygon                          |",
        "| AirspaceOther    | Polygon, MultiPolygon                          |",
        "| GenericOverlay   | Any geometry type accepted                     |",
    });

    private const string GeoJsonFormatDoc = """
        The file must be valid GeoJSON (RFC 7946) with one of these root shapes:

        **FeatureCollection** (preferred):
        ```json
        {
          "type": "FeatureCollection",
          "features": [
            {
              "type": "Feature",
              "geometry": { "type": "Point", "coordinates": [4.4525, 50.4592] },
              "properties": { "name": "VOR EBCI", "freq": "116.4" }
            }
          ]
        }
        ```

        **Single Feature** (also accepted):
        ```json
        {
          "type": "Feature",
          "geometry": { "type": "Polygon", "coordinates": [[[4.45,50.45],[4.46,50.45],[4.46,50.46],[4.45,50.46],[4.45,50.45]]] },
          "properties": { "name": "RWY 25L" }
        }
        ```

        **Coordinate order**: `[longitude, latitude]` (WGS84, standard GeoJSON).
        **Max file size**: 5 MB. **Max JSON nesting**: 64 levels.
        """;

    public static IEndpointRouteBuilder MapOverlayEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/overlays").WithTags("Overlays");

        // ── POST /api/overlays/uploads ─────────────────────────────────────
        // Manually describe the multipart/form-data schema because Minimal API
        // reads the form via HttpContext and OpenAPI cannot infer the shape.
        group.MapPost("/uploads", UploadOverlay)
             .WithName("UploadOverlay")
             .RequireAuthorization("UploadOverlay")
             .WithSummary("Upload a GeoJSON/JSON overlay file.")
             .WithDescription($"""
                 Upload a GeoJSON or JSON file as a named overlay layer.

                 **Form fields**
                 - `layerType` (string, required) — one of the whitelisted layer types
                 - `icao` (string, optional) — 4-character ICAO code to attach the layer to a specific airport
                 - `file` (binary, required) — `.json` or `.geojson` file, max 5 MB

                 {LayerTypeDoc}

                 ---
                 {GeoJsonFormatDoc}
                 """)
             .Produces<OverlayUploadDto>(201)
             .Produces<object>(400)
             .Produces(413)
             .DisableAntiforgery()
             .WithOpenApi(op =>
             {
                 op.RequestBody = new OpenApiRequestBody
                 {
                     Required = true,
                     Description = "Multipart form with layerType, optional icao, and the GeoJSON file.",
                     Content = new Dictionary<string, OpenApiMediaType>
                     {
                         ["multipart/form-data"] = new OpenApiMediaType
                         {
                             Schema = new OpenApiSchema
                             {
                                 Type     = "object",
                                 Required = new HashSet<string> { "layerType", "file" },
                                 Properties = new Dictionary<string, OpenApiSchema>
                                 {
                                     ["layerType"] = new OpenApiSchema
                                     {
                                         Type        = "string",
                                         Description = "Layer type (whitelisted). Controls accepted geometry types and map z-order.",
                                         Enum        = Enum.GetNames<OverlayLayerType>()
                                                           .Select(n => (Microsoft.OpenApi.Any.IOpenApiAny)
                                                                new Microsoft.OpenApi.Any.OpenApiString(n))
                                                           .ToList(),
                                         Example     = new Microsoft.OpenApi.Any.OpenApiString("RunwaysOverlay"),
                                     },
                                     ["icao"] = new OpenApiSchema
                                     {
                                         Type        = "string",
                                         Nullable    = true,
                                         Pattern     = "^[A-Z0-9]{4}$",
                                         MinLength   = 4,
                                         MaxLength   = 4,
                                         Description = "Optional ICAO airport code (4 uppercase letters/digits). Leave empty for a global layer.",
                                         Example     = new Microsoft.OpenApi.Any.OpenApiString("EBCI"),
                                     },
                                     ["file"] = new OpenApiSchema
                                     {
                                         Type        = "string",
                                         Format      = "binary",
                                         Description = "GeoJSON or JSON file (.json / .geojson). Max 5 MB. Must contain a FeatureCollection or Feature at root.",
                                     },
                                 },
                             },
                             Encoding = new Dictionary<string, OpenApiEncoding>
                             {
                                 ["file"] = new OpenApiEncoding { ContentType = "application/geo+json, application/json" },
                             },
                         },
                     },
                 };
                 return op;
             });

        group.MapGet("/uploads", ListUploads)
             .WithName("ListUploads")
             .WithSummary("List uploaded overlays, optionally filtered by ICAO.")
             .WithDescription("Returns all uploads ordered by most-recent first. Pass `icao` to filter to a specific airport.")
             .Produces<IReadOnlyList<OverlayUploadDto>>(200)
             .WithOpenApi();

        group.MapGet("/uploads/{id}/geojson", GetGeoJson)
             .WithName("GetOverlayGeoJson")
             .WithSummary("Returns the raw GeoJSON content for a given upload.")
             .WithDescription("Returns `application/geo+json`. The response body is the exact file that was uploaded. Use this to render the layer in Leaflet.")
             .Produces<string>(200)
             .Produces<object>(404)
             .WithOpenApi();

        group.MapPut("/uploads/{id}/enabled", SetEnabled)
             .WithName("SetOverlayEnabled")
             .RequireAuthorization("UploadOverlay")
             .WithSummary("Enable or disable an uploaded overlay layer.")
             .WithDescription("When disabled, the layer is kept on disk but should be removed from the map. Returns the updated DTO.")
             .Produces<OverlayUploadDto>(200)
             .Produces<object>(404)
             .WithOpenApi();

        group.MapDelete("/uploads/{id}", DeleteUpload)
             .WithName("DeleteUpload")
             .RequireAuthorization("UploadOverlay")
             .WithSummary("Permanently delete an uploaded overlay.")
             .WithDescription("Deletes the file from disk, removes the metadata record, and invalidates the in-memory GeoJSON cache. Returns 204 on success.")
             .Produces(204)
             .Produces<object>(404)
             .WithOpenApi();

        group.MapGet("/layer-types", GetLayerTypes)
             .WithName("GetOverlayLayerTypes")
             .WithSummary("Returns the whitelisted overlay layer type names.")
             .WithDescription($"These are the only accepted values for the `layerType` form field.\n\n{LayerTypeDoc}")
             .Produces<string[]>(200)
             .WithOpenApi();

        return app;
    }

    // ── Handlers ──────────────────────────────────────────────────────────────

    private static async Task<IResult> UploadOverlay(
        HttpContext              ctx,
        OverlayUploadService     svc,
        ILoggerFactory           logFactory,
        CancellationToken        ct)
    {
        var log = logFactory.CreateLogger("OverlayEndpoints");
        if (!ctx.Request.HasFormContentType)
            return Results.BadRequest(new { error = "Request must be multipart/form-data." });

        IFormCollection form;
        try
        {
            form = await ctx.Request.ReadFormAsync(ct);
        }
        catch (BadHttpRequestException ex) when (ex.Message.Contains("Multipart body length limit"))
        {
            return Results.StatusCode(413);
        }
        catch (Exception)
        {
            return Results.BadRequest(new { error = "Could not parse form data." });
        }

        var layerTypeRaw = form["layerType"].FirstOrDefault();
        if (string.IsNullOrWhiteSpace(layerTypeRaw))
            return Results.BadRequest(new { error = "Field 'layerType' is required." });

        if (!Enum.TryParse<OverlayLayerType>(layerTypeRaw, ignoreCase: true, out var layerType))
        {
            var valid = string.Join(", ", Enum.GetNames<OverlayLayerType>());
            return Results.BadRequest(new { error = $"Invalid layerType '{Sanitize(layerTypeRaw)}'. Valid values: {valid}" });
        }

        var icaoRaw = form["icao"].FirstOrDefault()?.Trim().ToUpperInvariant();
        if (!string.IsNullOrEmpty(icaoRaw))
        {
            if (!IcaoRegex.IsMatch(icaoRaw))
                return Results.BadRequest(new { error = "ICAO code must be exactly 4 uppercase letters/digits (e.g. EBCI)." });
        }
        else
        {
            icaoRaw = null;
        }

        var file = form.Files.GetFile("file");
        if (file is null || file.Length == 0)
            return Results.BadRequest(new { error = "Field 'file' is required and must not be empty." });

        if (file.Length > OverlayUploadService.MaxFileSizeBytes)
            return Results.StatusCode(413);

        await using var stream = file.OpenReadStream();
        var (dto, error) = await svc.UploadAsync(
            layerType, icaoRaw,
            file.FileName, file.ContentType,
            stream, file.Length, ct);

        if (error is not null)
            return Results.BadRequest(new { error });

        return Results.Created($"/api/overlays/uploads/{dto!.Id}/geojson", dto);
    }

    private static IResult ListUploads(
        OverlayUploadService svc,
        string?              icao = null)
    {
        if (!string.IsNullOrWhiteSpace(icao))
        {
            var upper = icao.Trim().ToUpperInvariant();
            if (!IcaoRegex.IsMatch(upper))
                return Results.BadRequest(new { error = "Invalid ICAO filter. Must be 4 uppercase letters/digits." });
            return Results.Ok(svc.List(upper));
        }
        return Results.Ok(svc.List(null));
    }

    private static async Task<IResult> GetGeoJson(
        string               id,
        OverlayUploadService svc)
    {
        if (!IsValidId(id))
            return Results.BadRequest(new { error = "Invalid upload ID format." });

        var (json, found) = await svc.GetGeoJsonAsync(id);
        if (!found)
            return Results.NotFound(new { error = $"Upload '{id}' not found." });

        return Results.Content(json!, "application/geo+json");
    }

    private static async Task<IResult> SetEnabled(
        string                   id,
        SetOverlayEnabledRequest request,
        OverlayUploadService     svc,
        CancellationToken        ct)
    {
        if (!IsValidId(id))
            return Results.BadRequest(new { error = "Invalid upload ID format." });

        var ok = await svc.SetEnabledAsync(id, request.Enabled, ct);
        if (!ok)
            return Results.NotFound(new { error = $"Upload '{id}' not found." });

        var dto = svc.List(null).FirstOrDefault(u => u.Id == id);
        return dto is not null
            ? Results.Ok(dto)
            : Results.NotFound(new { error = $"Upload '{id}' not found." });
    }

    private static async Task<IResult> DeleteUpload(
        string               id,
        OverlayUploadService svc,
        CancellationToken    ct)
    {
        if (!IsValidId(id))
            return Results.BadRequest(new { error = "Invalid upload ID format." });

        var ok = await svc.DeleteAsync(id, ct);
        return ok
            ? Results.NoContent()
            : Results.NotFound(new { error = $"Upload '{id}' not found." });
    }

    private static IResult GetLayerTypes()
        => Results.Ok(Enum.GetNames<OverlayLayerType>());

    // ── Helpers ───────────────────────────────────────────────────────────────

    private static bool IsValidId(string id)
        => id.Length == 32 && id.All(c => c is (>= '0' and <= '9') or (>= 'a' and <= 'f'));

    private static string Sanitize(string? s) => (s ?? "")[..Math.Min(s?.Length ?? 0, 64)];
}


