using System.Text.Json.Nodes;
using Microsoft.OpenApi;
using Noise2Quite.Api.Models;
using Swashbuckle.AspNetCore.SwaggerGen;

namespace Noise2Quite.Api.Endpoints;

/// <summary>
/// Describes the multipart/form-data body of <c>POST /api/overlays/uploads</c>.
/// The handler reads the form through HttpContext, so the shape cannot be inferred.
/// </summary>
public sealed class OverlayUploadOperationFilter : IOperationFilter
{
    public void Apply(OpenApiOperation operation, OperationFilterContext context)
    {
        if (operation.OperationId != "UploadOverlay") return;

        operation.RequestBody = new OpenApiRequestBody
        {
            Required    = true,
            Description = "Multipart form with layerType, optional icao, and the GeoJSON file.",
            Content     = new Dictionary<string, IOpenApiMediaType>
            {
                ["multipart/form-data"] = new OpenApiMediaType
                {
                    Schema = new OpenApiSchema
                    {
                        Type       = JsonSchemaType.Object,
                        Required   = new HashSet<string> { "layerType", "file" },
                        Properties = new Dictionary<string, IOpenApiSchema>
                        {
                            ["layerType"] = new OpenApiSchema
                            {
                                Type        = JsonSchemaType.String,
                                Description = "Layer type (whitelisted). Controls accepted geometry types and map z-order.",
                                Enum        = Enum.GetNames<OverlayLayerType>()
                                                  .Select(n => (JsonNode)JsonValue.Create(n))
                                                  .ToList(),
                                Example     = "RunwaysOverlay",
                            },
                            ["icao"] = new OpenApiSchema
                            {
                                Type        = JsonSchemaType.String | JsonSchemaType.Null,
                                Pattern     = "^[A-Z0-9]{4}$",
                                MinLength   = 4,
                                MaxLength   = 4,
                                Description = "Optional ICAO airport code (4 uppercase letters/digits). Leave empty for a global layer.",
                                Example     = "EBCI",
                            },
                            ["file"] = new OpenApiSchema
                            {
                                Type        = JsonSchemaType.String,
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
    }
}
