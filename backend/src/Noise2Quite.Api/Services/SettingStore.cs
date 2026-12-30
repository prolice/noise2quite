using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Services;

/// <summary>One number that an administrator can change, with what is accepted. The page draws its slider from it.</summary>
public sealed record Knob(string Name, double Min, double Max, double Step);

/// <summary>Settings of one function: only numbers, each with its limits.</summary>
public interface IKnobs
{
    static abstract string Key { get; }
    static abstract IReadOnlyList<Knob> Knobs { get; }
    /// <summary>What the limits of each number alone do not say. Null when it is fine.</summary>
    string? Conflict();
}

/// <summary>Settings of the functions of the site, kept in the database. A setting that is not there has its default value.</summary>
public sealed class SettingStore(AppDbContext db)
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    public async Task<T> GetAsync<T>(CancellationToken ct) where T : class, IKnobs, new()
    {
        var key  = T.Key;
        var json = await db.AppSettings.AsNoTracking().Where(s => s.Key == key).Select(s => s.Value).FirstOrDefaultAsync(ct);
        if (json is null) return new T();
        // Saved by another version, with other limits: the default ones rather than a function that fails.
        try { return JsonSerializer.Deserialize<T>(json, Web) is { } found && Error(found) is null ? found : new T(); }
        catch (JsonException) { return new T(); }
    }

    public async Task SetAsync<T>(T value, CancellationToken ct) where T : class, IKnobs
    {
        var row = await db.AppSettings.FindAsync([T.Key], ct);
        if (row is null) db.AppSettings.Add(row = new AppSetting { Key = T.Key });
        row.Value = JsonSerializer.Serialize(value, Web);
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Why these settings are refused, null when they are fine.</summary>
    public static string? Error<T>(T? value) where T : class, IKnobs
    {
        if (value is null) return "Give the settings.";
        foreach (var k in T.Knobs)
            if (Read(value, k.Name) is not { } n || !(n >= k.Min && n <= k.Max)) return FormattableString.Invariant($"{k.Name} must be between {k.Min} and {k.Max}.");
        return value.Conflict();
    }

    private static double? Read<T>(T value, string name) => JsonSerializer.SerializeToNode(value, Web)?[name]?.GetValue<double>();

    /// <summary>The same settings with one number changed. Null when that is refused.</summary>
    public static T? With<T>(T value, string name, double number) where T : class, IKnobs
    {
        if (T.Knobs.All(k => k.Name != name) || JsonSerializer.SerializeToNode(value, Web) is not JsonObject json) return null;
        json[name] = number == Math.Floor(number) ? JsonValue.Create((long)number) : JsonValue.Create(number);
        try { return json.Deserialize<T>(Web) is { } changed && Error(changed) is null ? changed : null; }
        catch (JsonException) { return null; }
    }
}
