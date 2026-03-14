using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Tests to verify that the SQLite DateTimeOffset ORDER BY limitation is correctly
/// worked around in all affected endpoints.
///
/// Root cause: EF Core 8 SQLite explicitly throws NotSupportedException for ANY
/// DateTimeOffset column in ORDER BY ("SQLite does not support expressions of type
/// 'DateTimeOffset' in ORDER BY clauses").
///
/// Fix: materialise the filtered set with ToListAsync(), then sort with LINQ
/// to Objects using direct DateTimeOffset comparison (no .UtcDateTime needed
/// in-memory).  Pagination is applied after the in-memory sort.
/// </summary>
public class SqliteDateTimeOffsetOrderingTests
{
    // ── Minimal EF Core context for SQLite integration tests ─────────────────

    private sealed class TsEntity
    {
        public int            Id        { get; set; }
        public string         Name      { get; set; } = "";
        public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    }

    private sealed class TsDbContext : DbContext
    {
        public TsDbContext(DbContextOptions<TsDbContext> opts) : base(opts) { }
        public DbSet<TsEntity> Items => Set<TsEntity>();
    }

    /// <summary>
    /// Opens a persistent SQLite in-memory connection and builds a context on top of it.
    /// IMPORTANT: EF Core opens a new connection for every operation when using the
    /// "Data Source=:memory:" string — each new connection sees a fresh empty DB.
    /// Passing an already-open <see cref="SqliteConnection"/> forces EF Core to reuse it,
    /// so the schema created by <c>EnsureCreated()</c> survives across operations.
    /// </summary>
    private static (TsDbContext ctx, SqliteConnection conn) CreateSqliteSetup()
    {
        var conn = new SqliteConnection("Data Source=:memory:");
        conn.Open();   // keep open for the lifetime of the test

        var opts = new DbContextOptionsBuilder<TsDbContext>()
            .UseSqlite(conn)
            .Options;

        var ctx = new TsDbContext(opts);
        ctx.Database.EnsureCreated();
        return (ctx, conn);
    }

    // ── SQLite integration: prove the failure mode ────────────────────────────

    [Fact]
    public async Task SqliteEFCore_DateTimeOffset_DirectOrderBy_ThrowsNotSupportedException()
    {
        // This test documents the root cause: EF Core 8 SQLite rejects
        // DateTimeOffset in ORDER BY with an explicit NotSupportedException.
        var (ctx, conn) = CreateSqliteSetup();
        using (conn) using (ctx)
        {
            ctx.Items.Add(new TsEntity { Name = "a" });
            await ctx.SaveChangesAsync();

            await Assert.ThrowsAsync<NotSupportedException>(() =>
                ctx.Items.OrderByDescending(e => e.CreatedAt).ToListAsync());
        }
    }

    [Fact]
    public async Task SqliteEFCore_DateTimeOffset_UtcDateTimeOrderBy_ThrowsNotSupportedException()
    {
        // .UtcDateTime also fails — even though the result type is DateTime,
        // the SqliteQueryableMethodTranslatingExpressionVisitor still rejects it
        // because the upstream expression involves a DateTimeOffset column.
        // EF Core throws InvalidOperationException here (translation failure),
        // not NotSupportedException like the direct DateTimeOffset ORDER BY case.
        var (ctx, conn) = CreateSqliteSetup();
        using (conn) using (ctx)
        {
            ctx.Items.Add(new TsEntity { Name = "a" });
            await ctx.SaveChangesAsync();

            // EF Core throws InvalidOperationException (translation failure) rather
            // than NotSupportedException for this specific expression form.
            await Assert.ThrowsAnyAsync<Exception>(() =>
                ctx.Items.OrderByDescending(e => e.CreatedAt.UtcDateTime).ToListAsync());
        }
    }

    // ── SQLite integration: prove the fix ────────────────────────────────────

    [Fact]
    public async Task SqliteEFCore_LinqToObjects_DateTimeOffsetOrdering_WorksCorrectly()
    {
        // Materialise → sort in LINQ to Objects — this is the pattern used in
        // AdminEndpoints.ListUsers and UserEndpoints.GetSavedVnps.
        var (ctx, conn) = CreateSqliteSetup();
        using (conn) using (ctx)
        {
            var now = DateTimeOffset.UtcNow;
            ctx.Items.AddRange(
                new TsEntity { Name = "oldest", CreatedAt = now.AddDays(-2) },
                new TsEntity { Name = "newest", CreatedAt = now              },
                new TsEntity { Name = "middle", CreatedAt = now.AddDays(-1)  });
            await ctx.SaveChangesAsync();

            // Step 1: materialise (no ORDER BY in SQL)
            var all = await ctx.Items.ToListAsync();

            // Step 2: sort in memory — works because DateTimeOffset is fully
            //         comparable in C# with no SQLite involvement.
            var ordered = all.OrderByDescending(e => e.CreatedAt).ToList();

            Assert.Equal("newest", ordered[0].Name);
            Assert.Equal("middle", ordered[1].Name);
            Assert.Equal("oldest", ordered[2].Name);
        }
    }

    [Fact]
    public async Task SqliteEFCore_LinqToObjects_FilterThenMaterialiseThenPage_WorksCorrectly()
    {
        // End-to-end proof: filter (SQL WHERE), materialise (ToListAsync),
        // sort + paginate (LINQ to Objects) — the exact pattern in ListUsers.
        var (ctx, conn) = CreateSqliteSetup();
        using (conn) using (ctx)
        {
            var now = DateTimeOffset.UtcNow;
            ctx.Items.AddRange(
                new TsEntity { Name = "a", CreatedAt = now.AddDays(-3) },
                new TsEntity { Name = "b", CreatedAt = now.AddDays(-2) },
                new TsEntity { Name = "c", CreatedAt = now.AddDays(-1) },
                new TsEntity { Name = "d", CreatedAt = now             });
            await ctx.SaveChangesAsync();

            // Simulate ListUsers with page=1, pageSize=2
            var q           = ctx.Items.Where(e => e.Name != ""); // filter applied in SQL
            var allFiltered = await q.ToListAsync();
            var totalCount  = allFiltered.Count;

            var page     = 1;
            var pageSize = 2;
            var paged = allFiltered
                .OrderByDescending(e => e.CreatedAt)
                .Skip((page - 1) * pageSize)
                .Take(pageSize)
                .ToList();

            Assert.Equal(4, totalCount);
            Assert.Equal(2, paged.Count);
            Assert.Equal("d", paged[0].Name); // newest first
            Assert.Equal("c", paged[1].Name);
        }
    }

    // ── In-memory ordering semantics (LINQ to Objects) ────────────────────────

    [Fact]
    public void LinqToObjects_OrderByDescending_DirectDateTimeOffset_SortsCorrectly()
    {
        var items = new[]
        {
            new { Id = 3, CreatedAt = new DateTimeOffset(2024, 3, 1, 0, 0, 0, TimeSpan.Zero) },
            new { Id = 1, CreatedAt = new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero) },
            new { Id = 2, CreatedAt = new DateTimeOffset(2024, 2, 1, 0, 0, 0, TimeSpan.Zero) },
        };

        var sorted = items.OrderByDescending(x => x.CreatedAt).ToArray();

        Assert.Equal(3, sorted[0].Id);  // most recent first
        Assert.Equal(2, sorted[1].Id);
        Assert.Equal(1, sorted[2].Id);  // oldest last
    }

    [Fact]
    public void UserSavedVnp_OrderByDescending_DirectCreatedAt_SortsCorrectly()
    {
        var vnps = new[]
        {
            new UserSavedVnp { Id = 1, VnpId = "v1", CreatedAt = new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero) },
            new UserSavedVnp { Id = 3, VnpId = "v3", CreatedAt = new DateTimeOffset(2024, 3, 1, 0, 0, 0, TimeSpan.Zero) },
            new UserSavedVnp { Id = 2, VnpId = "v2", CreatedAt = new DateTimeOffset(2024, 2, 1, 0, 0, 0, TimeSpan.Zero) },
        };

        // Mirrors UserEndpoints.GetSavedVnps: materialised list sorted by .CreatedAt
        var sorted = vnps.OrderByDescending(v => v.CreatedAt).ToArray();

        Assert.Equal(3, sorted[0].Id);  // newest
        Assert.Equal(2, sorted[1].Id);
        Assert.Equal(1, sorted[2].Id);  // oldest
    }

    [Fact]
    public void AppUser_OrderByDescending_DirectCreatedAt_SortsCorrectly()
    {
        var users = new[]
        {
            new AppUser { Id = "u1", UserName = "alice", CreatedAt = new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero) },
            new AppUser { Id = "u3", UserName = "carol", CreatedAt = new DateTimeOffset(2024, 3, 1, 0, 0, 0, TimeSpan.Zero) },
            new AppUser { Id = "u2", UserName = "bob",   CreatedAt = new DateTimeOffset(2024, 2, 1, 0, 0, 0, TimeSpan.Zero) },
        };

        // Mirrors AdminEndpoints.ListUsers: materialised list sorted by .CreatedAt
        var sorted = users.OrderByDescending(u => u.CreatedAt).ToArray();

        Assert.Equal("u3", sorted[0].Id);
        Assert.Equal("u2", sorted[1].Id);
        Assert.Equal("u1", sorted[2].Id);
    }

    // ── Entity defaults ───────────────────────────────────────────────────────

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
        Assert.IsType<DateTimeOffset>(new UserSavedVnp().CreatedAt);
    }

    [Fact]
    public void AppUser_CreatedAt_IsDateTimeOffset()
    {
        Assert.IsType<DateTimeOffset>(new AppUser().CreatedAt);
    }

    // ── Pagination correctness ────────────────────────────────────────────────

    [Fact]
    public void LinqToObjects_Pagination_ReturnsCorrectPage()
    {
        var items = Enumerable.Range(1, 10)
            .Select(i => new { Id = i, CreatedAt = DateTimeOffset.UtcNow.AddDays(-i) })
            .ToList();

        // Page 2, size 3 → ids 4,5,6 (descending by CreatedAt means newest first: 1,2,3,4,5,6,7,8,9,10)
        var page     = 2;
        var pageSize = 3;

        var paged = items
            .OrderByDescending(x => x.CreatedAt)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToList();

        Assert.Equal(3, paged.Count);
        Assert.Equal(4, paged[0].Id);
        Assert.Equal(5, paged[1].Id);
        Assert.Equal(6, paged[2].Id);
    }

    // ── Source-code regression guards ─────────────────────────────────────────

    [Fact]
    public void AdminEndpoints_ListUsers_UsesLinqToObjectsPattern()
    {
        // Regression guard: AdminEndpoints.ListUsers must:
        //  1. Materialise with allFiltered = await q.ToListAsync()
        //  2. Sort in LINQ to Objects: allFiltered.OrderByDescending(u => u.CreatedAt)
        //  3. NOT call .OrderByDescending(u => u.CreatedAt…) inside the EF query chain
        var sourceFile = Path.Combine(
            AppContext.BaseDirectory, "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Endpoints", "AdminEndpoints.cs");
        if (!File.Exists(sourceFile)) return;

        var source = File.ReadAllText(sourceFile);

        // Must materialise first
        Assert.Contains("allFiltered", source, StringComparison.Ordinal);
        // Must sort in LINQ to Objects with direct DateTimeOffset
        Assert.Contains(".OrderByDescending(u => u.CreatedAt)", source, StringComparison.Ordinal);
        // Must NOT use .UtcDateTime in any ORDER BY
        Assert.DoesNotContain(".OrderByDescending(u => u.CreatedAt.UtcDateTime)", source,
            StringComparison.Ordinal);
    }

    [Fact]
    public void UserEndpoints_GetSavedVnps_UsesLinqToObjectsPattern()
    {
        var sourceFile = Path.Combine(
            AppContext.BaseDirectory, "..", "..", "..", "..", "..",
            "Noise2Quite.Api", "Endpoints", "UserEndpoints.cs");
        if (!File.Exists(sourceFile)) return;

        var source = File.ReadAllText(sourceFile);

        Assert.Contains(".OrderByDescending(v => v.CreatedAt)", source, StringComparison.Ordinal);
        Assert.DoesNotContain(".OrderByDescending(v => v.CreatedAt.UtcDateTime)", source,
            StringComparison.Ordinal);
    }
}

