using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddLearnedAircraft : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "LearnedAircraft",
                columns: table => new
                {
                    Icao24 = table.Column<string>(type: "TEXT", maxLength: 6, nullable: false),
                    Typecode = table.Column<string>(type: "TEXT", maxLength: 8, nullable: false),
                    Registration = table.Column<string>(type: "TEXT", maxLength: 16, nullable: true),
                    LearnedAtUtc = table.Column<DateTime>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_LearnedAircraft", x => x.Icao24);
                });

            migrationBuilder.CreateIndex(
                name: "IX_LearnedAircraft_LearnedAtUtc",
                table: "LearnedAircraft",
                column: "LearnedAtUtc");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "LearnedAircraft");
        }
    }
}
