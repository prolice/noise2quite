using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// The airports of the site, and the one that the running request is about.
///
/// A sheet shipped with the application (resources/airports/ICAO.json) is replaced by the one saved online, in AppSettings.
/// Each request says which airport it is about (<see cref="AirportOfRequest"/>); a background service says it with <see cref="Use"/>.
/// Without either, it is <see cref="Default"/>. Nothing one visitor chooses changes what another one sees.
/// </summary>
public sealed class Airports
{
    public const string DefaultIcao = "EBCI";
    private const string KeyPrefix = "airport:", GroundPrefix = "airport-ground:";
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    private readonly ILogger<Airports>     _log;
    private readonly IServiceScopeFactory? _scopes;
    private readonly IReadOnlyList<ActiveAirport> _shipped;
    private readonly AsyncLocal<ActiveAirport?>   _here = new();
    private volatile IReadOnlyDictionary<string, ActiveAirport> _all;
    private volatile IReadOnlyDictionary<string, string> _grounds = new Dictionary<string, string>();

    /// <param name="scopes">Without it, only the shipped sheets.</param>
    public Airports(ILogger<Airports> log, ResourcePathResolver files, IServiceScopeFactory? scopes = null)
    {
        (_log, _scopes) = (log, scopes);
        var folder = files.ResolveDirectory("resources", "airports");
        _shipped = Directory.Exists(folder) ? Directory.GetFiles(folder, "*.json").Select(f => Read(File.ReadAllText(f), f)).OfType<ActiveAirport>().ToList() : [];
        // The database may not be ready yet: the application calls Reload() once it is.
        _all = ByCode(_shipped);
    }

    /// <summary>That of the running request, or <see cref="Default"/>.</summary>
    public ActiveAirport Current => _here.Value ?? Default;

    /// <summary>For an address without an airport, and the only one with live traffic.</summary>
    public ActiveAirport Default => Find(DefaultIcao) ?? new ActiveAirport();

    /// <summary>Those being prepared included.</summary>
    public IReadOnlyList<ActiveAirport> All => _all.Values.OrderBy(a => a.Icao != DefaultIcao).ThenBy(a => a.City, StringComparer.OrdinalIgnoreCase).ToList();
    public IReadOnlyList<ActiveAirport> Open => All.Where(a => a.Open).ToList();
    public ActiveAirport? Find(string icao) => _all.GetValueOrDefault(icao.Trim());
    public bool IsShipped(string icao) => _shipped.Any(a => a.Icao.Equals(icao, StringComparison.OrdinalIgnoreCase));

    /// <summary>What runs until the end of this block, and what it starts, is about this airport.</summary>
    public IDisposable Use(ActiveAirport airport)
    {
        var before = _here.Value;
        _here.Value = airport;
        return new Back(() => _here.Value = before);
    }

    /// <summary>Reads the database again.</summary>
    public void Reload()
    {
        if (_scopes is null) return;
        using var scope = _scopes.CreateScope();
        var settings = scope.ServiceProvider.GetRequiredService<AppDbContext>().AppSettings.AsNoTracking();
        var saved = settings.Where(s => s.Key.StartsWith(KeyPrefix)).ToList();
        _grounds  = settings.Where(s => s.Key.StartsWith(GroundPrefix)).ToDictionary(s => s.Key[GroundPrefix.Length..], s => s.Value, StringComparer.OrdinalIgnoreCase);
        _all = ByCode(_shipped.Concat(saved.Select(s => Read(s.Value, s.Key)).OfType<ActiveAirport>()));
    }

    /// <summary>For Noise2Quite.TrackAgent, which has no database: the airports to record, as the site gives them.</summary>
    public void Take(IReadOnlyList<(AirportSheet Sheet, string? Ground)> given)
    {
        if (_scopes is not null) throw new InvalidOperationException("The airports come from the database.");
        _grounds = given.Where(g => g.Ground is not null).ToDictionary(g => g.Sheet.Icao, g => g.Ground!, StringComparer.OrdinalIgnoreCase);
        _all     = ByCode(_shipped.Concat(given.Where(g => g.Sheet.Error() is null).Select(g => ActiveAirport.Of(g.Sheet))));
    }

    /// <summary>The ground map read online for this airport; it comes before the shipped one.</summary>
    public string? GroundOf(string icao) => _grounds.GetValueOrDefault(icao);

    public Task SaveAsync(AirportSheet sheet, CancellationToken ct)
        => sheet.Error() is { } error ? throw new ArgumentException(error, nameof(sheet)) : KeepAsync(KeyPrefix + sheet.Icao, JsonSerializer.Serialize(sheet, Web), ct);

    public Task SaveGroundAsync(string icao, string map, CancellationToken ct) => KeepAsync(GroundPrefix + icao, map, ct);

    /// <summary>What was saved online for it. A shipped airport is then again as shipped.</summary>
    public async Task ForgetAsync(string icao, CancellationToken ct)
    {
        await KeepAsync(KeyPrefix + icao, null, ct);
        await KeepAsync(GroundPrefix + icao, null, ct);
    }

    private async Task KeepAsync(string key, string? value, CancellationToken ct)
    {
        using var scope = (_scopes ?? throw new InvalidOperationException("The airports cannot be changed without a database.")).CreateScope();
        var db  = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var row = await db.AppSettings.FindAsync([key], ct);
        if (value is null) { if (row is not null) db.AppSettings.Remove(row); }
        else
        {
            if (row is null) db.AppSettings.Add(row = new AppSetting { Key = key });
            row.Value = value;
        }
        await db.SaveChangesAsync(ct);
        Reload();
    }

    /// <summary>The last one of the list wins.</summary>
    private static Dictionary<string, ActiveAirport> ByCode(IEnumerable<ActiveAirport> airports)
    {
        var all = new Dictionary<string, ActiveAirport>(StringComparer.OrdinalIgnoreCase);
        foreach (var a in airports) all[a.Icao] = a;
        return all;
    }

    /// <summary>One sheet that cannot be read must not stop the others.</summary>
    private ActiveAirport? Read(string json, string where)
    {
        string? error;
        try
        {
            var sheet = JsonSerializer.Deserialize<AirportSheet>(json, Web);
            if ((error = sheet is null ? "empty" : sheet.Error()) is null) return ActiveAirport.Of(sheet!);
        }
        catch (JsonException ex) { error = ex.Message; }
        _log.LogError("[Airports] {Where} is left out: {Error}", where, error);
        return null;
    }

    private sealed class Back(Action end) : IDisposable { public void Dispose() => end(); }
}

/// <summary>"?airport=EBLG" says which airport a request is about. Without it: <see cref="Airports.Default"/>.</summary>
public static class AirportOfRequest
{
    public const string Name = "airport";

    /// <summary>After the authentication: an airport being prepared is for administrators only.</summary>
    public static IApplicationBuilder UseAirportOfRequest(this IApplicationBuilder app) => app.Use(async (context, next) =>
    {
        if (context.Request.Query[Name] is not [{ Length: > 0 } code]) { await next(context); return; }
        var airports = context.RequestServices.GetRequiredService<Airports>();
        if (airports.Find(code) is not { } airport || !airport.Open && !context.User.HasClaim("permission", PermissionCodes.ViewAdminPanel))
        {
            // Never the default one instead: the answer would look like that of the airport asked for.
            await Results.NotFound(new { error = "This airport is not on the site." }).ExecuteAsync(context);
            return;
        }
        using (airports.Use(airport)) await next(context);
    });
}
