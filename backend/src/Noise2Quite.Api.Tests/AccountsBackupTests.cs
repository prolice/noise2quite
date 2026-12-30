using System.IO.Compression;
using Azure;
using Azure.Storage.Blobs;
using FluentAssertions;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

public sealed class AccountsBackupTests : IDisposable
{
    private readonly DirectoryInfo _root = Directory.CreateTempSubdirectory("n2q-backup-test-");
    private readonly MemoryStore _store = new();
    private readonly Clock _clock = new();

    // As opened on App Service (infra/main.bicep)
    private string Connection => $"Data Source={Path.Combine(_root.FullName, "accounts.db")}{(OperatingSystem.IsWindows() ? "" : ";Vfs=unix-dotfile")}";

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        _root.Delete(recursive: true);
    }

    private AccountsBackupService Service(IBackupStore? store = null, string? connection = null)
        => new(store ?? _store, connection ?? Connection, NullLogger<AccountsBackupService>.Instance, _clock);

    private async Task CreateAsync()
    {
        await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseSqlite(Connection).Options);
        await db.Database.MigrateAsync();
    }

    [Fact]
    public async Task ACopy_CanBeOpenedAsTheDatabase_AfterUnpacking()
    {
        await CreateAsync();
        await using var original = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseSqlite(Connection).Options);
        var levels = await original.AccessLevels.CountAsync();

        (await Service().RunAsync(default)).Should().BeTrue();

        var restored = Path.Combine(_root.FullName, "restored.db");
        await using (var from = new GZipStream(new MemoryStream(_store.Saved["noise2quite-2026-12-30.db.gz"]), CompressionMode.Decompress))
        await using (var to = File.Create(restored)) await from.CopyToAsync(to);
        await using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseSqlite($"Data Source={restored}").Options);
        (await db.Database.GetPendingMigrationsAsync()).Should().BeEmpty();
        (await db.AccessLevels.CountAsync()).Should().Be(levels).And.BePositive();
    }

    [Fact]
    public async Task OneCopyADay()
    {
        await CreateAsync();
        (await Service().RunAsync(default)).Should().BeTrue();
        (await Service().RunAsync(default)).Should().BeFalse("a restart does not save the same day again");
        _clock.Now = _clock.Now.AddDays(1);
        (await Service().RunAsync(default)).Should().BeTrue();
        _store.Saved.Should().HaveCount(2);
    }

    [Fact]
    public async Task ADamagedDatabase_IsNeverSaved()
    {
        var broken = Path.Combine(_root.FullName, "broken.db");
        await File.WriteAllTextAsync(broken, new string('x', 8192));
        await FluentActions.Awaiting(() => Service(connection: $"Data Source={broken}").RunAsync(default)).Should().ThrowAsync<SqliteException>();
        _store.Saved.Should().BeEmpty();
    }

    /// <summary>The real client against Azurite. Set N2Q_TEST_BLOBS to its connection string.</summary>
    [BlobsFact]
    public async Task TheContainer_KeepsTheFirstCopyOfADay()
    {
        await CreateAsync();
        var container = new BlobContainerClient(BlobsFactAttribute.Blobs, "test-" + Guid.NewGuid().ToString("N"));
        await container.CreateAsync();
        try
        {
            var store = new BlobBackupStore(container);
            (await Service(store).RunAsync(default)).Should().BeTrue();
            (await Service(store).RunAsync(default)).Should().BeFalse();
            await FluentActions.Awaiting(() => store.SaveAsync("noise2quite-2026-12-30.db.gz", new MemoryStream([1]), default))
                .Should().ThrowAsync<RequestFailedException>();
        }
        finally { await container.DeleteAsync(); }
    }

    private sealed class BlobsFactAttribute : FactAttribute
    {
        public static readonly string? Blobs = Environment.GetEnvironmentVariable("N2Q_TEST_BLOBS");
        public BlobsFactAttribute() { if (string.IsNullOrEmpty(Blobs)) Skip = "Azurite is not running (N2Q_TEST_BLOBS)."; }
    }

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now = new(2026, 12, 30, 10, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class MemoryStore : IBackupStore
    {
        public readonly Dictionary<string, byte[]> Saved = [];
        public Task<bool> HasAsync(string name, CancellationToken ct) => Task.FromResult(Saved.ContainsKey(name));
        public async Task SaveAsync(string name, Stream content, CancellationToken ct)
        {
            using var copy = new MemoryStream();
            await content.CopyToAsync(copy, ct);
            Saved.Add(name, copy.ToArray());
        }
    }
}
