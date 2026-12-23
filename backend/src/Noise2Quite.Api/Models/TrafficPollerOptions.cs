namespace Noise2Quite.Api.Models;
public sealed class TrafficPollerOptions
{
    public const string Section = "TrafficPoller";
    public int PollIntervalSeconds { get; init; } = 15;
    public int DelaySeconds        { get; init; } = 30;

    /// <summary>
    /// How far behind real time the map and the noise are. The only value to use for this delay.
    /// Smoothing moves a position until two later samples are known. Below three polls plus the
    /// age of a fresh position (10 s), the track changes under the aircraft, which jumps.
    /// </summary>
    public TimeSpan DisplayDelay => TimeSpan.FromSeconds(Math.Max(60, DelaySeconds));

    /// <summary>Older traffic is not shown: two polls have failed since the display time.</summary>
    public TimeSpan SnapshotMaxAge => DisplayDelay + 2 * TimeSpan.FromSeconds(Math.Max(15, PollIntervalSeconds));
    public BoundingBoxOptions      BoundingBox      { get; init; } = new();
    public AirportReferenceOptions AirportReference { get; init; } = new();
}
public sealed record AirportReferenceOptions
{
    public double Lat              { get; init; } = 50.4592;
    public double Lon              { get; init; } = 4.4525;
    public double BaseRadiusKm     { get; init; } = 3.0;
    public double MaxRadiusKm      { get; init; } = 5.0;
    public double MinRadiusKm      { get; init; } = 5.0;
    public double NearThresholdKm  { get; init; } = 5.0;
    public double FarThresholdKm   { get; init; } = 30.0;
    /// <summary>Half-angle of the listening cone of the stations that have none of their own.</summary>
    public double ConeHalfAngleDeg { get; init; } = Noise2Quite.Acoustics.ListeningCone.DefaultHalfAngle_deg;
}
public sealed class BoundingBoxOptions
{
    public double CenterLat { get; init; } = 50.4592;
    public double CenterLon { get; init; } = 4.4525;
    public double RadiusKm  { get; init; } = 70.0;
    public (double Lamin, double Lomin, double Lamax, double Lomax) Compute()
    {
        const double kmPerDegLat = 111.32;
        var deltaLat = RadiusKm / kmPerDegLat;
        var deltaLon = RadiusKm / (kmPerDegLat * Math.Cos(CenterLat * Math.PI / 180.0));
        return (
            Math.Round(CenterLat - deltaLat, 6),
            Math.Round(CenterLon - deltaLon, 6),
            Math.Round(CenterLat + deltaLat, 6),
            Math.Round(CenterLon + deltaLon, 6));
    }
}