using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class TemporaryNoisePoints : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "ExpiresUtc",
                table: "NoisePoints",
                type: "INTEGER",
                nullable: true);

            // By hand: an administrator may already have given them, and a duplicate would stop the start.
            migrationBuilder.Sql("INSERT OR IGNORE INTO AccessLevelPermissions (AccessLevelId, PermissionId) VALUES (2, 3), (2, 4), (2, 5);");

            migrationBuilder.InsertData(
                table: "Permissions",
                columns: new[] { "Id", "Category", "Code", "CreatedAt", "Description", "DisplayName" },
                values: new object[] { 20, "VNP", "Feature.KeepVnp", new DateTimeOffset(new DateTime(2026, 3, 14, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)), null, "Keep VNPs After Session" });

            migrationBuilder.InsertData(
                table: "AccessLevelPermissions",
                columns: new[] { "AccessLevelId", "PermissionId" },
                values: new object[,]
                {
                    { 3, 20 },
                    { 4, 20 },
                    { 5, 20 },
                    { 6, 20 }
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 2, 3 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 2, 4 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 2, 5 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 3, 20 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 4, 20 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 5, 20 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 6, 20 });

            migrationBuilder.DeleteData(
                table: "Permissions",
                keyColumn: "Id",
                keyValue: 20);

            migrationBuilder.DropColumn(
                name: "ExpiresUtc",
                table: "NoisePoints");
        }
    }
}
