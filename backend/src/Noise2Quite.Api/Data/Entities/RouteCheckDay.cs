namespace Noise2Quite.Api.Data.Entities;

/// <summary>
/// One day at the airport, each departure and arrival judged against the published routes, as the daily check found it.
/// Kept as it was computed: a later change of the routes or of the corridor does not rewrite the past, unless an administrator asks.
/// </summary>
public sealed class RouteCheckDay
{
    public long   Id      { get; set; }
    public string Airport { get; set; } = string.Empty;
    /// <summary>Day at the airport, yyyy-MM-dd.</summary>
    public string Date    { get; set; } = string.Empty;
    /// <summary>Unix seconds.</summary>
    public long   ComputedAtUtc { get; set; }
    /// <summary>"daily check", or the administrator who asked.</summary>
    public string By      { get; set; } = string.Empty;
    /// <summary>Of the routes and of the corridor it was computed with: another one means that today's rules differ.</summary>
    public string Fingerprint { get; set; } = string.Empty;
    public int    Millis  { get; set; }
    public int    Flights { get; set; }
    public int    Followed { get; set; }
    public int    Deviated { get; set; }
    public int    NotAssessable { get; set; }
    public int    NoRoute { get; set; }
    public int    Overflights { get; set; }
    public int    Local   { get; set; }
    /// <summary>Departures and arrivals left out because the aircraft is under 10 t. Null: judged before this rule, with the others.</summary>
    public int?   Light   { get; set; }
    public int    DepartureRoutes { get; set; }
    public int    ApproachRoutes  { get; set; }
    /// <summary>The corridor it was computed with, as JSON.</summary>
    public string Settings { get; set; } = string.Empty;
    /// <summary>Compressed JSON: the flights as the site receives them, without their positions.</summary>
    public byte[] Detail  { get; set; } = [];
}
