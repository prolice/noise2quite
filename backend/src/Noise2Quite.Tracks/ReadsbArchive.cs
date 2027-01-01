using System.Net;
using System.Runtime.CompilerServices;
using System.Text;
using Microsoft.Extensions.Logging;

namespace Noise2Quite.Tracks;

/// <summary>
/// The archive of one UTC day published by adsb.lol: a tar of 3 to 4 GB, cut into parts, with one
/// trace per aircraft in "traces/", then the positions of everyone in "heatmap/" at the very end.
/// It is read while it downloads and never stored.
/// </summary>
public sealed class ReadsbArchive
{
    private const int MaxFailures = 8;

    private readonly HttpClient _http;
    private readonly ILogger _log;
    private readonly List<(string Url, long Size)> _parts = [];

    /// <summary>First pause before a download is resumed; it grows with each failure in a row.</summary>
    public TimeSpan RetryDelay { get; init; } = TimeSpan.FromSeconds(2);
    public string Name { get; }
    public long Length => _parts.Sum(p => p.Size);

    private ReadsbArchive(HttpClient http, ILogger log, string name) => (_http, _log, Name) = (http, log, name);

    /// <summary>Null when the archive of this day is not published.</summary>
    public static async Task<ReadsbArchive?> FindAsync(
        HttpClient http, ILogger log, DateOnly day, CancellationToken ct, TimeSpan? retryDelay = null)
    {
        // One repository per year. The last day of 2024 and that of 2025 were published in that of the next year, days later.
        foreach (var year in new[] { day.Year, day.AddDays(7).Year }.Distinct())
            if (await FindAsync(http, log, day, year, ct, retryDelay) is { } archive) return archive;
        return null;
    }

    private static async Task<ReadsbArchive?> FindAsync(
        HttpClient http, ILogger log, DateOnly day, int year, CancellationToken ct, TimeSpan? retryDelay)
    {
        var name    = $"v{day:yyyy.MM.dd}-planes-readsb-prod-0";
        var archive = new ReadsbArchive(http, log, name) { RetryDelay = retryDelay ?? TimeSpan.FromSeconds(2) };
        for (var part = 'a'; part <= 'z'; part++)
        {
            var url = $"https://github.com/adsblol/globe_history_{year}/releases/download/{name}/{name}.tar.a{part}";
            using var response = await archive.GetAsync(url, 0, 0, ct);
            if (response.StatusCode == HttpStatusCode.NotFound) break;
            archive._parts.Add((url, response.EnsureSuccessStatusCode().Content.Headers.ContentRange?.Length
                ?? throw new IOException($"{url} does not say its size.")));
        }
        return archive._parts.Count > 0 ? archive : null;
    }

    private async Task<HttpResponseMessage> GetAsync(string url, long from, long? to, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Range = new(from, to);
        return await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
    }

    /// <summary>A file of the archive. Its content can be read until the next one is asked.</summary>
    public sealed record Entry(string Name, long Size, Stream Content);

    /// <summary>The files from this position on. In the middle of a file, starts with the next one.</summary>
    public async IAsyncEnumerable<Entry> ReadAsync(long from, [EnumeratorCancellation] CancellationToken ct)
    {
        await using var bytes = new BufferedStream(new Download(this, from / 512 * 512, ct), 1 << 16);
        var header = new byte[512];
        var inStep = from == 0;
        while (await bytes.ReadAtLeastAsync(header, 512, throwOnEndOfStream: false, ct) is var read && read > 0)
        {
            if (read == 512 && Size(header) is { } size)
            {
                inStep = true;
                var content = new Part(bytes, size);
                yield return new Entry(Encoding.ASCII.GetString(header, 0, 100).TrimEnd('\0'), size, content);
                await content.SkipAsync((512 - size % 512) % 512, ct);
            }
            else if (inStep && header.AsSpan(0, read).ContainsAnyExcept((byte)0))
                throw new InvalidDataException($"{Name} cannot be read: a file header is wrong.");
        }
    }

    /// <summary>Size of the file announced by a tar header. Null when these bytes are not one.</summary>
    private static long? Size(ReadOnlySpan<byte> header)
    {
        if (!header[257..262].SequenceEqual("ustar"u8)) return null;
        var sum = 8 * ' ';                                        // the checksum counts itself as spaces
        for (var i = 0; i < 512; i++) if (i is < 148 or >= 156) sum += header[i];
        return Octal(header[148..156]) == sum ? Octal(header[124..136]) : null;

        static long? Octal(ReadOnlySpan<byte> field)
        {
            long value = 0;
            foreach (var c in field.Trim(" \0"u8))
                if (c is >= (byte)'0' and <= (byte)'7') value = value * 8 + c - '0'; else return null;
            return value;
        }
    }

    /// <summary>One file inside the tar.</summary>
    private sealed class Part(Stream source, long left) : ForwardStream
    {
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            if (left == 0 || buffer.Length == 0) return 0;
            var read = await source.ReadAsync(buffer[..(int)Math.Min(buffer.Length, left)], ct);
            if (read == 0) throw new EndOfStreamException("The archive stops in the middle of a file.");
            left -= read;
            return read;
        }

        public async Task SkipAsync(long padding, CancellationToken ct)
        {
            left += padding;
            var buffer = new byte[1 << 15];
            while (left > 0) _ = await ReadAsync(buffer, ct);
        }
    }

    /// <summary>
    /// The parts one after the other. A connection can be cut without any error: what was received
    /// is compared with the announced size, and the download goes on from there.
    /// </summary>
    private sealed class Download(ReadsbArchive archive, long position, CancellationToken stop) : ForwardStream
    {
        private HttpResponseMessage? _response;
        private Stream? _body;
        private long _left;
        private int  _failures;

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            while (position < archive.Length)
            {
                using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct, stop);
                limit.CancelAfter(TimeSpan.FromSeconds(60));
                Exception? error = null;
                try
                {
                    if (_body is null) await OpenAsync(limit.Token);
                    var read = await _body!.ReadAsync(buffer, limit.Token);
                    position += read;
                    _left    -= read;
                    if (_left == 0) Disconnect();
                    if (read > 0) { _failures = 0; return read; }
                }
                catch (Exception ex) when (ex is not InvalidDataException && !ct.IsCancellationRequested && !stop.IsCancellationRequested)
                {
                    error = ex;
                }
                Disconnect();
                if (++_failures > MaxFailures) throw new IOException($"{archive.Name}: the download keeps stopping.", error);
                archive._log.LogWarning("[Archive] Cut at {Position:N0} of {Length:N0} bytes, resuming ({Error}).",
                    position, archive.Length, error?.Message ?? "no error given");
                await Task.Delay(archive.RetryDelay * _failures, stop);
            }
            return 0;
        }

        private async Task OpenAsync(CancellationToken ct)
        {
            var (from, i) = (position, 0);
            while (from >= archive._parts[i].Size) from -= archive._parts[i++].Size;
            var (url, size) = archive._parts[i];
            _response = await archive.GetAsync(url, from, null, ct);
            var range = _response.EnsureSuccessStatusCode().Content.Headers.ContentRange;
            if (range?.From != from || range.Length != size)
                throw new InvalidDataException($"{archive.Name} changed while it was read.");
            _left = size - from;
            _body = await _response.Content.ReadAsStreamAsync(ct);
        }

        private void Disconnect()
        {
            _response?.Dispose();
            (_response, _body) = (null, null);
        }

        protected override void Dispose(bool disposing) { Disconnect(); base.Dispose(disposing); }
    }

    private abstract class ForwardStream : Stream
    {
        public override bool CanRead  => true;
        public override bool CanSeek  => false;
        public override bool CanWrite => false;
        public override long Length   => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public abstract override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default);
        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct)
            => ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();
        public override int  Read(byte[] buffer, int offset, int count)
            => ReadAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
