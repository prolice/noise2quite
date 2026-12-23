using System.Buffers.Binary;
using System.IO.Compression;
using Azure;
using Azure.Data.Tables;
using Azure.Identity;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

/// <summary>Where the noise history survives a restart.</summary>
public interface INoiseArchive
{
    /// <summary>Adds an hour to what is already saved for it.</summary>
    Task SaveAsync(NoiseHour hour, CancellationToken ct);
    /// <summary>Saving the same pass twice changes nothing.</summary>
    Task SaveAsync(string series, NoisePass pass, CancellationToken ct);
    Task<IReadOnlyList<NoiseHour>>      GetHoursAsync(string series, DateTime fromUtc, CancellationToken ct);
    Task<IReadOnlyList<NoiseHourTotal>> GetTotalsAsync(string series, DateTime fromUtc, CancellationToken ct);
    Task<IReadOnlyList<NoisePass>>      GetPassesAsync(string series, DateTime fromUtc, CancellationToken ct);
}

/// <summary>
/// Azure Table Storage, or its emulator Azurite. One partition per series; one row per hour in
/// "NoiseHours", with its total beside the slots so that a year is read without them, and one
/// row per aircraft heard in "NoisePasses".
/// </summary>
public sealed class TableNoiseArchive : INoiseArchive
{
    private readonly TableClient _hours, _passes;
    private volatile bool _created;

    public TableNoiseArchive(IOptions<NoiseArchiveOptions> options)
    {
        var o      = options.Value;
        var client = new TableClientOptions();
        client.Retry.MaxRetries     = 2;                          // NoiseArchiveService tries again later anyway
        client.Retry.NetworkTimeout = TimeSpan.FromSeconds(10);
        var service = o.ConnectionString.Length > 0
            ? new TableServiceClient(o.ConnectionString, client)
            : new TableServiceClient(new Uri(o.Endpoint), new ManagedIdentityCredential(ManagedIdentityId.SystemAssigned), client);
        _hours  = service.GetTableClient("NoiseHours");
        _passes = service.GetTableClient("NoisePasses");
    }

    public async Task SaveAsync(NoiseHour hour, CancellationToken ct)
    {
        await CreateTablesAsync(ct);
        var saved  = await _hours.GetEntityIfExistsAsync<TableEntity>(hour.Series, HourKey(hour.StartUtc), cancellationToken: ct);
        var merged = saved.HasValue ? hour.MergedWith(ToHour(saved.Value!)) : hour;
        var entity = new TableEntity(hour.Series, HourKey(hour.StartUtc))
        {
            ["Slots"]   = Pack(merged.Slots),
            ["Energy"]  = merged.Total.Energy,
            ["Seconds"] = merged.Total.Seconds,
        };
        // Refused when another instance wrote in between: the caller comes back with the same hour.
        if (saved.HasValue) await _hours.UpdateEntityAsync(entity, saved.Value!.ETag, TableUpdateMode.Replace, ct);
        else                await _hours.AddEntityAsync(entity, ct);
    }

    public async Task SaveAsync(string series, NoisePass pass, CancellationToken ct)
    {
        await CreateTablesAsync(ct);
        await _passes.UpsertEntityAsync(new TableEntity(series, $"{pass.StartUtc:yyyyMMddHHmmss}_{pass.Icao24}")
        {
            ["Icao24"]   = pass.Icao24,
            ["Callsign"] = pass.Callsign,
            ["Start"]    = pass.StartUtc,
            ["Loudest"]  = pass.LoudestUtc,
            ["Lmax"]     = pass.Lmax_dB,
            ["Sel"]      = pass.Sel_dB,
            ["Distance"] = pass.Distance_m,
            ["Duration"] = pass.DurationSeconds,
        }, TableUpdateMode.Replace, ct);
    }

    public Task<IReadOnlyList<NoiseHour>> GetHoursAsync(string series, DateTime fromUtc, CancellationToken ct)
        => ReadAsync(_hours, series, HourKey(fromUtc), null, ToHour, ct);

    public Task<IReadOnlyList<NoiseHourTotal>> GetTotalsAsync(string series, DateTime fromUtc, CancellationToken ct)
        => ReadAsync(_hours, series, HourKey(fromUtc), ["RowKey", "Energy", "Seconds"],
            e => new NoiseHourTotal(HourOf(e.RowKey), e.GetDouble("Energy") ?? 0, e.GetInt32("Seconds") ?? 0), ct);

    public Task<IReadOnlyList<NoisePass>> GetPassesAsync(string series, DateTime fromUtc, CancellationToken ct)
        => ReadAsync(_passes, series, $"{fromUtc:yyyyMMddHHmmss}", null, e => new NoisePass(
            e.GetString("Icao24"), e.GetString("Callsign"), e.GetDateTime("Start")!.Value, e.GetDateTime("Loudest")!.Value,
            e.GetDouble("Lmax")!.Value, e.GetDouble("Sel")!.Value, e.GetDouble("Distance")!.Value, e.GetInt32("Duration")!.Value), ct);

    // ─── Private ──────────────────────────────────────────────────────────────

    private async Task<IReadOnlyList<T>> ReadAsync<T>(
        TableClient table, string series, string fromKey, string[]? columns, Func<TableEntity, T> read, CancellationToken ct)
    {
        await CreateTablesAsync(ct);
        var rows = new List<T>();
        await foreach (var e in table.QueryAsync<TableEntity>(
            TableClient.CreateQueryFilter($"PartitionKey eq {series} and RowKey ge {fromKey}"), select: columns, cancellationToken: ct))
            rows.Add(read(e));
        return rows;
    }

    private async Task CreateTablesAsync(CancellationToken ct)
    {
        if (_created) return;
        await _hours.CreateIfNotExistsAsync(ct);
        await _passes.CreateIfNotExistsAsync(ct);
        _created = true;
    }

    private static string HourKey(DateTime utc) => $"{utc:yyyyMMddHH}";

    private static DateTime HourOf(string key) => DateTime.ParseExact(key, "yyyyMMddHH", null,
        System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal);

    private static NoiseHour ToHour(TableEntity e) => new(e.PartitionKey, HourOf(e.RowKey), Unpack(e.GetBinary("Slots")));

    // Mostly silence: 4 kB take a few hundred bytes once compressed.
    private const int SlotBytes = 12;

    public static byte[] Pack(NoiseSlot[] slots)
    {
        var raw = new byte[slots.Length * SlotBytes];
        for (var i = 0; i < slots.Length; i++)
        {
            var s  = slots[i];
            var to = raw.AsSpan(i * SlotBytes);
            BinaryPrimitives.WriteSingleLittleEndian(to, (float)s.Energy);
            BinaryPrimitives.WriteSingleLittleEndian(to[4..], s.Lmax_dB);
            (to[8], to[9], to[10], to[11]) = (s.Seconds, s.MaxAircraft, s.FirstHeard, s.LastHeard);
        }
        var packed = new byte[BrotliEncoder.GetMaxCompressedLength(raw.Length)];
        if (!BrotliEncoder.TryCompress(raw, packed, out var length)) throw new InvalidOperationException("Compression failed.");
        return packed[..length];
    }

    public static NoiseSlot[] Unpack(byte[] packed)
    {
        var raw = new byte[NoiseHour.SlotCount * SlotBytes];
        if (!BrotliDecoder.TryDecompress(packed, raw, out var length) || length != raw.Length)
            throw new InvalidDataException("Unreadable hour of noise.");
        var slots = new NoiseSlot[NoiseHour.SlotCount];
        for (var i = 0; i < slots.Length; i++)
        {
            var from = raw.AsSpan(i * SlotBytes);
            slots[i] = new NoiseSlot
            {
                Energy  = BinaryPrimitives.ReadSingleLittleEndian(from),
                Lmax_dB = BinaryPrimitives.ReadSingleLittleEndian(from[4..]),
                Seconds = from[8], MaxAircraft = from[9], FirstHeard = from[10], LastHeard = from[11],
            };
        }
        return slots;
    }
}
