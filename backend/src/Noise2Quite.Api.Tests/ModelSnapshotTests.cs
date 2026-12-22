using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;

namespace Noise2Quite.Api.Tests;

public class ModelSnapshotTests
{
    /// <summary>
    /// EF Core 9+ makes Migrate() throw when the model differs from the last migration.
    /// Non-constant seed values (UtcNow, NewGuid) also trigger it, so startup would fail.
    /// </summary>
    [Fact]
    public void Model_HasNoPendingChanges()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseSqlite("Data Source=:memory:")
            .Options;
        using var db = new AppDbContext(options);

        Assert.False(db.Database.HasPendingModelChanges());
    }
}
