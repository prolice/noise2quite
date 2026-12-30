using System.IO.Compression;
using Azure;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Microsoft.Data.Sqlite;

namespace Noise2Quite.Api.Services;

/// <summary>Where the copies of the accounts database are kept.</summary>
public interface IBackupStore
{
    Task<bool> HasAsync(string name, CancellationToken ct);
    /// <summary>Never replaces a copy already there.</summary>
    Task SaveAsync(string name, Stream content, CancellationToken ct);
}

/// <summary>A private container of Azure Blob Storage, made by infra/main.bicep, which also deletes the old copies.</summary>
public sealed class BlobBackupStore(BlobContainerClient container) : IBackupStore
{
    public async Task<bool> HasAsync(string name, CancellationToken ct)
        => (await container.GetBlobClient(name).ExistsAsync(ct)).Value;

    public Task SaveAsync(string name, Stream content, CancellationToken ct)
        => container.GetBlobClient(name).UploadAsync(content,
            new BlobUploadOptions { Conditions = new BlobRequestConditions { IfNoneMatch = ETag.All } }, ct);
}

/// <summary>
/// One copy a day (UTC) of the SQLite file: accounts, rights, private points and settings made online.
/// Looks every hour, because the free plan puts the application to sleep: a day without any visitor
/// has no copy, and nothing to save either.
/// </summary>
public sealed class AccountsBackupService(
    IBackupStore store, string connectionString, ILogger<AccountsBackupService> log, TimeProvider? time = null) : BackgroundService
{
    public const string ContainerUrlKey = "AccountsBackup:ContainerUrl";

    private readonly TimeProvider _clock = time ?? TimeProvider.System;

    public static string NameOf(DateTime utc) => $"noise2quite-{utc:yyyy-MM-dd}.db.gz";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(TimeSpan.FromMinutes(1), _clock, stoppingToken);   // the start has enough to do
            using var hour = new PeriodicTimer(TimeSpan.FromHours(1), _clock);
            do
            {
                try { await RunAsync(stoppingToken); }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    log.LogError(ex, "[Backup] The accounts database was not saved, next try in an hour");
                }
            }
            while (await hour.WaitForNextTickAsync(stoppingToken));
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
    }

    /// <summary>Saves the copy of today. False when it is already there.</summary>
    public async Task<bool> RunAsync(CancellationToken ct)
    {
        var name = NameOf(_clock.GetUtcNow().UtcDateTime);
        if (await store.HasAsync(name, ct)) return false;

        // On the disk of the server, not on the network share of the database.
        var folder = Directory.CreateTempSubdirectory("n2q-backup-");
        try
        {
            var copy = Path.Combine(folder.FullName, "copy.db");
            await CopyAsync(copy, ct);
            await CheckAsync(copy, ct);

            var packed = copy + ".gz";
            await using (var from = File.OpenRead(copy))
            await using (var to = new GZipStream(File.Create(packed), CompressionLevel.Optimal))
                await from.CopyToAsync(to, ct);

            await using var content = File.OpenRead(packed);
            await store.SaveAsync(name, content, ct);
            log.LogInformation("[Backup] {Name} saved, {Size} kB", name, content.Length / 1024);
            return true;
        }
        finally { folder.Delete(recursive: true); }
    }

    /// <summary>The state of one moment, even while requests write: copying the file itself could mix two.</summary>
    private async Task CopyAsync(string path, CancellationToken ct)
    {
        await using var db = new SqliteConnection(connectionString);
        await db.OpenAsync(ct);
        await using var command = db.CreateCommand();
        command.CommandText = "VACUUM INTO $path";
        command.Parameters.AddWithValue("$path", path);
        await command.ExecuteNonQueryAsync(ct);
    }

    private static async Task CheckAsync(string path, CancellationToken ct)
    {
        await using var db = new SqliteConnection(new SqliteConnectionStringBuilder
            { DataSource = path, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString());
        await db.OpenAsync(ct);
        await using var command = db.CreateCommand();
        command.CommandText = "PRAGMA quick_check";
        if (await command.ExecuteScalarAsync(ct) is not "ok") throw new InvalidDataException("The copy of the database is damaged.");
    }
}
