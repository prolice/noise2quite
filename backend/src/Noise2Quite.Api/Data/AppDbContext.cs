using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data.Entities;

namespace Noise2Quite.Api.Data;

/// <summary>
/// Application database context – ASP.NET Identity + custom domain entities.
/// Uses SQLite for portability; swap the provider for production if needed.
/// </summary>
public sealed class AppDbContext : IdentityDbContext<AppUser>
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) { }

    public DbSet<AccessLevel>           AccessLevels           => Set<AccessLevel>();
    public DbSet<Permission>            Permissions            => Set<Permission>();
    public DbSet<AccessLevelPermission> AccessLevelPermissions => Set<AccessLevelPermission>();
    public DbSet<UserPermissionGrant>   UserPermissionGrants   => Set<UserPermissionGrant>();
    public DbSet<UserPermissionDeny>    UserPermissionDenies   => Set<UserPermissionDeny>();
    public DbSet<UserPreference>        UserPreferences        => Set<UserPreference>();
    public DbSet<UserSavedVnp>          UserSavedVnps          => Set<UserSavedVnp>();
    public DbSet<RefreshToken>          RefreshTokens          => Set<RefreshToken>();
    public DbSet<ExternalAuthCode>      ExternalAuthCodes      => Set<ExternalAuthCode>();
    public DbSet<NoisePoint>            NoisePoints            => Set<NoisePoint>();
    public DbSet<AppSetting>            AppSettings            => Set<AppSetting>();
    public DbSet<MeasureHour>           MeasureHours           => Set<MeasureHour>();
    public DbSet<RouteProof>            RouteProofs            => Set<RouteProof>();
    public DbSet<RouteCheckDay>         RouteCheckDays         => Set<RouteCheckDay>();
    public DbSet<LearnedAircraft>       LearnedAircraft        => Set<LearnedAircraft>();
    public DbSet<ForecastDay>           ForecastDays           => Set<ForecastDay>();
    public DbSet<DensityDay>            DensityDays            => Set<DensityDay>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        base.OnModelCreating(b);

        // ── AppUser extensions ────────────────────────────────────────────────
        b.Entity<AppUser>(e =>
        {
            e.HasOne(u => u.AccessLevel)
             .WithMany()
             .HasForeignKey(u => u.AccessLevelId)
             .OnDelete(DeleteBehavior.Restrict);
        });

        // ── AccessLevel ───────────────────────────────────────────────────────
        b.Entity<AccessLevel>(e =>
        {
            e.HasKey(al => al.Id);
            e.Property(al => al.Name).HasMaxLength(64);
            e.HasIndex(al => al.Name).IsUnique();
        });

        // ── Permission ────────────────────────────────────────────────────────
        b.Entity<Permission>(e =>
        {
            e.HasKey(p => p.Id);
            e.Property(p => p.Code).HasMaxLength(128);
            e.HasIndex(p => p.Code).IsUnique();
            e.Property(p => p.Category).HasMaxLength(64);
        });

        // ── AccessLevelPermission (composite key) ─────────────────────────────
        b.Entity<AccessLevelPermission>(e =>
        {
            e.HasKey(alp => new { alp.AccessLevelId, alp.PermissionId });
            e.HasOne(alp => alp.AccessLevel)
             .WithMany(al => al.AccessLevelPermissions)
             .HasForeignKey(alp => alp.AccessLevelId);
            e.HasOne(alp => alp.Permission)
             .WithMany(p => p.AccessLevelPermissions)
             .HasForeignKey(alp => alp.PermissionId);
        });

        // ── UserPermissionGrant (composite key) ───────────────────────────────
        b.Entity<UserPermissionGrant>(e =>
        {
            e.HasKey(g => new { g.UserId, g.PermissionId });
            e.HasOne(g => g.User)
             .WithMany(u => u.PermissionGrants)
             .HasForeignKey(g => g.UserId);
            e.HasOne(g => g.Permission)
             .WithMany()
             .HasForeignKey(g => g.PermissionId);
        });

        // ── UserPermissionDeny (composite key) ────────────────────────────────
        b.Entity<UserPermissionDeny>(e =>
        {
            e.HasKey(d => new { d.UserId, d.PermissionId });
            e.HasOne(d => d.User)
             .WithMany(u => u.PermissionDenies)
             .HasForeignKey(d => d.UserId);
            e.HasOne(d => d.Permission)
             .WithMany()
             .HasForeignKey(d => d.PermissionId);
        });

        // ── UserPreference ────────────────────────────────────────────────────
        b.Entity<UserPreference>(e =>
        {
            e.HasKey(p => p.Id);
            e.HasIndex(p => new { p.UserId, p.Key }).IsUnique();
            e.Property(p => p.Key).HasMaxLength(128);
            e.HasOne(p => p.User)
             .WithMany(u => u.Preferences)
             .HasForeignKey(p => p.UserId);
        });

        // ── LearnedAircraft ──────────────────────────────────────────────────
        b.Entity<LearnedAircraft>(e =>
        {
            e.HasKey(a => a.Icao24);
            e.Property(a => a.Icao24).HasMaxLength(6);
            e.Property(a => a.Typecode).HasMaxLength(8);
            e.Property(a => a.Registration).HasMaxLength(16);
            e.HasIndex(a => a.LearnedAtUtc);
        });

        // ── UserSavedVnp ─────────────────────────────────────────────────────
        b.Entity<UserSavedVnp>(e =>
        {
            e.HasKey(v => v.Id);
            e.HasIndex(v => new { v.UserId, v.VnpId }).IsUnique();
            e.Property(v => v.VnpId).HasMaxLength(128);
            e.HasOne(v => v.User)
             .WithMany(u => u.SavedVnps)
             .HasForeignKey(v => v.UserId);
        });

        // ── DensityDay ───────────────────────────────────────────────
        b.Entity<DensityDay>(e =>
        {
            e.HasKey(d => d.Id);
            e.HasIndex(d => new { d.Airport, d.Date }).IsUnique();
            e.Property(d => d.Airport).HasMaxLength(4);
            e.Property(d => d.Date).HasMaxLength(10);
            e.Property(d => d.Grid).HasMaxLength(40);
        });

        // ── ForecastDay ──────────────────────────────────────────────
        b.Entity<ForecastDay>(e =>
        {
            e.HasKey(d => d.Id);
            e.HasIndex(d => new { d.Airport, d.Date }).IsUnique();
            e.Property(d => d.Airport).HasMaxLength(4);
            e.Property(d => d.Date).HasMaxLength(10);
            e.Property(d => d.Stations).HasMaxLength(16);
        });

        // ── RouteCheckDay ────────────────────────────────────────────
        b.Entity<RouteCheckDay>(e =>
        {
            e.HasKey(d => d.Id);
            e.HasIndex(d => new { d.Airport, d.Date }).IsUnique();
            e.Property(d => d.Airport).HasMaxLength(4);
            e.Property(d => d.Date).HasMaxLength(10);
            e.Property(d => d.By).HasMaxLength(64);
            e.Property(d => d.Fingerprint).HasMaxLength(16);
        });

        // ── RouteProof ───────────────────────────────────────────────
        b.Entity<RouteProof>(e =>
        {
            e.HasKey(p => p.Id);
            e.HasIndex(p => new { p.UserId, p.Icao, p.DocumentId }).IsUnique();
            e.Property(p => p.Icao).HasMaxLength(4);
            e.Property(p => p.DocumentId).HasMaxLength(24);
            e.Property(p => p.Sha256).HasMaxLength(64);
            e.Property(p => p.FileName).HasMaxLength(120);
            // The receipts go with the account.
            e.HasOne<AppUser>().WithMany().HasForeignKey(p => p.UserId).OnDelete(DeleteBehavior.Cascade);
        });

        // ── RefreshToken ──────────────────────────────────────────────────────
        b.Entity<RefreshToken>(e =>
        {
            e.HasKey(rt => rt.Id);
            e.HasIndex(rt => rt.TokenHash);
            e.HasOne(rt => rt.User)
             .WithMany(u => u.RefreshTokens)
             .HasForeignKey(rt => rt.UserId);
        });

        // ── ExternalAuthCode ──────────────────────────────────────────────────
        b.Entity<ExternalAuthCode>(e =>
        {
            e.HasKey(c => c.Id);
            e.HasIndex(c => c.Code).IsUnique();
            e.Property(c => c.Code).HasMaxLength(128);
        });

        // ── NoisePoint ────────────────────────────────────────────────────────
        b.Entity<NoisePoint>(e =>
        {
            e.HasKey(p => p.Id);
            e.HasIndex(p => new { p.Airport, p.PointId }).IsUnique();
            e.Property(p => p.Airport).HasMaxLength(8);
            e.Property(p => p.PointId).HasMaxLength(64);
            e.Property(p => p.Name).HasMaxLength(100);
            e.HasOne(p => p.Owner).WithMany().HasForeignKey(p => p.OwnerId).OnDelete(DeleteBehavior.Cascade);
        });

        // ── AppSetting ────────────────────────────────────────────────────────
        b.Entity<AppSetting>(e =>
        {
            e.HasKey(s => s.Key);
            e.Property(s => s.Key).HasMaxLength(64);
        });

        // ── MeasureHour ───────────────────────────────────────────────────────
        b.Entity<MeasureHour>(e =>
        {
            e.Property(h => h.Airport).HasMaxLength(4);
            e.HasIndex(h => new { h.Airport, h.Hour, h.Station }).IsUnique();
        });

        // ── Seed data ─────────────────────────────────────────────────────────
        SeedData(b);
    }

    private static readonly DateTimeOffset PermissionSeedDate =
        new(2026, 3, 14, 0, 0, 0, TimeSpan.Zero);

    private static void SeedData(ModelBuilder b)
    {
        // Access levels / tiers
        b.Entity<AccessLevel>().HasData(
            new AccessLevel { Id = 1, Name = "Guest",     Description = "Unauthenticated / minimal access",  IsDefault = false, SortOrder = 0 },
            new AccessLevel { Id = 2, Name = "Member",    Description = "Free registered user",              IsDefault = true,  SortOrder = 10 },
            new AccessLevel { Id = 3, Name = "Premium",   Description = "Paid premium subscriber",           IsDefault = false, SortOrder = 20 },
            new AccessLevel { Id = 4, Name = "PowerUser", Description = "Advanced user with extra features", IsDefault = false, SortOrder = 30 },
            new AccessLevel { Id = 5, Name = "Admin",     Description = "Application administrator",         IsDefault = false, SortOrder = 90 },
            new AccessLevel { Id = 6, Name = "SuperAdmin",Description = "Full system access",                IsDefault = false, SortOrder = 99 }
        );

        // Permission catalog — codes reference Permissions.* constants so
        // policies, seed data, and route metadata all share the same string
        // and the compiler catches typos.
        var permissions = new[]
        {
            // Dashboard
            new Permission { Id =  1, Code = PermissionCodes.ViewDashboard,         DisplayName = "View Dashboard",          Category = "Dashboard" },
            // VNP
            new Permission { Id =  2, Code = PermissionCodes.ViewVnp,               DisplayName = "View VNPs",               Category = "VNP" },
            new Permission { Id =  3, Code = PermissionCodes.CreateVnp,             DisplayName = "Create VNP",              Category = "VNP" },
            new Permission { Id =  4, Code = PermissionCodes.EditVnp,               DisplayName = "Edit VNP",                Category = "VNP" },
            new Permission { Id =  5, Code = PermissionCodes.DeleteVnp,             DisplayName = "Delete VNP",              Category = "VNP" },
            new Permission { Id = 19, Code = PermissionCodes.ManagePublicVnp,       DisplayName = "Manage Public VNPs",      Category = "VNP" },
            new Permission { Id = 20, Code = PermissionCodes.KeepVnp,               DisplayName = "Keep VNPs After Session", Category = "VNP" },
            // Config
            new Permission { Id =  6, Code = PermissionCodes.SavePersonalConfig,    DisplayName = "Save Personal Config",    Category = "Config" },
            new Permission { Id =  7, Code = PermissionCodes.ManageSharedConfig,    DisplayName = "Manage Shared Config",    Category = "Config" },
            // Data
            new Permission { Id =  8, Code = PermissionCodes.ExportData,            DisplayName = "Export Data",             Category = "Data" },
            // Premium
            new Permission { Id =  9, Code = PermissionCodes.AccessPremiumFeatureX, DisplayName = "Access Premium Feature X",Category = "Premium" },
            new Permission { Id = 22, Code = PermissionCodes.CheckAirportRoutes,    DisplayName = "Check Routes Flown",      Category = "Premium" },
            new Permission { Id = 23, Code = PermissionCodes.IdentifyAircraft,      DisplayName = "Identify an Aircraft",    Category = "Premium" },
            new Permission { Id = 24, Code = PermissionCodes.ViewNoiseForecast,     DisplayName = "View the Noise Forecast", Category = "Premium" },
            // Admin
            new Permission { Id = 10, Code = PermissionCodes.ViewAdminPanel,        DisplayName = "View Admin Panel",        Category = "Admin" },
            new Permission { Id = 11, Code = PermissionCodes.ManageUsers,           DisplayName = "Manage Users",            Category = "Admin" },
            new Permission { Id = 12, Code = PermissionCodes.ManageRoles,           DisplayName = "Manage Roles",            Category = "Admin" },
            new Permission { Id = 13, Code = PermissionCodes.ManagePermissions,     DisplayName = "Manage Permissions",      Category = "Admin" },
            // Map
            new Permission { Id = 14, Code = PermissionCodes.ViewMap,               DisplayName = "View Map",                Category = "Map" },
            new Permission { Id = 21, Code = PermissionCodes.ViewAirportProcedures, DisplayName = "View Airport Routes",     Category = "Map" },
            new Permission { Id = 15, Code = PermissionCodes.UploadOverlay,         DisplayName = "Upload Overlay",          Category = "Map" },
            new Permission { Id = 18, Code = PermissionCodes.UseAddressSearch,      DisplayName = "Use Address Search",      Category = "Map" },
            // Developer / Admin-only
            new Permission { Id = 16, Code = PermissionCodes.DebugMode,             DisplayName = "Debug Console & Overlay", Category = "Developer" },
            new Permission { Id = 17, Code = PermissionCodes.SwitchAirport,         DisplayName = "Manage Airports",         Category = "Admin" },
        };
        // Seed values must be constant: EF Core 9+ refuses to migrate when the model
        // changes between two builds (PendingModelChangesWarning).
        foreach (var p in permissions) p.CreatedAt = PermissionSeedDate;
        b.Entity<Permission>().HasData(permissions);

        // Guest: view map only
        b.Entity<AccessLevelPermission>().HasData(
            new { AccessLevelId = 1, PermissionId = 14 }  // ViewMap
        );

        // Member: view map, dashboard, VNP view, temporary VNPs (no KeepVnp), save personal config, address search
        b.Entity<AccessLevelPermission>().HasData(
            new { AccessLevelId = 2, PermissionId = 1 },   // ViewDashboard
            new { AccessLevelId = 2, PermissionId = 2 },   // ViewVnp
            new { AccessLevelId = 2, PermissionId = 3 },   // CreateVnp
            new { AccessLevelId = 2, PermissionId = 4 },   // EditVnp
            new { AccessLevelId = 2, PermissionId = 5 },   // DeleteVnp
            new { AccessLevelId = 2, PermissionId = 6 },   // SavePersonalConfig
            new { AccessLevelId = 2, PermissionId = 14 },  // ViewMap
            new { AccessLevelId = 2, PermissionId = 18 }   // UseAddressSearch
        );

        // Premium: member + create/edit/delete their own VNPs, export, premium features, address search
        b.Entity<AccessLevelPermission>().HasData(
            new { AccessLevelId = 3, PermissionId = 1 },
            new { AccessLevelId = 3, PermissionId = 2 },
            new { AccessLevelId = 3, PermissionId = 3 },   // CreateVnp
            new { AccessLevelId = 3, PermissionId = 4 },   // EditVnp
            new { AccessLevelId = 3, PermissionId = 5 },   // DeleteVnp: their own points
            new { AccessLevelId = 3, PermissionId = 6 },
            new { AccessLevelId = 3, PermissionId = 8 },   // ExportData
            new { AccessLevelId = 3, PermissionId = 9 },   // PremiumFeatureX
            new { AccessLevelId = 3, PermissionId = 14 },
            new { AccessLevelId = 3, PermissionId = 18 },  // UseAddressSearch
            new { AccessLevelId = 3, PermissionId = 20 },  // KeepVnp
            new { AccessLevelId = 3, PermissionId = 22 },  // CheckAirportRoutes, once the charts are handed in
            new { AccessLevelId = 3, PermissionId = 23 },  // IdentifyAircraft
            new { AccessLevelId = 3, PermissionId = 24 }   // ViewNoiseForecast
        );

        // PowerUser: premium + upload overlay, manage shared config, address search, routes of the airport
        b.Entity<AccessLevelPermission>().HasData(
            new { AccessLevelId = 4, PermissionId = 1 },
            new { AccessLevelId = 4, PermissionId = 2 },
            new { AccessLevelId = 4, PermissionId = 3 },
            new { AccessLevelId = 4, PermissionId = 4 },
            new { AccessLevelId = 4, PermissionId = 5 },   // DeleteVnp
            new { AccessLevelId = 4, PermissionId = 6 },
            new { AccessLevelId = 4, PermissionId = 7 },   // ManageSharedConfig
            new { AccessLevelId = 4, PermissionId = 8 },
            new { AccessLevelId = 4, PermissionId = 9 },
            new { AccessLevelId = 4, PermissionId = 14 },
            new { AccessLevelId = 4, PermissionId = 15 },  // UploadOverlay
            new { AccessLevelId = 4, PermissionId = 18 },  // UseAddressSearch
            new { AccessLevelId = 4, PermissionId = 20 },  // KeepVnp
            new { AccessLevelId = 4, PermissionId = 21 },  // ViewAirportProcedures
            new { AccessLevelId = 4, PermissionId = 22 },  // CheckAirportRoutes
            new { AccessLevelId = 4, PermissionId = 23 },  // IdentifyAircraft
            new { AccessLevelId = 4, PermissionId = 24 }   // ViewNoiseForecast
        );

        // Admin: everything (permissions 1-24)
        var adminPerms = Enumerable.Range(1, 24)
            .Select(pid => new { AccessLevelId = 5, PermissionId = pid })
            .ToArray();
        b.Entity<AccessLevelPermission>().HasData(adminPerms);

        // SuperAdmin: everything (permissions 1-24)
        var superPerms = Enumerable.Range(1, 24)
            .Select(pid => new { AccessLevelId = 6, PermissionId = pid })
            .ToArray();
        b.Entity<AccessLevelPermission>().HasData(superPerms);
    }
}

