using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class NoiseForecast : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ForecastDays",
                columns: table => new
                {
                    Id = table.Column<long>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    Airport = table.Column<string>(type: "TEXT", maxLength: 4, nullable: false),
                    Date = table.Column<string>(type: "TEXT", maxLength: 10, nullable: false),
                    Observed = table.Column<string>(type: "TEXT", nullable: true),
                    Stations = table.Column<string>(type: "TEXT", maxLength: 16, nullable: false),
                    Forecast = table.Column<string>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ForecastDays", x => x.Id);
                });

            migrationBuilder.InsertData(
                table: "Permissions",
                columns: new[] { "Id", "Category", "Code", "CreatedAt", "Description", "DisplayName" },
                values: new object[] { 24, "Premium", "Feature.ViewNoiseForecast", new DateTimeOffset(new DateTime(2026, 3, 14, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)), null, "View the Noise Forecast" });

            migrationBuilder.InsertData(
                table: "AccessLevelPermissions",
                columns: new[] { "AccessLevelId", "PermissionId" },
                values: new object[,]
                {
                    { 3, 24 },
                    { 4, 24 },
                    { 5, 24 },
                    { 6, 24 }
                });

            migrationBuilder.CreateIndex(
                name: "IX_ForecastDays_Airport_Date",
                table: "ForecastDays",
                columns: new[] { "Airport", "Date" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ForecastDays");

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 3, 24 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 4, 24 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 5, 24 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 6, 24 });

            migrationBuilder.DeleteData(
                table: "Permissions",
                keyColumn: "Id",
                keyValue: 24);
        }
    }
}
