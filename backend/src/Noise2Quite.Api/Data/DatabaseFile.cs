using Microsoft.Data.Sqlite;

namespace Noise2Quite.Api.Data;

/// <summary>What SQLite does not do itself for the file of the accounts.</summary>
public static class DatabaseFile
{
    /// <summary>No write of this application lasts that long.</summary>
    private static readonly TimeSpan StaleAfter = TimeSpan.FromSeconds(30);

    /// <summary>
    /// Creates the folder of the database. With Vfs=unix-dotfile (App Service, whose /home is a network
    /// share without reliable file locks), the lock is a folder beside the file: removes the one left
    /// by a process that was killed, which would block every start from then on.
    /// </summary>
    public static void Prepare(string connectionString, ILogger logger)
    {
        var settings = new SqliteConnectionStringBuilder(connectionString);
        if (settings.DataSource is "" or ":memory:" || settings.Mode == SqliteOpenMode.Memory) return;

        var file = Path.GetFullPath(settings.DataSource);
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        if (settings.Vfs != "unix-dotfile") return;

        var held = new DirectoryInfo(file + ".lock");
        if (!held.Exists || DateTime.UtcNow - held.LastWriteTimeUtc < StaleAfter) return;
        held.Delete();
        logger.LogWarning("[Startup] Removed the database lock left by a process that was stopped.");
    }
}
