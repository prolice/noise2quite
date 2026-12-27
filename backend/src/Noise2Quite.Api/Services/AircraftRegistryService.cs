using System.Collections.Concurrent;
using System.IO.Compression;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Type, airline and registration of each aircraft, from the OpenSky aircraft database completed
/// with the Mictronics one. The archive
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
    private readonly ConcurrentDictionary<string, AircraftRecord>  _learned = new();
    private readonly Lazy<Dictionary<string, string>>              _classes;

    public AircraftRegistryService(ResourcePathResolver resolver, ILogger<AircraftRegistryService> log)
    {
        _classes = new(ReadClasses);
        var path = resolver.AircraftRegistry;
        if (File.Exists(path)) _archive = ZipFile.OpenRead(path);
        else log.LogError("[Registry] {Path} not found: no aircraft type will be known.", path);
    }

    /// <summary>Null when the aircraft is not in the registry.</summary>
    public AircraftRecord? Lookup(string? icao24)
    {
        var address = icao24?.Trim().ToLowerInvariant();
        if (address is not { Length: 6 }) return null;
        if (_learned.TryGetValue(address, out var record) || _known.TryGetValue(address, out record)) return record;

        if (_known.Count >= MaxKept) _known.Clear();
        return _known[address] = Read(address);
    }

    /// <summary>
    /// Keeps, until the next start, the type of an aircraft as told by another source. What the
    /// registry says about another aircraft that had the same address is dropped.
    /// </summary>
    public void Learn(string icao24, string typecode, string? registration)
    {
        var address = icao24.Trim().ToLowerInvariant();
        typecode = typecode.Trim().ToUpperInvariant();
        var old  = Lookup(address);
        var same = old is not null && (old.Registration is null || old.Registration == registration);
        var record = same ? old! : new AircraftRecord(address, null, null, null, null, null, null, null, old?.Country, null);

        if (_learned.Count >= MaxKept) _learned.Clear();
        _learned[address] = record with
        {
            Registration  = registration ?? record.Registration,
            Typecode      = typecode,
            AircraftClass = _classes.Value.GetValueOrDefault(typecode) ?? record.AircraftClass,
        };
    }

    /// <summary>Usual class of each type: A20N is L2J.</summary>
    /// <summary>ICAO description of a type designator, such as L2J. Null when it is not known.</summary>
    public string? ClassOf(string? typecode) => typecode is null ? null : _classes.Value.GetValueOrDefault(typecode.Trim().ToUpperInvariant());

    private Dictionary<string, string> ReadClasses()
    {
        lock (_reading)
        {
            if (_archive?.GetEntry("types") is not { } entry) return [];
            using var lines = new StreamReader(entry.Open());
            return lines.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries)
                .Select(l => l.Split('\t')).ToDictionary(f => f[0], f => f[1]);
        }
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
