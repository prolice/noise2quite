using FluentAssertions;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Api.Data;

namespace Noise2Quite.Api.Tests;

/// <summary>The database as it is opened on App Service (infra/main.bicep).</summary>
public sealed class DatabaseFileTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "n2q-db-" + Guid.NewGuid().ToString("N"));
    private string File => Path.Combine(_root, "data", "noise2quite.db");
    private string Connection => $"Data Source={File};Vfs=unix-dotfile";

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true);
    }

    private AppDbContext Open() => new(new DbContextOptionsBuilder<AppDbContext>().UseSqlite(Connection).Options);

    [Fact]
    public async Task ANewDatabase_IsCreatedInAMissingFolder_AndServesSeveralRequestsAtOnce()
    {
        if (OperatingSystem.IsWindows()) return;   // no such lock there
        DatabaseFile.Prepare(Connection, NullLogger.Instance);
        await using (var db = Open()) await db.Database.MigrateAsync();
        await using (var db = Open()) await db.Database.ExecuteSqlRawAsync("CREATE TABLE Probe (N INTEGER)");

        await Task.WhenAll(Enumerable.Range(0, 8).Select(n => Task.Run(async () =>
        {
            await using var db = Open();
            for (var i = 0; i < 5; i++) await db.Database.ExecuteSqlAsync($"INSERT INTO Probe VALUES ({n})");
        })));

        await using var after = Open();
        (await after.Database.SqlQueryRaw<int>("SELECT COUNT(*) AS Value FROM Probe").SingleAsync()).Should().Be(40);
        (await after.Database.SqlQueryRaw<string>("SELECT journal_mode AS Value FROM pragma_journal_mode").SingleAsync())
            .Should().Be("delete", "WAL needs shared memory, which a network share does not give");
        Directory.Exists(File + ".lock").Should().BeFalse();
    }

    [Fact]
    public void ALockLeftBehind_IsRemoved_ButNotOneInUse()
    {
        var held = Directory.CreateDirectory(File + ".lock");
        DatabaseFile.Prepare(Connection, NullLogger.Instance);
        Directory.Exists(held.FullName).Should().BeTrue();

        Directory.SetLastWriteTimeUtc(held.FullName, DateTime.UtcNow.AddMinutes(-5));
        DatabaseFile.Prepare($"Data Source={File}", NullLogger.Instance);
        Directory.Exists(held.FullName).Should().BeTrue("it is not a lock with the usual locking");
        DatabaseFile.Prepare(Connection, NullLogger.Instance);
        Directory.Exists(held.FullName).Should().BeFalse();
    }
}
