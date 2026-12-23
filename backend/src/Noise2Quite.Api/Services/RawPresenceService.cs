using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Services;

// ─── Interface (enables unit-testing without the real service) ────────────────

/// <summary>
/// The subset of <see cref="RawPresenceService"/> consumed by
/// <see cref="SmoothedTrafficSamplerService"/>.  Extracted as an interface so
/// the sampler can be unit-tested with a simple fake.
/// </summary>
public interface IRawPresenceService
{
    /// <summary>
    /// Returns <c>true</c> when <paramref name="icao24"/> was present in
    /// the most recent raw traffic poll.
    /// </summary>
    bool IsPresent(string icao24);

    /// <summary>
    /// Immutable snapshot of all ICAO24s from the last raw poll.
    /// </summary>
    IReadOnlySet<string> CurrentPresence { get; }

    /// <summary>
    /// <c>true</c> once <see cref="RawPresenceService.UpdatePresence"/> has
    /// been called at least once.  Before the first poll completes the sampler
    /// must treat the service as not-yet-warm and pass all aircraft through.
    /// </summary>
    bool IsWarmedUp { get; }

    /// <summary>
    /// Returns the most-recently-seen callsign for <paramref name="icao24"/>,
    /// or <c>null</c> when the callsign is unknown or has never been set.
    /// </summary>
    string? GetCallsign(string icao24);

    /// <summary>Last ADS-B emitter category received for <paramref name="icao24"/>, or <c>null</c>.</summary>
    string? GetCategory(string icao24);
}

/// <summary>
/// Thread-safe registry of ICAO24 addresses that appeared in the most recent
/// raw OpenSky poll.
///
/// <para>
/// <b>Presence policy</b><br/>
/// Strict — no grace TTL.  An aircraft is considered absent the moment it
/// disappears from the raw feed.  The sampler must call
/// <see cref="IsPresent"/> before including any aircraft in a smoothed
/// traffic snapshot so that "ghost" aircraft (tracked only via cached
/// smooth points, but no longer airborne in the raw feed) are never served.
/// </para>
///
/// <para>
/// <b>Thread-safety</b><br/>
/// <see cref="UpdatePresence"/> replaces the entire set atomically using
/// <c>Interlocked.Exchange</c> on an immutable frozen <see cref="HashSet{T}"/>.
/// Readers (<see cref="IsPresent"/>, <see cref="CurrentPresence"/>) take a
/// single volatile read — no locking required.
/// </para>
/// </summary>
public sealed class RawPresenceService : IRawPresenceService
{
    // Replaced atomically on every poll; readers see a consistent snapshot.
    private volatile IReadOnlySet<string> _current =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    // Last-known callsigns — persisted across polls so they survive short gaps.
    // Concurrent reads are safe; only ever mutated inside UpdatePresence under no
    // lock needed because it is replaced atomically as a whole dictionary.
    private volatile IReadOnlyDictionary<string, string> _callsigns =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    private volatile IReadOnlyDictionary<string, string> _categories =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    // Set to true after the first successful UpdatePresence call.
    private volatile bool _isWarmedUp;

    private readonly ILogger<RawPresenceService> _log;

    public RawPresenceService(ILogger<RawPresenceService> log)
    {
        _log = log;
    }

    // ─── Read ─────────────────────────────────────────────────────────────────

    /// <inheritdoc/>
    public bool IsPresent(string icao24)
        => _current.Contains(icao24);

    /// <inheritdoc/>
    public IReadOnlySet<string> CurrentPresence => _current;

    /// <inheritdoc/>
    public bool IsWarmedUp => _isWarmedUp;

    /// <inheritdoc/>
    public string? GetCallsign(string icao24)
    {
        var key = icao24.Trim().ToLowerInvariant();
        return _callsigns.TryGetValue(key, out var cs) ? cs : null;
    }

    /// <inheritdoc/>
    public string? GetCategory(string icao24) => _categories.GetValueOrDefault(icao24.Trim());

    // ─── Write ────────────────────────────────────────────────────────────────

    /// <summary>
    /// Replaces the current presence set with the ICAO24s from the latest
    /// raw traffic snapshot.  Also updates the callsign cache for any aircraft
    /// whose callsign is non-null in <paramref name="aircraft"/>.
    /// Called by <see cref="TrafficPollerService"/> after every successful poll.
    /// </summary>
    public void UpdatePresence(IEnumerable<AircraftState> aircraft)
    {
        var list = aircraft as IReadOnlyList<AircraftState> ?? aircraft.ToList();

        var set = new HashSet<string>(
            list.Select(a => a.Icao24.Trim().ToLowerInvariant()),
            StringComparer.OrdinalIgnoreCase);

        // Merge callsigns: start from current dict, then apply updates.
        // Non-null callsigns always win; we keep existing value when new is null.
        var merged = new Dictionary<string, string>(_callsigns, StringComparer.OrdinalIgnoreCase);
        foreach (var a in list)
        {
            var key = a.Icao24.Trim().ToLowerInvariant();
            if (!string.IsNullOrWhiteSpace(a.Callsign))
                merged[key] = a.Callsign.Trim();
        }
        // Prune aircraft no longer seen (optional; keeps dict small over time).
        foreach (var key in merged.Keys.Where(k => !set.Contains(k)).ToList())
            merged.Remove(key);

        // Same rule as for the callsigns: the last known one, while the aircraft is there.
        var categories = _categories.Where(c => set.Contains(c.Key))
            .ToDictionary(c => c.Key, c => c.Value, StringComparer.OrdinalIgnoreCase);
        foreach (var a in list)
            if (a.Category is not null) categories[a.Icao24.Trim()] = a.Category;

        var previous    = _current;
        _current        = set;
        _callsigns      = merged;
        _categories     = categories;
        _isWarmedUp     = true;

        var added   = set.Count(i => !previous.Contains(i));
        var removed = previous.Count(i => !set.Contains(i));

        _log.LogDebug(
            "[RawPresence] Updated: {Total} aircraft present " +
            "(+{Added} added, -{Removed} removed).",
            set.Count, added, removed);
    }
}




