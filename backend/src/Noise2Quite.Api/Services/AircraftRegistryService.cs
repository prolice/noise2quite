using System.Collections.Concurrent;
using System.IO.Compression;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Type, airline and registration of each aircraft, from the OpenSky aircraft database. The archive
/// has one entry per three first characters of the address: only the aircraft asked for are read.
/// Updated with <c>scripts/update-aircraft-registry.py</c>.
/// </summary>
public sealed class AircraftRegistryService : IDisposable
{
    /// <summary>Several days of traffic. Beyond that the answers are read again.</summary>
    private const int MaxKept = 5_000;

    private readonly ZipArchive? _archive;
    private readonly Lock        _reading = new();
    private readonly ConcurrentDictionary<string, AircraftRecord?> _known = new();

    public AircraftRegistryService(ResourcePathResolver resolver, ILogger<AircraftRegistryService> log)
    {
        var path = resolver.AircraftRegistry;
        if (File.Exists(path)) _archive = ZipFile.OpenRead(path);
        else log.LogError("[Registry] {Path} not found: no aircraft type will be known.", path);
    }

    /// <summary>Null when the aircraft is not in the registry.</summary>
    public AircraftRecord? Lookup(string? icao24)
    {
        var address = icao24?.Trim().ToLowerInvariant();
        if (address is not { Length: 6 }) return null;
        if (_known.TryGetValue(address, out var record)) return record;

        if (_known.Count >= MaxKept) _known.Clear();
        return _known[address] = Read(address);
    }

    private AircraftRecord? Read(string address)
    {
        // An archive has a single read position.
        lock (_reading)
        {
            if (_archive?.GetEntry(address[..3]) is not { } entry) return null;
            using var lines = new StreamReader(entry.Open());
            while (lines.ReadLine() is { } line)
                if (line.StartsWith(address[3..] + "\t", StringComparison.Ordinal))
                    return Parse(address, line.Split('\t'));
            return null;
        }
    }

    private static AircraftRecord Parse(string address, string[] fields)
    {
        string? Field(int i) => fields[i].Length == 0 ? null : fields[i];
        return new AircraftRecord(
            Icao24:           address,
            Registration:     Field(1),
            ManufacturerCode: Field(2),
            ManufacturerName: Field(3),
            Model:            Field(4),
            Typecode:         Field(5),
            OperatorIcao:     Field(6),
            OperatorName:     Field(7),
            Country:          Field(8),
            AircraftClass:    Field(9));
    }

    public void Dispose() => _archive?.Dispose();
}
