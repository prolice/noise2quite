using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class RouteCheckLight : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "Light",
                table: "RouteCheckDays",
                type: "INTEGER",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "Light",
                table: "RouteCheckDays");
        }
    }
}
