using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Common;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Named points and published routes of an airport (SID, STAR, approaches). They come from the national AIP, whose
/// publisher restricts their redistribution: they are not in the repository, an administrator loads them, and only
/// the accounts with <see cref="PermissionCodes.ViewAirportProcedures"/> receive them.
/// </summary>
public sealed class AirportProceduresService(AppDbContext db)
{
    public const int MaxBytes = 512_000;
    private const int MaxFixes = 500, MaxProcedures = 300, MaxPathPoints = 400;
    private static readonly string[] Kinds = ["SID", "STAR", "APP"], Roles = ["waypoint", "iaf", "if", "faf", "hold"];

    private static string Key(string icao) => $"airport-procedures:{icao.ToUpperInvariant()}";

    public static bool IsIcao(string icao) => icao.Length == 4 && icao.All(char.IsAsciiLetterOrDigit);

    public Task<string?> ReadAsync(string icao, CancellationToken ct)
        => db.AppSettings.AsNoTracking().Where(s => s.Key == Key(icao)).Select(s => s.Value).FirstOrDefaultAsync(ct)!;

    public async Task SaveAsync(string icao, string json, CancellationToken ct)
    {
        var row = await db.AppSettings.FindAsync([Key(icao)], ct);
        if (row is null) db.AppSettings.Add(row = new AppSetting { Key = Key(icao) });
        row.Value = json;
        await db.SaveChangesAsync(ct);
    }

    public async Task<bool> DeleteAsync(string icao, CancellationToken ct)
        => await db.AppSettings.Where(s => s.Key == Key(icao)).ExecuteDeleteAsync(ct) > 0;

    /// <summary>
    /// Keeps the known fields only, so that nothing else is stored nor sent to browsers.
    /// Returns null and says why when the file is not what the map can draw.
    /// </summary>
    public static string? Clean(JsonElement file, out string error, out int fixes, out int procedures)
    {
        fixes = procedures = 0;
        if (file.ValueKind != JsonValueKind.Object) { error = "Send an object with 'fixes' and 'procedures'."; return null; }
        if (!List(file, "fixes", MaxFixes, out var fixList) || !List(file, "procedures", MaxProcedures, out var procedureList))
        { error = $"'fixes' (at most {MaxFixes}) and 'procedures' (at most {MaxProcedures}) must be lists."; return null; }

        var outFixes = new JsonArray();
        foreach (var f in fixList)
        {
            if (Name(f, "id", 12) is not { } id || !Position(f, out var lat, out var lon)) { error = "A fix needs an id, a lat and a lon."; return null; }
            var fix = new JsonObject { ["id"] = id, ["lat"] = lat, ["lon"] = lon };
            if (Name(f, "role", 12) is { } role) { if (!Roles.Contains(role)) { error = $"Fix {id}: unknown role."; return null; } fix["role"] = role; }
            if (f.TryGetProperty("flyOver", out var over) && over.ValueKind == JsonValueKind.True) fix["flyOver"] = true;
            outFixes.Add(fix);
        }

        var outProcedures = new JsonArray();
        foreach (var p in procedureList)
        {
            if (Name(p, "id", 40) is not { } id || Name(p, "kind", 4) is not { } kind || !Kinds.Contains(kind)) { error = "A procedure needs an id and a kind: SID, STAR or APP."; return null; }
            if (!p.TryGetProperty("path", out var path) || path.ValueKind != JsonValueKind.Array || path.GetArrayLength() is < 2 or > MaxPathPoints) { error = $"Procedure {id}: its path needs 2 to {MaxPathPoints} points."; return null; }
            var outPath = new JsonArray();
            foreach (var point in path.EnumerateArray())
            {
                if (point.ValueKind != JsonValueKind.Array || point.GetArrayLength() != 2 || !Degrees(point[0], 90, out var lat) || !Degrees(point[1], 180, out var lon))
                { error = $"Procedure {id}: a point of its path is not [lat, lon]."; return null; }
                outPath.Add(new JsonArray(lat, lon));
            }
            // "04L/R": both runways. A name that is too long must not become "every runway".
            if (p.TryGetProperty("runway", out var rw) && rw.ValueKind == JsonValueKind.String && rw.GetString()!.Length > 8) { error = $"Procedure {id}: its runway is too long."; return null; }
            var via = new JsonArray();
            if (p.TryGetProperty("via", out var names) && names.ValueKind == JsonValueKind.Array)
                foreach (var n in names.EnumerateArray().Take(MaxPathPoints))
                    if (n.ValueKind == JsonValueKind.String && n.GetString() is { Length: > 0 and <= 12 } name) via.Add(name);
            var procedure = new JsonObject { ["id"] = id, ["kind"] = kind, ["runway"] = Name(p, "runway", 8) ?? "", ["via"] = via, ["path"] = outPath };
            if (p.TryGetProperty("approximate", out var rough) && rough.ValueKind == JsonValueKind.True) procedure["approximate"] = true;
            outProcedures.Add(procedure);
        }

        error = "";
        (fixes, procedures) = (outFixes.Count, outProcedures.Count);
        var cleaned = new JsonObject { ["fixes"] = outFixes, ["procedures"] = outProcedures };
        if (Name(file, "airac", 120) is { } airac) cleaned["airac"] = airac;
        return cleaned.ToJsonString();
    }

    private const double AtTheAirport_km = 10;

    /// <summary>
    /// False when the departures begin elsewhere: the file of another airport. Arrivals say nothing, they begin far away.
    /// </summary>
    public static bool StartsAt(string cleaned, double lat, double lon)
    {
        using var file = JsonDocument.Parse(cleaned);
        return file.RootElement.GetProperty("procedures").EnumerateArray().Where(p => p.GetProperty("kind").GetString() == "SID")
            .Select(p => p.GetProperty("path")[0]).All(p => Geo.HaversineKm(p[0].GetDouble(), p[1].GetDouble(), lat, lon) <= AtTheAirport_km);
    }

    private static bool List(JsonElement o, string name, int max, out List<JsonElement> items)
    {
        items = [];
        if (!o.TryGetProperty(name, out var list) || list.ValueKind != JsonValueKind.Array || list.GetArrayLength() > max) return false;
        items = [.. list.EnumerateArray()];
        return items.All(i => i.ValueKind == JsonValueKind.Object);
    }

    private static string? Name(JsonElement o, string name, int max)
        => o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && v.GetString() is { Length: > 0 } s && s.Length <= max ? s : null;

    private static bool Position(JsonElement o, out double lat, out double lon)
    {
        lat = lon = 0;
        return o.TryGetProperty("lat", out var a) && Degrees(a, 90, out lat) && o.TryGetProperty("lon", out var b) && Degrees(b, 180, out lon);
    }

    private static bool Degrees(JsonElement v, double limit, out double degrees)
    {
        degrees = 0;
        return v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out degrees) && Math.Abs(degrees) <= limit;
    }
}
