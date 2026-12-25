using System.Text;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Unit tests for OverlayUploadService:
/// – valid GeoJSON upload
/// – invalid JSON rejected
/// – wrong layer type geometry rejected
/// – too-large file rejected
/// – enable/disable toggle
/// – delete removes file and metadata
/// </summary>
public sealed class OverlayUploadServiceTests : IDisposable
{
    private readonly string _tempDir;
    private readonly OverlayUploadService _svc;

    public OverlayUploadServiceTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"n2q-test-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDir);

        var env = new FakeWebHostEnvironment(_tempDir);
        _svc    = new OverlayUploadService(env, NullLogger<OverlayUploadService>.Instance);
    }

    public void Dispose()
    {
        if (Directory.Exists(_tempDir))
            Directory.Delete(_tempDir, recursive: true);
    }

    [Fact]
    public void Uploads_GoToTheFolderOfTheSetting()
    {
        var chosen = Path.Combine(_tempDir, "elsewhere", "overlays");
        var config = new Microsoft.Extensions.Configuration.ConfigurationManager { ["OverlayUploads:Directory"] = chosen };
        _ = new OverlayUploadService(new FakeWebHostEnvironment(_tempDir), NullLogger<OverlayUploadService>.Instance, config);
        Assert.True(Directory.Exists(chosen));
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private static Stream ToStream(string s) =>
        new MemoryStream(Encoding.UTF8.GetBytes(s));

    private const string ValidRunwayGeoJson = """
        {
          "type": "FeatureCollection",
          "features": [
            {
              "type": "Feature",
              "geometry": {
                "type": "Polygon",
                "coordinates": [[[4.45, 50.45],[4.46, 50.45],[4.46, 50.46],[4.45, 50.46],[4.45, 50.45]]]
              },
              "properties": { "name": "RWY 25L" }
            }
          ]
        }
        """;

    private const string ValidPointGeoJson = """
        {
          "type": "FeatureCollection",
          "features": [
            {
              "type": "Feature",
              "geometry": { "type": "Point", "coordinates": [4.45, 50.45] },
              "properties": { "name": "VOR EBCI" }
            }
          ]
        }
        """;

    // ── Tests ─────────────────────────────────────────────────────────────────

    [Fact]
    public async Task Upload_ValidGeoJson_Returns200_AndStoresFile()
    {
        var stream = ToStream(ValidRunwayGeoJson);
        var (dto, err) = await _svc.UploadAsync(
            OverlayLayerType.RunwaysOverlay, "EBCI",
            "runway.geojson", "application/geo+json",
            stream, Encoding.UTF8.GetByteCount(ValidRunwayGeoJson),
            CancellationToken.None);

        err.Should().BeNull();
        dto.Should().NotBeNull();
        dto!.Id.Should().HaveLength(32);
        dto.FeatureCount.Should().Be(1);
        dto.LayerType.Should().Be(OverlayLayerType.RunwaysOverlay);
        dto.Icao.Should().Be("EBCI");
        dto.Enabled.Should().BeTrue();

        // File should exist on disk
        var storedPath = Path.Combine(_tempDir, "Data", "OverlaysUploads", dto.StoredFileName);
        File.Exists(storedPath).Should().BeTrue();
    }

    [Theory]
    [InlineData("[1]")]
    [InlineData("3")]
    [InlineData("""{"type":1}""")]
    [InlineData("""{"type":"Feature","geometry":[1]}""")]
    [InlineData("""{"type":"Feature","geometry":{"type":7}}""")]
    public async Task Upload_JsonThatIsNotGeoJson_IsRefused_NotAnError(string json)
    {
        var (dto, err) = await _svc.UploadAsync(OverlayLayerType.GenericOverlay, null, "odd.json", "application/json",
            ToStream(json), json.Length, CancellationToken.None);
        dto.Should().BeNull();
        err.Should().NotBeNullOrEmpty();
    }

    [Fact]
    public async Task Upload_InvalidJson_Returns400()
    {
        var stream = ToStream("{ not valid json !!");
        var (dto, err) = await _svc.UploadAsync(
            OverlayLayerType.GenericOverlay, null,
            "bad.json", "application/json",
            stream, 20,
            CancellationToken.None);

        dto.Should().BeNull();
        err.Should().NotBeNullOrEmpty();
        err.Should().Contain("Invalid JSON");
    }

    [Fact]
    public async Task Upload_WrongGeometryForLayerType_Returns400()
    {
        // AirspaceCTR expects Polygon/MultiPolygon, not Point
        var stream = ToStream(ValidPointGeoJson);
        var (dto, err) = await _svc.UploadAsync(
            OverlayLayerType.AirspaceCTR, null,
            "navaid.json", "application/json",
            stream, Encoding.UTF8.GetByteCount(ValidPointGeoJson),
            CancellationToken.None);

        dto.Should().BeNull();
        err.Should().NotBeNullOrEmpty();
        err.Should().Contain("AirspaceCTR");
    }

    [Fact]
    public async Task Upload_TooLargeFile_Returns400()
    {
        // File size reported as larger than MaxFileSizeBytes
        var stream = ToStream("{}");
        var (dto, err) = await _svc.UploadAsync(
            OverlayLayerType.GenericOverlay, null,
            "big.json", "application/json",
            stream, OverlayUploadService.MaxFileSizeBytes + 1,
            CancellationToken.None);

        dto.Should().BeNull();
        err.Should().Contain("maximum");
    }

    [Fact]
    public async Task Upload_BadExtension_Returns400()
    {
        var stream = ToStream(ValidRunwayGeoJson);
        var (dto, err) = await _svc.UploadAsync(
            OverlayLayerType.RunwaysOverlay, null,
            "runway.exe", "application/json",
            stream, 100,
            CancellationToken.None);

        dto.Should().BeNull();
        err.Should().Contain("extension");
    }

    [Fact]
    public async Task Upload_InvalidCoordinates_Returns400()
    {
        var badCoords = """
            {
              "type": "FeatureCollection",
              "features": [{
                "type": "Feature",
                "geometry": { "type": "Point", "coordinates": [200.0, 50.0] },
                "properties": {}
              }]
            }
            """;
        var stream = ToStream(badCoords);
        var (dto, err) = await _svc.UploadAsync(
            OverlayLayerType.NavaidsOverlay, null,
            "bad-coords.json", "application/json",
            stream, Encoding.UTF8.GetByteCount(badCoords),
            CancellationToken.None);

        dto.Should().BeNull();
        err.Should().Contain("Longitude");
    }

    [Fact]
    public async Task EnableDisable_Toggle_Works()
    {
        var stream = ToStream(ValidRunwayGeoJson);
        var (dto, _) = await _svc.UploadAsync(
            OverlayLayerType.RunwaysOverlay, null,
            "runway.geojson", "application/geo+json",
            stream, Encoding.UTF8.GetByteCount(ValidRunwayGeoJson),
            CancellationToken.None);

        dto.Should().NotBeNull();

        // Disable
        var ok = await _svc.SetEnabledAsync(dto!.Id, false, CancellationToken.None);
        ok.Should().BeTrue();
        var afterDisable = _svc.List(null).First(u => u.Id == dto.Id);
        afterDisable.Enabled.Should().BeFalse();

        // Re-enable
        await _svc.SetEnabledAsync(dto.Id, true, CancellationToken.None);
        var afterEnable = _svc.List(null).First(u => u.Id == dto.Id);
        afterEnable.Enabled.Should().BeTrue();
    }

    [Fact]
    public async Task Delete_RemovesFileAndMetadata()
    {
        var stream = ToStream(ValidRunwayGeoJson);
        var (dto, _) = await _svc.UploadAsync(
            OverlayLayerType.RunwaysOverlay, null,
            "runway.geojson", "application/geo+json",
            stream, Encoding.UTF8.GetByteCount(ValidRunwayGeoJson),
            CancellationToken.None);

        dto.Should().NotBeNull();
        var storedPath = Path.Combine(_tempDir, "Data", "OverlaysUploads", dto!.StoredFileName);
        File.Exists(storedPath).Should().BeTrue();

        var ok = await _svc.DeleteAsync(dto.Id, CancellationToken.None);
        ok.Should().BeTrue();

        // File removed
        File.Exists(storedPath).Should().BeFalse();

        // Metadata removed
        var remaining = _svc.List(null);
        remaining.Any(u => u.Id == dto.Id).Should().BeFalse();
    }

    [Fact]
    public async Task List_FilterByIcao_Works()
    {
        // Upload one for EBCI, one global
        var s1 = ToStream(ValidRunwayGeoJson);
        await _svc.UploadAsync(OverlayLayerType.RunwaysOverlay, "EBCI", "rwy1.geojson",
            "application/geo+json", s1, Encoding.UTF8.GetByteCount(ValidRunwayGeoJson), CancellationToken.None);

        var s2 = ToStream(ValidRunwayGeoJson);
        await _svc.UploadAsync(OverlayLayerType.RunwaysOverlay, null, "rwy2.geojson",
            "application/geo+json", s2, Encoding.UTF8.GetByteCount(ValidRunwayGeoJson), CancellationToken.None);

        var ebci  = _svc.List("EBCI");
        var all   = _svc.List(null);

        ebci.Should().HaveCount(1);
        ebci[0].Icao.Should().Be("EBCI");
        all.Should().HaveCount(2);
    }
}

// ── Test doubles ───────────────────────────────────────────────────────────────

file sealed class FakeWebHostEnvironment : IWebHostEnvironment
{
    private readonly string _root;
    public FakeWebHostEnvironment(string root) => _root = root;

    public string WebRootPath { get => _root; set { } }
    public string ContentRootPath { get => _root; set { } }
    public string EnvironmentName { get => "Development"; set { } }
    public string ApplicationName { get => "TestApp"; set { } }
    public Microsoft.Extensions.FileProviders.IFileProvider ContentRootFileProvider { get => null!; set { } }
    public Microsoft.Extensions.FileProviders.IFileProvider WebRootFileProvider { get => null!; set { } }
}

