using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class IdentifyAircraft : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.InsertData(
                table: "Permissions",
                columns: new[] { "Id", "Category", "Code", "CreatedAt", "Description", "DisplayName" },
                values: new object[] { 23, "Premium", "Feature.IdentifyAircraft", new DateTimeOffset(new DateTime(2026, 3, 14, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)), null, "Identify an Aircraft" });

            migrationBuilder.InsertData(
                table: "AccessLevelPermissions",
                columns: new[] { "AccessLevelId", "PermissionId" },
                values: new object[,]
                {
                    { 3, 23 },
                    { 4, 23 },
                    { 5, 23 },
                    { 6, 23 }
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 3, 23 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 4, 23 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 5, 23 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 6, 23 });

            migrationBuilder.DeleteData(
                table: "Permissions",
                keyColumn: "Id",
                keyValue: 23);
        }
    }
}
