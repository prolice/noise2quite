using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class RouteProofs : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "RouteProofs",
                columns: table => new
                {
                    Id = table.Column<int>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    UserId = table.Column<string>(type: "TEXT", nullable: false),
                    Icao = table.Column<string>(type: "TEXT", maxLength: 4, nullable: false),
                    DocumentId = table.Column<string>(type: "TEXT", maxLength: 24, nullable: false),
                    Sha256 = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    FileName = table.Column<string>(type: "TEXT", maxLength: 120, nullable: false),
                    Bytes = table.Column<long>(type: "INTEGER", nullable: false),
                    ReceivedUtc = table.Column<DateTimeOffset>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_RouteProofs", x => x.Id);
                    table.ForeignKey(
                        name: "FK_RouteProofs_AspNetUsers_UserId",
                        column: x => x.UserId,
                        principalTable: "AspNetUsers",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.InsertData(
                table: "Permissions",
                columns: new[] { "Id", "Category", "Code", "CreatedAt", "Description", "DisplayName" },
                values: new object[] { 22, "Premium", "Feature.CheckAirportRoutes", new DateTimeOffset(new DateTime(2026, 3, 14, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)), null, "Check Routes Flown" });

            migrationBuilder.InsertData(
                table: "AccessLevelPermissions",
                columns: new[] { "AccessLevelId", "PermissionId" },
                values: new object[,]
                {
                    { 3, 22 },
                    { 4, 22 },
                    { 5, 22 },
                    { 6, 22 }
                });

            migrationBuilder.CreateIndex(
                name: "IX_RouteProofs_UserId_Icao_DocumentId",
                table: "RouteProofs",
                columns: new[] { "UserId", "Icao", "DocumentId" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "RouteProofs");

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 3, 22 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 4, 22 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 5, 22 });

            migrationBuilder.DeleteData(
                table: "AccessLevelPermissions",
                keyColumns: new[] { "AccessLevelId", "PermissionId" },
                keyValues: new object[] { 6, 22 });

            migrationBuilder.DeleteData(
                table: "Permissions",
                keyColumn: "Id",
                keyValue: 22);
        }
    }
}
