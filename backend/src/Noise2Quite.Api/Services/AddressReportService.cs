using System.Diagnostics;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Models;
using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

/// <summary>The free report of an address. It is open to everybody and costs processor time, which the small server has little of.</summary>
public sealed class AddressReportOptions
{
    public const string Section = "AddressReport";
    /// <summary>Time spent on these reports in one UTC day, all visitors together. Beyond it no new address is computed until the next day.</summary>
    public double MinutesPerDay { get; init; } = 15;
    /// <summary>Aircraft are recorded up to 30 km from the airport, and an address hears up to 5 km away: further, some would be missing.</summary>
    public double MaxKm { get; init; } = new TrackArea().RadiusKm - 5;
}

/// <summary>What was spent today. One for the whole server.</summary>
public sealed class AddressReportBudget(IOptions<AddressReportOptions> options, TimeProvider? time = null)
{
    private readonly Lock _gate = new();
    private DateOnly _day;
    private TimeSpan _spent;

    private void Today()
    {
        var day = DateOnly.FromDateTime((time ?? TimeProvider.System).GetUtcNow().UtcDateTime);
        if (day != _day) (_day, _spent) = (day, TimeSpan.Zero);
    }

    public bool Left { get { lock (_gate) { Today(); return _spent.TotalMinutes < options.Value.MinutesPerDay; } } }
    public void Spend(TimeSpan time) { lock (_gate) { Today(); _spent += time; } }
}

/// <param name="Night">Of them, between 23:00 and 07:00 at the airport.</param>
/// <param name="LowestM">Height above the place of the lowest one.</param>
/// <param name="MinDeg">What overhead means: at least this high above the horizon, and no higher than <paramref name="MaxHeightM"/>.</param>
public sealed record OverheadCount(int Total, int Night, double? LowestM, double MinDeg, double MaxHeightM);

/// <summary>The last recorded day at an address. The place itself is not repeated: the browser knows it.</summary>
public sealed record AddressReport(string Airport, string Timezone, DateOnly Date, double ConeHalfAngleDeg, double ConeLengthKm, OverheadCount Overhead, StationNoise Noise);

/// <summary>What an address heard of the last recorded day, with the computation of the stations. Nothing of it is written anywhere.</summary>
public sealed class AddressReportService(
    PastNoiseService noise, PlaceService places, PointsDataService points, GroundElevationService ground, TrackHistoryService history,
    SettingStore settings, AddressReportBudget budget)
{
    /// <summary>The last day at the airport that is saved whole, as far back as a visitor may go. Null when there is none yet.</summary>
    public async Task<DateOnly?> LastDayAsync(ActiveAirport airport, CancellationToken ct)
    {
        var (today, back) = (TrackHistoryService.DateAt(airport, history.Now), await history.DaysBackAsync(airport, signedIn: false, ct));
        for (var i = 1; i <= back; i++)
            if (await history.IsSavedAsync(airport, today.AddDays(-i), ct)) return today.AddDays(-i);
        return null;
    }

    public async Task<AddressReport> OfAsync(ActiveAirport airport, double lat, double lon, DateOnly date, CancellationToken ct)
    {
        var place   = new VirtualNoisePoint("address", "address", lat, lon, Enabled: true) { GroundM = await ground.AtAsync(lat, lon, ct) };
        var watch   = Stopwatch.StartNew();
        try
        {
            var with    = await settings.GetAsync<PlaceSettings>(ct);
            var heard   = await noise.PlaceDayAsync(airport, place, date, ct);
            var flights = (await places.DayAsync(airport, lat, lon, date, ct)).Flights.Where(f => with.Overhead(f.Near)).ToList();
            var zone    = TimeZoneInfo.FindSystemTimeZoneById(airport.Timezone);
            var night   = flights.Count(f => TimeZoneInfo.ConvertTimeFromUtc(f.Near.Utc, zone).Hour is >= 23 or < 7);
            var cone    = points.ConeOf(place);
            return new AddressReport(airport.Icao, airport.Timezone, date, cone.HalfAngle_deg, Math.Round(cone.Length_km, 1),
                new OverheadCount(flights.Count, night, flights.Count > 0 ? Math.Round(flights.Min(f => f.Near.Height_m)) : null, with.OverheadDeg, Math.Round(with.OverheadMaxHeightM)), heard);
        }
        finally { budget.Spend(watch.Elapsed); }
    }
}
