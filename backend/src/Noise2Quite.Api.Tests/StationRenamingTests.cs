using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Tests;

/// <summary>A station that an administrator had set online keeps its settings under its new number, and only there.</summary>
public sealed class StationRenamingTests
{
    [Fact]
    public async Task SettingsFollowTheStation()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseSqlite(connection).Options);
        var steps = db.GetService<IMigrator>();
        await steps.MigrateAsync("20270101151409_FlightDensity");
        NoisePoint Row(string airport, string id) => new() { Airport = airport, PointId = id, Name = "Old", Lat = 50, Lon = 4, Enabled = false, ConeHalfAngleDeg = 85, Settings = "{}" };
        db.AddRange(Row("EBCI", "F119"), Row("EBLG", "F005"), Row("EBCI", "F901"), Row("EBBR", "F119"));
        await db.SaveChangesAsync();

        await steps.MigrateAsync();
        db.ChangeTracker.Clear();

        var rows = await db.NoisePoints.OrderBy(p => p.Id).ToListAsync();
        Assert.Equal(["EBCI VNT119", "EBLG VNT205", "EBCI F901", "EBBR F119"], rows.Select(p => $"{p.Airport} {p.PointId}"));
        Assert.All(rows, p => Assert.Equal((false, 85d, "{}"), (p.Enabled, p.ConeHalfAngleDeg, p.Settings)));
        Assert.Equal("Rue René Delhaize 64, Ransart", rows[0].Name);
        Assert.Equal(("Old", 50d), (rows[2].Name, rows[2].Lat));
    }

    /// <summary>What the migration writes is what the files ship: otherwise a station set online would stand elsewhere.</summary>
    [Fact]
    public async Task ThePlacesAreThoseOfTheFiles()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseSqlite(connection).Options);
        var steps = db.GetService<IMigrator>();
        await steps.MigrateAsync("20270101151409_FlightDensity");
        foreach (var n in Enumerable.Range(1, 119)) db.Add(new NoisePoint { Airport = n < 100 ? "EBLG" : "EBCI", PointId = $"F{n:000}", Name = "Old" });
        await db.SaveChangesAsync();
        await steps.MigrateAsync();
        db.ChangeTracker.Clear();

        foreach (var (icao, first) in new[] { ("EBCI", "VNT101"), ("EBLG", "VNT201") })
        {
            var file = System.Text.Json.JsonDocument.Parse(await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "resources", "virtualNoisePoints", $"virtual_noise_points_{icao.ToLowerInvariant()}.json")))
                .RootElement.EnumerateArray().Select(p => (p.GetProperty("id").GetString(), p.GetProperty("name").GetString(), p.GetProperty("lat").GetDouble(), p.GetProperty("lon").GetDouble(), (double?)p.GetProperty("groundM").GetDouble())).ToList();
            Assert.Equal((17, first), (file.Count, file[0].Item1));
            var moved = (await db.NoisePoints.Where(p => p.Airport == icao && p.PointId.StartsWith("VNT")).OrderBy(p => p.PointId).ToListAsync())
                .Select(p => ((string?)p.PointId, (string?)p.Name, p.Lat, p.Lon, p.GroundM)).ToList();
            Assert.Equal(file, moved);
        }
    }
}
