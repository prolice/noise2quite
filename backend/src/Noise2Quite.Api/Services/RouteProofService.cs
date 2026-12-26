using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Noise2Quite.Api.Data;
using Noise2Quite.Api.Data.Entities;
using Noise2Quite.Api.Services.Identity;

namespace Noise2Quite.Api.Services;

/// <summary>One official chart to hand in: where to download it, and the fingerprint of the file in force.</summary>
public sealed record RouteDocument(string Id, string Title, string Url, string Sha256);

/// <param name="SourcePage">Page of the publisher that lists the charts, when a direct address no longer answers.</param>
public sealed record RouteDocuments(string? SourcePage, IReadOnlyList<RouteDocument> Documents, DateTimeOffset SetUtc);

public sealed record RouteDocumentState(string Id, string Title, string Url, DateTimeOffset? ReceivedUtc);

/// <param name="Permitted">The account has <see cref="PermissionCodes.CheckAirportRoutes"/>.</param>
/// <param name="Exempt">It already receives the routes themselves, so it has nothing to hand in.</param>
/// <param name="Open">An administrator said which charts are asked for at this airport.</param>
/// <param name="Granted">It may see how the flights followed the published routes.</param>
public sealed record RouteProofState(
    string Airport, bool Permitted, bool Exempt, bool Open, bool Granted, string? SourcePage, IReadOnlyList<RouteDocumentState> Documents);

/// <summary>
/// The published routes of an airport cannot be handed out by this site. An account opens the check of the
/// routes flown by showing that it fetched the official charts itself: it sends the files, and each must be,
/// bit for bit, the one in force. A new version of a chart closes the access until the new file is sent.
/// </summary>
public sealed partial class RouteProofService(AppDbContext db, PermissionService permissions)
{
    public const int MaxBytes = 8_000_000, MaxDocuments = 6;

    private static string Key(string icao) => $"route-documents:{icao.ToUpperInvariant()}";

    [GeneratedRegex("^[A-Za-z0-9_-]{1,24}$")] private static partial Regex IdPattern();
    [GeneratedRegex("^[0-9a-f]{64}$")]        private static partial Regex HashPattern();

    public static string Fingerprint(ReadOnlySpan<byte> file) => Convert.ToHexStringLower(SHA256.HashData(file));
    public static bool LooksLikePdf(ReadOnlySpan<byte> file) => file.StartsWith("%PDF-"u8);

    public async Task<RouteDocuments?> DocumentsAsync(string icao, CancellationToken ct)
        => await db.AppSettings.AsNoTracking().Where(s => s.Key == Key(icao)).Select(s => s.Value).FirstOrDefaultAsync(ct) is { } json
            ? JsonSerializer.Deserialize<RouteDocuments>(json) : null;

    /// <summary>Null and the reason when the list cannot be used.</summary>
    public static RouteDocuments? Clean(string? sourcePage, IReadOnlyList<RouteDocument>? documents, DateTimeOffset now, out string error)
    {
        error = "";
        if (documents is null || documents.Count is 0 or > MaxDocuments) { error = $"Give 1 to {MaxDocuments} charts."; return null; }
        if (sourcePage is not null && !IsHttps(sourcePage)) { error = "The page of the publisher must be an https address."; return null; }
        var kept = new List<RouteDocument>();
        foreach (var d in documents)
        {
            var (id, title, url, hash) = (d.Id?.Trim() ?? "", d.Title?.Trim() ?? "", d.Url?.Trim() ?? "", d.Sha256?.Trim().ToLowerInvariant() ?? "");
            if (!IdPattern().IsMatch(id)) { error = "A chart needs a short name: letters, digits, - and _."; return null; }
            if (title.Length is 0 or > 80) { error = $"Chart {id}: give a title of 80 characters at most."; return null; }
            if (!IsHttps(url)) { error = $"Chart {id}: the address must start with https://."; return null; }
            if (!HashPattern().IsMatch(hash)) { error = $"Chart {id}: the fingerprint is the SHA-256 of the file, 64 hexadecimal characters."; return null; }
            if (kept.Any(k => k.Id.Equals(id, StringComparison.OrdinalIgnoreCase))) { error = $"Chart {id} is given twice."; return null; }
            if (kept.Any(k => k.Sha256 == hash)) { error = $"Chart {id} has the fingerprint of another one."; return null; }
            kept.Add(new RouteDocument(id, title, url, hash));
        }
        return new RouteDocuments(sourcePage?.Trim(), kept, now);
    }

    private static bool IsHttps(string address)
        => address.Length <= 300 && Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps;

    public async Task SetDocumentsAsync(string icao, RouteDocuments documents, CancellationToken ct)
    {
        var row = await db.AppSettings.FindAsync([Key(icao)], ct);
        if (row is null) db.AppSettings.Add(row = new AppSetting { Key = Key(icao) });
        row.Value = JsonSerializer.Serialize(documents);
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Nobody is asked for anything any more: the check is closed at this airport, except for the exempt accounts.</summary>
    public async Task<bool> RemoveDocumentsAsync(string icao, CancellationToken ct)
        => await db.AppSettings.Where(s => s.Key == Key(icao)).ExecuteDeleteAsync(ct) > 0;

    /// <summary>Accounts whose receipts are all those of the charts in force.</summary>
    public async Task<int> AccountsAsync(string icao, CancellationToken ct)
    {
        if (await DocumentsAsync(icao, ct) is not { } asked) return 0;
        var receipts = await db.RouteProofs.AsNoTracking().Where(p => p.Icao == icao.ToUpperInvariant()).Select(p => new { p.UserId, p.DocumentId, p.Sha256 }).ToListAsync(ct);
        return receipts.GroupBy(r => r.UserId).Count(g => asked.Documents.All(d => g.Any(r => r.DocumentId == d.Id && r.Sha256 == d.Sha256)));
    }

    public async Task<RouteProofState> StateAsync(string userId, string icao, CancellationToken ct)
    {
        icao = icao.ToUpperInvariant();
        var permitted = await permissions.HasPermissionAsync(userId, PermissionCodes.CheckAirportRoutes);
        var exempt    = permitted && await permissions.HasPermissionAsync(userId, PermissionCodes.ViewAirportProcedures);
        var asked     = await DocumentsAsync(icao, ct);
        // Nothing to show to an account that cannot open the check, whatever is asked for.
        if (!permitted) return new RouteProofState(icao, false, false, asked is not null, false, null, []);
        var receipts  = asked is null ? [] : await db.RouteProofs.AsNoTracking().Where(p => p.UserId == userId && p.Icao == icao).ToListAsync(ct);
        var states    = (asked?.Documents ?? []).Select(d => new RouteDocumentState(d.Id, d.Title, d.Url,
            receipts.FirstOrDefault(r => r.DocumentId == d.Id && r.Sha256 == d.Sha256)?.ReceivedUtc)).ToList();
        var granted   = permitted && (exempt || (asked is not null && states.All(s => s.ReceivedUtc is not null)));
        return new RouteProofState(icao, permitted, exempt, asked is not null, granted, asked?.SourcePage, states);
    }

    public async Task<bool> GrantedAsync(string userId, string icao, CancellationToken ct) => (await StateAsync(userId, icao, ct)).Granted;

    /// <summary>
    /// Takes one file. It is recognised by its fingerprint alone, so the charts can be sent in any order. Only
    /// the receipt is kept. Returns the name of the chart, or null and the reason.
    /// </summary>
    public async Task<(string? DocumentId, string? Error)> SubmitAsync(string userId, string icao, byte[] file, string? fileName, DateTimeOffset now, CancellationToken ct)
    {
        icao = icao.ToUpperInvariant();
        if (!await permissions.HasPermissionAsync(userId, PermissionCodes.CheckAirportRoutes)) return (null, "This account may not open the check of the routes.");
        if (await DocumentsAsync(icao, ct) is not { } asked) return (null, "No chart is asked for at this airport yet.");
        if (!LooksLikePdf(file)) return (null, "This is not a PDF file.");
        var hash = Fingerprint(file);
        if (asked.Documents.FirstOrDefault(d => d.Sha256 == hash) is not { } document)
            return (null, "This file is not one of the charts in force. Send it exactly as downloaded: a file printed, saved again or annotated is no longer the same.");

        var receipt = await db.RouteProofs.FirstOrDefaultAsync(p => p.UserId == userId && p.Icao == icao && p.DocumentId == document.Id, ct);
        if (receipt is null) db.RouteProofs.Add(receipt = new RouteProof { UserId = userId, Icao = icao, DocumentId = document.Id });
        var name = Path.GetFileName(fileName ?? "").Trim();
        (receipt.Sha256, receipt.FileName, receipt.Bytes, receipt.ReceivedUtc) = (hash, name.Length > 120 ? name[..120] : name, file.LongLength, now);
        await db.SaveChangesAsync(ct);
        return (document.Id, null);
    }

    public async Task<int> ForgetAsync(string userId, string icao, CancellationToken ct)
        => await db.RouteProofs.Where(p => p.UserId == userId && p.Icao == icao.ToUpperInvariant()).ExecuteDeleteAsync(ct);
}
