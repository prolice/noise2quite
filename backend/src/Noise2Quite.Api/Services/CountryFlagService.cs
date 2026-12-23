using System.Collections.Concurrent;
using System.Net.Http.Headers;

namespace Noise2Quite.Api.Services;

/// <summary>
/// Maps OpenSky country names to ISO-3166-1 alpha-2 codes and proxies
/// flag images from flagcdn.com.
///
/// Having this server-side means:
///   • The flag endpoint appears in Swagger with full documentation.
///   • The browser never calls an external CDN directly.
///   • Images are cached in memory after the first fetch.
/// </summary>
public sealed class CountryFlagService
{
    private readonly IHttpClientFactory            _clients;
    private readonly ILogger<CountryFlagService>   _log;

    /// <summary>ISO-2 code (lower) → raw PNG bytes.</summary>
    private readonly ConcurrentDictionary<string, byte[]> _imageCache = new();

    // ── Country name → ISO-3166-1 alpha-2 ────────────────────────────────────
    // Mirrors the frontend country-flag.ts table so both layers stay consistent.
    private static readonly Dictionary<string, string> NameToIso2 =
        new(StringComparer.OrdinalIgnoreCase)
    {
        ["Afghanistan"]             = "AF", ["Albania"]               = "AL",
        ["Algeria"]                 = "DZ", ["Andorra"]               = "AD",
        ["Angola"]                  = "AO", ["Argentina"]             = "AR",
        ["Armenia"]                 = "AM", ["Australia"]             = "AU",
        ["Austria"]                 = "AT", ["Azerbaijan"]            = "AZ",
        ["Bahrain"]                 = "BH", ["Bangladesh"]            = "BD",
        ["Belarus"]                 = "BY", ["Belgium"]               = "BE",
        ["Bolivia"]                 = "BO", ["Bosnia and Herzegovina"] = "BA",
        ["Brazil"]                  = "BR", ["Bulgaria"]              = "BG",
        ["Canada"]                  = "CA", ["Chile"]                 = "CL",
        ["China"]                   = "CN", ["Colombia"]              = "CO",
        ["Croatia"]                 = "HR", ["Cuba"]                  = "CU",
        ["Cyprus"]                  = "CY", ["Czech Republic"]        = "CZ",
        ["Czechia"]                 = "CZ", ["Denmark"]               = "DK",
        ["Ecuador"]                 = "EC", ["Egypt"]                 = "EG",
        ["Estonia"]                 = "EE", ["Ethiopia"]              = "ET",
        ["Finland"]                 = "FI", ["France"]                = "FR",
        ["Georgia"]                 = "GE", ["Germany"]               = "DE",
        ["Ghana"]                   = "GH", ["Greece"]                = "GR",
        ["Hungary"]                 = "HU", ["Iceland"]               = "IS",
        ["India"]                   = "IN", ["Indonesia"]             = "ID",
        ["Iran"]                    = "IR", ["Iraq"]                  = "IQ",
        ["Ireland"]                 = "IE", ["Israel"]                = "IL",
        ["Italy"]                   = "IT", ["Japan"]                 = "JP",
        ["Jordan"]                  = "JO", ["Kazakhstan"]            = "KZ",
        ["Kenya"]                   = "KE", ["Kuwait"]                = "KW",
        ["Latvia"]                  = "LV", ["Lebanon"]               = "LB",
        ["Libya"]                   = "LY", ["Liechtenstein"]         = "LI",
        ["Lithuania"]               = "LT", ["Luxembourg"]            = "LU",
        ["Malaysia"]                = "MY", ["Malta"]                 = "MT",
        ["Mexico"]                  = "MX", ["Moldova"]               = "MD",
        ["Monaco"]                  = "MC", ["Montenegro"]            = "ME",
        ["Morocco"]                 = "MA", ["Netherlands"]           = "NL",
        ["New Zealand"]             = "NZ", ["Nigeria"]               = "NG",
        ["North Macedonia"]         = "MK", ["Norway"]                = "NO",
        ["Oman"]                    = "OM", ["Pakistan"]              = "PK",
        ["Palestine"]               = "PS", ["Panama"]                = "PA",
        ["Peru"]                    = "PE", ["Philippines"]           = "PH",
        ["Poland"]                  = "PL", ["Portugal"]              = "PT",
        ["Qatar"]                   = "QA", ["Romania"]               = "RO",
        ["Russia"]                  = "RU", ["Saudi Arabia"]          = "SA",
        ["Serbia"]                  = "RS", ["Singapore"]             = "SG",
        ["Slovakia"]                = "SK", ["Slovenia"]              = "SI",
        ["Somalia"]                 = "SO", ["South Africa"]          = "ZA",
        ["South Korea"]             = "KR", ["Spain"]                 = "ES",
        ["Sudan"]                   = "SD", ["Sweden"]                = "SE",
        ["Switzerland"]             = "CH", ["Syria"]                 = "SY",
        ["Taiwan"]                  = "TW", ["Thailand"]              = "TH",
        ["Tunisia"]                 = "TN", ["Turkey"]                = "TR",
        ["Türkiye"]                 = "TR", ["Ukraine"]               = "UA",
        ["United Arab Emirates"]    = "AE", ["United Kingdom"]        = "GB",
        ["United States"]           = "US", ["Uruguay"]               = "UY",
        ["Uzbekistan"]              = "UZ", ["Venezuela"]             = "VE",
        ["Vietnam"]                 = "VN", ["Yemen"]                 = "YE",
    };

    public CountryFlagService(IHttpClientFactory clients, ILogger<CountryFlagService> log)
    {
        _clients = clients;
        _log  = log;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /// <summary>
    /// Resolves a country name to its ISO-2 code, or null if unknown.
    /// </summary>
    public string? ResolveIso2(string countryName) =>
        NameToIso2.TryGetValue(countryName, out var iso) ? iso : null;

    /// <summary>
    /// Downloads and caches the flag PNG (20 px wide) for the given country name.
    /// Returns null when the country is unknown or the CDN request fails.
    /// </summary>
    public async Task<byte[]?> GetFlagPngAsync(string countryName, CancellationToken ct = default)
    {
        var iso = ResolveIso2(countryName);
        if (iso is null)
        {
            _log.LogDebug("[CountryFlag] Unknown country '{Country}'.", countryName);
            return null;
        }

        var key = iso.ToLowerInvariant();

        if (_imageCache.TryGetValue(key, out var cached))
        {
            _log.LogDebug("[CountryFlag] Cache hit for {Iso2}.", key);
            return cached;
        }

        var url = $"https://flagcdn.com/w40/{key}.png";

        try
        {
            var bytes = await _clients.CreateClient(nameof(CountryFlagService)).GetByteArrayAsync(url, ct);
            _imageCache[key] = bytes;
            _log.LogInformation("[CountryFlag] Fetched flag for {Iso2} ({Bytes} bytes).", key, bytes.Length);
            return bytes;
        }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "[CountryFlag] Failed to fetch flag for {Iso2}.", key);
            return null;
        }
    }
}

