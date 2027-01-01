using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class FlightDensity : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "DensityDays",
                columns: table => new
                {
                    Id = table.Column<long>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    Airport = table.Column<string>(type: "TEXT", maxLength: 4, nullable: false),
                    Date = table.Column<string>(type: "TEXT", maxLength: 10, nullable: false),
                    Grid = table.Column<string>(type: "TEXT", maxLength: 40, nullable: false),
                    Recorded = table.Column<double>(type: "REAL", nullable: false),
                    Cells = table.Column<byte[]>(type: "BLOB", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DensityDays", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_DensityDays_Airport_Date",
                table: "DensityDays",
                columns: new[] { "Airport", "Date" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "DensityDays");
        }
    }
}
