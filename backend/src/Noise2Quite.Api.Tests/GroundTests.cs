using System.Buffers.Binary;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Tests;

/// <summary>Each station has the height of its own ground, not that of the airport.</summary>
public sealed class GroundTests
{
    private static readonly DateTime T0 = new(2026, 12, 23, 16, 31, 42, DateTimeKind.Utc);

    /// <summary>A tile with this height everywhere, or one per column and row.</summary>
    internal static HttpResponseMessage Tile(double height_m) => new(HttpStatusCode.OK) { Content = new ByteArrayContent(Png((_, _) => height_m)) };

    /// <summary>Each line uses another of the five filters of the format.</summary>
    private static byte[] Png(Func<int, int, double> height)
    {
        const int side = 256, size = 3;
        var lines = Enumerable.Range(0, side).Select(row => Enumerable.Range(0, side).SelectMany(column =>
        {
            var v = (int)Math.Round((height(column, row) + 32768) * 256);
            return new[] { (byte)(v >> 16), (byte)(v >> 8), (byte)v };
        }).ToArray()).ToArray();
        using var packed = new MemoryStream();
        using (var z = new ZLibStream(packed, CompressionLevel.Fastest, leaveOpen: true))
            for (var row = 0; row < side; row++)
            {
                var filter = row % 5;
                z.WriteByte((byte)filter);
                for (var i = 0; i < side * size; i++)
                {
                    int left = i < size ? 0 : lines[row][i - size], up = row == 0 ? 0 : lines[row - 1][i], corner = i < size || row == 0 ? 0 : lines[row - 1][i - size];
                    int p = left + up - corner, a = Math.Abs(p - left), b = Math.Abs(p - up), c = Math.Abs(p - corner);
                    z.WriteByte((byte)(lines[row][i] - filter switch
                    {
                        1 => left, 2 => up, 3 => (left + up) / 2, 4 => a <= b && a <= c ? left : b <= c ? up : corner, _ => 0,
                    }));
                }
            }

        using var png = new MemoryStream();
        png.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        void Chunk(string name, byte[] data)
        {
            var length = new byte[4];
            BinaryPrimitives.WriteInt32BigEndian(length, data.Length);
            png.Write(length); png.Write(System.Text.Encoding.ASCII.GetBytes(name)); png.Write(data); png.Write(new byte[4]);
        }
        Chunk("IHDR", [0, 0, 1, 0, 0, 0, 1, 0, 8, 2, 0, 0, 0]);
        var all = packed.ToArray();
        Chunk("IDAT", all[..(all.Length / 2)]);   // cut in two, as the format allows
        Chunk("IDAT", all[(all.Length / 2)..]);
        Chunk("IEND", []);
        return png.ToArray();
    }

    private static GroundElevationService Service(Func<HttpRequestMessage, HttpResponseMessage> web)
        => new(new FakeWeb(web), NullLogger<GroundElevationService>.Instance);

    [Theory]
    [InlineData(0, 0)] [InlineData(255, 255)] [InlineData(17, 101)] [InlineData(200, 102)] [InlineData(3, 103)] [InlineData(90, 104)]
    public void EveryFilterOfThePictureIsRead(int column, int row)
    {
        static double Height(int c, int r) => 100 + c * 0.5 + r * 3;
        var (r, g, b) = GroundElevationService.Pixel(Png(Height), column, row);
        (r * 256 + g + b / 256.0 - 32768).Should().BeApproximately(Height(column, row), 0.01);
    }

    [Fact]
    public async Task TheTileOfThePlaceIsAsked()
    {
        Uri? asked = null;
        var height = await Service(q => { asked = q.RequestUri; return Tile(115.7); }).AtAsync(50.442339, 4.392556);

        height.Should().Be(115.7);
        asked!.AbsolutePath.Should().EndWith("/13/4195/2762.png");
    }

    [Theory]
    [InlineData(HttpStatusCode.NotFound, "")]
    [InlineData(HttpStatusCode.OK, "not a picture")]
    public async Task WithoutAnAnswerTheHeightIsUnknown(HttpStatusCode status, string body)
        => (await Service(_ => FakeWeb.Json(body, status)).AtAsync(50.44, 4.39)).Should().BeNull();

    [Fact]
    public async Task ACutPictureIsRefused()
        => (await Service(_ => new(HttpStatusCode.OK) { Content = new ByteArrayContent(Png((_, _) => 100)[..300]) }).AtAsync(50.44, 4.39)).Should().BeNull();

    [Theory]
    [InlineData(500, 187, 115.7, 571.3)]   // Rue du Chiffon Rouge, in the valley
    [InlineData(500, 187, 187, 500)]
    [InlineData(20, 187, 250, 10)]         // never under the ground
    public void AStationInTheValleyIsFurtherFromTheAircraft(double height, double airport, double station, double expected)
        => AircraftHeight.AboveStation_m(height, airport, station).Should().BeApproximately(expected, 0.01);

    [Fact]
    public void OnlyAKnownGroundChangesTheNameOfTheSeries()
    {
        var point = new VirtualNoisePoint("A", "A", 50.47, 4.42, true);
        var cone  = new ListeningCone(70, 5);
        var key   = NoiseSeries.Of("EBCI", point, cone);

        key.Should().EndWith("|m3");   // what is already saved stays readable
        NoiseSeries.Of("EBCI", point with { GroundM = 115.7 }, cone).Should().Be(key + "|g116");
    }

    [Fact]
    public async Task ANewPointReceivesItsGroundAndTheAgentReadsIt()
    {
        using var api = new ApiFactory("Development");
        var admin  = await api.SignInAsync("admin", AdminSeeder.DevelopmentPassword);
        var answer = await admin.PostAsJsonAsync("/api/points/admin", new { id = "G1", name = "Valley", lat = 50.44, lon = 4.39, enabled = true, isPublic = true });
        answer.StatusCode.Should().Be(HttpStatusCode.Created, await answer.Content.ReadAsStringAsync());
        (await answer.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("groundM").GetDouble().Should().Be(147.5);

        var points = SitePoints.Read(await api.CreateClient().GetStringAsync("/api/points"), 50.46, 4.45, 40);
        points.Single(p => p.Id == "G1").GroundM.Should().Be(147.5);
        points.Single(p => p.Id == "VNT104").GroundM.Should().Be(120.7);
    }

    [Fact]
    public async Task APointSavedBeforeIsFilledLater()
    {
        using var api = new ApiFactory("Development");
        var points = api.Services.GetRequiredService<PointsDataService>();
        points.Create(new VirtualNoisePoint("OLD", "Old", 50.44, 4.39, true)).Result.Should().Be(PointChange.Done);
        points.WithoutGround().Should().ContainSingle();

        await new GroundFillService(points, api.Services.GetRequiredService<GroundElevationService>(), NullLogger<GroundFillService>.Instance).FillAsync(default);

        points.WithoutGround().Should().BeEmpty();
        points.Find("OLD", null)!.GroundM.Should().Be(147.5);
    }

    [Fact]
    public void ALowerStationHearsTheSameAircraftALittleLess()
    {
        using var api = new ApiFactory("Development");
        var points   = api.Services.GetRequiredService<PointsDataService>();
        var computer = api.Services.GetRequiredService<VirtualNoiseComputerService>();
        var place    = new VirtualNoisePoint("HIGH", "High", 50.44, 4.39, true);
        points.Create(place);
        points.Create(place with { Id = "LOW", GroundM = 115.7 });
        var aircraft = new AircraftState("4ca123", "RYR1", null, 4.39, 50.44, 187 + 500, 80, 246, OnGround: false, VerticalRate: 8);

        var items = computer.Compute([(T0, [aircraft])])[0].Items;
        double Level(string id) => items.Single(i => i.PointId == id).LpTotal_dB;

        // 500 m, then 571 m: 1.2 dB by distance alone, and a little more for the air
        (Level("HIGH") - Level("LOW")).Should().BeInRange(1.0, 2.2);
    }
}
