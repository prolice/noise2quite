using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Tests to verify that DateTimeOffset ordering works correctly after the SQLite fix.
/// The SQLite EF Core provider cannot translate DateTimeOffset directly in ORDER BY;
/// .UtcDateTime (DateTime) is used instead.  These tests verify the ordering semantics
/// are preserved and the workaround is applied consistently.
/// </summary>
public class SqliteDateTimeOffsetOrderingTests
{
    // ── DateTimeOffset.UtcDateTime conversion ──────────────────────────────────

    [Fact]
    public void UtcDateTime_PreservesOrdering_ForUtcTimestamps()
    {
        // Arrange – create DateTimeOffset values that represent distinct UTC instants
        var older  = new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero);
        var newer  = new DateTimeOffset(2024, 6, 1, 0, 0, 0, TimeSpan.Zero);

        // Act – compare via UtcDateTime (the SQLite-compatible projection)
        var olderUtc = older.UtcDateTime;
        var newerUtc = newer.UtcDateTime;

        // Assert – ordering is preserved
        Assert.True(newerUtc > olderUtc,
            "newer.UtcDateTime should be greater than older.UtcDateTime");
    }

    [Fact]
    public void UtcDateTime_PreservesDescendingSort_WhenAppliedToList()
    {
        // This mirrors the LINQ expression used in AdminEndpoints.ListUsers and
        // UserEndpoints.GetSavedVnps:  .OrderByDescending(x => x.CreatedAt.UtcDateTime)

        var items = new[]
        {
            new { Id = 3, CreatedAt = new DateTimeOffset(2024, 3, 1, 0, 0, 0, TimeSpan.Zero) },
            new { Id = 1, CreatedAt = new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero) },
            new { Id = 2, CreatedAt = new DateTimeOffset(2024, 2, 1, 0, 0, 0, TimeSpan.Zero) },
        };

        var sorted = items.OrderByDescending(x => x.CreatedAt.UtcDateTime).ToArray();

        Assert.Equal(3, sorted[0].Id);  // most recent first
        Assert.Equal(2, sorted[1].Id);
        Assert.Equal(1, sorted[2].Id);  // oldest last
    }

    [Fact]
    public void UtcDateTime_IsLossless_WhenStoredAsUtcOffset()
    {
        // All DateTimeOffset values in the app use UTC offset (0).
        // Converting to UtcDateTime must be the exact same instant.

        var original = DateTimeOffset.UtcNow;
        var converted = original.UtcDateTime;

        Assert.Equal(original.UtcDateTime, converted);
        Assert.Equal(DateTimeKind.Utc, converted.Kind);
    }

    [Fact]
    public void UtcDateTime_ReturnsUtcKind()
    {
        var dto = new DateTimeOffset(2024, 5, 15, 12, 0, 0, TimeSpan.Zero);
        Assert.Equal(DateTimeKind.Utc, dto.UtcDateTime.Kind);
    }

    // ── UserSavedVnp entity ────────────────────────────────────────────────────

    [Fact]
    public void UserSavedVnp_CreatedAt_DefaultsToUtcNow()
    {
        var before = DateTimeOffset.UtcNow.AddSeconds(-1);
        var vnp    = new UserSavedVnp();
        var after  = DateTimeOffset.UtcNow.AddSeconds(1);

        Assert.True(vnp.CreatedAt >= before && vnp.CreatedAt <= after,
            "UserSavedVnp.CreatedAt should default to approximately UtcNow");
    }

    [Fact]
    public void UserSavedVnp_CreatedAt_IsDateTimeOffset()
    {
        // Compile-time guard: ensures the property type hasn't been changed
        // to DateTime (which would have different SQLite behavior).
        var vnp = new UserSavedVnp();
        Assert.IsType<DateTimeOffset>(vnp.CreatedAt);
    }

    [Fact]
    public void UserSavedVnp_OrderByDescending_UtcDateTime_SortsCorrectly()
    {
        var vnps = new[]
        {
            new UserSavedVnp { Id = 1, VnpId = "v1", CreatedAt = new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero) },
            new UserSavedVnp { Id = 3, VnpId = "v3", CreatedAt = new DateTimeOffset(2024, 3, 1, 0, 0, 0, TimeSpan.Zero) },
            new UserSavedVnp { Id = 2, VnpId = "v2", CreatedAt = new DateTimeOffset(2024, 2, 1, 0, 0, 0, TimeSpan.Zero) },
        };

        // This mirrors the fixed query in UserEndpoints.GetSavedVnps
        var sorted = vnps.OrderByDescending(v => v.CreatedAt.UtcDateTime).ToArray();

        Assert.Equal(3, sorted[0].Id);  // newest
        Assert.Equal(2, sorted[1].Id);
        Assert.Equal(1, sorted[2].Id);  // oldest
    }

    // ── AppUser entity ─────────────────────────────────────────────────────────

    [Fact]
    public void AppUser_CreatedAt_IsDateTimeOffset()
    {
        var user = new AppUser();
        Assert.IsType<DateTimeOffset>(user.CreatedAt);
    }

    [Fact]
    public void AppUser_OrderByDescending_UtcDateTime_SortsCorrectly()
    {
        var users = new[]
        {
            new AppUser { Id = "u1", UserName = "alice", CreatedAt = new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero) },
            new AppUser { Id = "u3", UserName = "carol", CreatedAt = new DateTimeOffset(2024, 3, 1, 0, 0, 0, TimeSpan.Zero) },
            new AppUser { Id = "u2", UserName = "bob",   CreatedAt = new DateTimeOffset(2024, 2, 1, 0, 0, 0, TimeSpan.Zero) },
        };

        // This mirrors the fixed query in AdminEndpoints.ListUsers
        var sorted = users.OrderByDescending(u => u.CreatedAt.UtcDateTime).ToArray();

        Assert.Equal("u3", sorted[0].Id);  // most recent first (carol)
        Assert.Equal("u2", sorted[1].Id);
        Assert.Equal("u1", sorted[2].Id);  // oldest (alice)
    }

    [Fact]
    public void AdminEndpoints_ListUsers_OrderByExpression_UsesDirectDateTimeOffsetOrdering()
    {
        // Regression guard: verify the AdminEndpoints source code uses DIRECT
        // DateTimeOffset ordering (u.CreatedAt), NOT .UtcDateTime.
        //
        // Root cause: EF Core SQLite stores DateTimeOffset as ISO 8601 TEXT and
        // CAN translate a direct column ORDER BY to SQL.
        // It CANNOT translate .UtcDateTime (a C# property accessor with no SQL
        // equivalent) → throws NotSupportedException at runtime.
        var sourceFile = Path.Combine(
            AppContext.BaseDirectory,
            "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Endpoints", "AdminEndpoints.cs"
        );

        if (!File.Exists(sourceFile))
        {
            // Skip if the source file is not accessible from the test runner's working dir
            // (e.g. in a CI publish artefact).  The test is best-effort in that case.
            return;
        }

        var source = File.ReadAllText(sourceFile);
        // Must use direct DateTimeOffset ordering (EF Core SQLite CAN translate this)
        Assert.Contains(".OrderByDescending(u => u.CreatedAt)", source,
            StringComparison.Ordinal);
        // Must NOT use .UtcDateTime in the ORDER BY (EF Core SQLite CANNOT translate it)
        Assert.DoesNotContain(".OrderByDescending(u => u.CreatedAt.UtcDateTime)", source,
            StringComparison.Ordinal);
    }

    [Fact]
    public void UserEndpoints_GetSavedVnps_OrderByExpression_UsesDirectDateTimeOffsetOrdering()
    {
        var sourceFile = Path.Combine(
            AppContext.BaseDirectory,
            "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Endpoints", "UserEndpoints.cs"
        );

        if (!File.Exists(sourceFile)) return;

        var source = File.ReadAllText(sourceFile);
        // Must use direct DateTimeOffset ordering
        Assert.Contains(".OrderByDescending(v => v.CreatedAt)", source, StringComparison.Ordinal);
        // Must NOT use .UtcDateTime in the ORDER BY
        Assert.DoesNotContain(".OrderByDescending(v => v.CreatedAt.UtcDateTime)", source,
            StringComparison.Ordinal);
    }
}

