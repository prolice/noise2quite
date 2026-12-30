namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// One day at the airport for the noise forecast: what happened, from which the next days are forecast, and what was
/// forecast for it. The two are written at different moments, so each one can be missing.
/// </summary>
public sealed class ForecastDay
{
    public long    Id       { get; set; }
    public string  Airport  { get; set; } = string.Empty;
    /// <summary>Day at the airport, yyyy-MM-dd.</summary>
    public string  Date     { get; set; } = string.Empty;
    /// <summary>JSON of <c>DayTraffic</c>. Null until the day is saved.</summary>
    public string? Observed { get; set; }
    /// <summary>Mark of the stations it was read for: another one means that a station was moved, added or removed; empty, that one was missing.</summary>
    public string  Stations { get; set; } = string.Empty;
    /// <summary>JSON of <c>DayForecast</c>: the last one made before the day began. It never changes after that.</summary>
    public string? Forecast { get; set; }
}
