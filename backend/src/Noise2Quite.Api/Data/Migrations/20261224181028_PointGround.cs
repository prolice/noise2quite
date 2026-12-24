using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Noise2Quite.Api.Data.Migrations
{
    /// <inheritdoc />
    public partial class PointGround : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<double>(
                name: "GroundM",
                table: "NoisePoints",
                type: "REAL",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "GroundM",
                table: "NoisePoints");
        }
    }
}
