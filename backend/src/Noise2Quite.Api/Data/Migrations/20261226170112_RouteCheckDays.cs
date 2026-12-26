using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class RouteCheckDays : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "RouteCheckDays",
                columns: table => new
                {
                    Id = table.Column<long>(type: "INTEGER", nullable: false)
                        .Annotation("Sqlite:Autoincrement", true),
                    Airport = table.Column<string>(type: "TEXT", maxLength: 4, nullable: false),
                    Date = table.Column<string>(type: "TEXT", maxLength: 10, nullable: false),
                    ComputedAtUtc = table.Column<long>(type: "INTEGER", nullable: false),
                    By = table.Column<string>(type: "TEXT", maxLength: 64, nullable: false),
                    Fingerprint = table.Column<string>(type: "TEXT", maxLength: 16, nullable: false),
                    Millis = table.Column<int>(type: "INTEGER", nullable: false),
                    Flights = table.Column<int>(type: "INTEGER", nullable: false),
                    Followed = table.Column<int>(type: "INTEGER", nullable: false),
                    Deviated = table.Column<int>(type: "INTEGER", nullable: false),
                    NotAssessable = table.Column<int>(type: "INTEGER", nullable: false),
                    NoRoute = table.Column<int>(type: "INTEGER", nullable: false),
                    Overflights = table.Column<int>(type: "INTEGER", nullable: false),
                    Local = table.Column<int>(type: "INTEGER", nullable: false),
                    DepartureRoutes = table.Column<int>(type: "INTEGER", nullable: false),
                    ApproachRoutes = table.Column<int>(type: "INTEGER", nullable: false),
                    Settings = table.Column<string>(type: "TEXT", nullable: false),
                    Detail = table.Column<byte[]>(type: "BLOB", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_RouteCheckDays", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_RouteCheckDays_Airport_Date",
                table: "RouteCheckDays",
                columns: new[] { "Airport", "Date" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "RouteCheckDays");
        }
    }
}
