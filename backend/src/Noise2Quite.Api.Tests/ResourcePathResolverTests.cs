using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>
/// Unit tests for <see cref="ResourcePathResolver"/>.
///
/// These tests verify that the resolver correctly locates files and directories
/// using a known fixture path (the test's own output directory, which has the
/// real resource files copied there by the .csproj Content items).
/// </summary>
public sealed class ResourcePathResolverTests
{
    // ── Helpers ───────────────────────────────────────────────────────────────

    /// <summary>
    /// Creates a resolver pointing at <see cref="AppContext.BaseDirectory"/>,
    /// which is the test project's bin/Debug/net10.0 folder.
    /// The API .csproj Content items copy all resources there, so the files
    /// should exist at their expected sub-paths.
    /// </summary>
    private static ResourcePathResolver CreateResolver()
    {
        var env = new FakeHostEnvironment(AppContext.BaseDirectory);
        return new ResourcePathResolver(env);
    }

    // ── Required data files ───────────────────────────────────────────────────

    [Fact]
    public void AirportsDat_ResolvedPath_FileExists()
    {
        var resolver = CreateResolver();
        Assert.True(File.Exists(resolver.AirportsDat),
            $"airports.dat not found at: {resolver.AirportsDat}");
    }

    [Fact]
    public void NoiseRawCsv_ResolvedPath_FileExists()
    {
        var resolver = CreateResolver();
        Assert.True(File.Exists(resolver.NoiseRawCsv),
            $"noise_raw.csv not found at: {resolver.NoiseRawCsv}");
    }

    [Fact]
    public void PlanesDat_ResolvedPath_FileExists()
    {
        var resolver = CreateResolver();
        Assert.True(File.Exists(resolver.PlanesDat),
            $"planes.dat not found at: {resolver.PlanesDat}");
    }

    // ── Required directories ──────────────────────────────────────────────────

    [Fact]
    public void ImagesDir_ResolvedPath_DirectoryExists()
    {
        var resolver = CreateResolver();
        Assert.True(Directory.Exists(resolver.ImagesDir),
            $"images/ directory not found at: {resolver.ImagesDir}");
    }

    [Fact]
    public void VirtualNoisePointsDir_ResolvedPath_DirectoryExists()
    {
        var resolver = CreateResolver();
        Assert.True(Directory.Exists(resolver.VirtualNoisePointsDir),
            $"virtualNoisePoints/ directory not found at: {resolver.VirtualNoisePointsDir}");
    }

    [Fact]
    public void OpenSkyAircraftDbDir_ResolvedPath_DirectoryExists()
    {
        var resolver = CreateResolver();
        Assert.True(Directory.Exists(resolver.OpenSkyAircraftDbDir),
            $"OpenSkyAircraftCompleteDb/ directory not found at: {resolver.OpenSkyAircraftDbDir}");
    }

    // ── Image files ───────────────────────────────────────────────────────────

    [Theory]
    [InlineData("Noise2Quite-logo.png")]
    [InlineData("Noise2Quite-logo.transparent.png")]
    [InlineData("Noise2Quite_splash-screen-webApp-V1.png")]
    public void ImagesDir_ContainsExpectedFiles(string filename)
    {
        var resolver = CreateResolver();
        var fullPath = Path.Combine(resolver.ImagesDir, filename);
        Assert.True(File.Exists(fullPath),
            $"Expected image file not found: {fullPath}");
    }

    // ── VNP files ─────────────────────────────────────────────────────────────

    [Theory]
    [InlineData("ebci")]
    [InlineData("kord")]
    public void VirtualNoisePointsFile_KnownIcao_ReturnsExistingPath(string icao)
    {
        var resolver = CreateResolver();
        var path     = resolver.VirtualNoisePointsFile(icao);
        Assert.True(File.Exists(path),
            $"VNP file for ICAO '{icao}' not found at: {path}");
    }

    [Fact]
    public void VirtualNoisePointsFile_NormalisesIcaoToLowerCase()
    {
        var resolver = CreateResolver();
        var lower    = resolver.VirtualNoisePointsFile("ebci");
        var upper    = resolver.VirtualNoisePointsFile("EBCI");
        Assert.Equal(lower, upper);
    }

    // ── Missing file fallback ─────────────────────────────────────────────────

    [Fact]
    public void Resolve_MissingFile_ReturnsDeterministicBaseDirectoryPath()
    {
        var resolver = CreateResolver();
        var result   = resolver.Resolve("resources", "does_not_exist.txt");

        // Must be an absolute path rooted at AppContext.BaseDirectory
        Assert.True(Path.IsPathRooted(result));
        Assert.Contains("does_not_exist.txt", result);
    }

    // ── Fake host environment ─────────────────────────────────────────────────

    private sealed class FakeHostEnvironment : IHostEnvironment
    {
        public FakeHostEnvironment(string contentRootPath)
        {
            ContentRootPath     = contentRootPath;
            ContentRootFileProvider = new PhysicalFileProvider(contentRootPath);
        }

        public string EnvironmentName { get; set; } = "Testing";
        public string ApplicationName { get; set; } = "Noise2Quite.Api.Tests";
        public string ContentRootPath { get; set; }
        public IFileProvider ContentRootFileProvider { get; set; }
    }
}


