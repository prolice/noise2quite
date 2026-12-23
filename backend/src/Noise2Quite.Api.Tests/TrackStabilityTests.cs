using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Noise2Quite.Api.Common;
using Noise2Quite.Api.Models;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Tests;

/// <summary>A new poll must not move the part of the track where the aircraft is shown: it would jump.</summary>
public class TrackStabilityTests(ApiFactory api) : IClassFixture<ApiFactory>
{
    private static readonly DateTime T0 = new(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
    private const int PositionAge = 10;    // OpenSky, median
    private const int ReadDelay   = 2;     // until the browser has the new track

    [Fact]
    public void WithTheConfiguredDelay_AnAircraftInATurnDoesNotJump()
    {
        var options = api.Services.GetRequiredService<IOptions<TrafficPollerOptions>>().Value;
        LargestJump(options.PollIntervalSeconds, (int)options.DisplayDelay.TotalSeconds).Should().BeLessThan(20);
    }

    [Fact]
    public void WithOneMinute_ItWould() => LargestJump(30, 60).Should().BeGreaterThan(40);

    /// <summary>Metres between the old and the new track at the time shown, for a 90° turn at 3°/s and 100 m/s,
    /// with samples 100 m too far north then too far south (OpenSky rounds the time to the second).</summary>
    private static double LargestJump(int poll, int delay)
    {
        var path = new List<(double Lat, double Lon, double Heading)>();
        for (double t = 0, north = 0, east = 0, heading = 0; t <= 600; t++)
        {
            path.Add((50.45 + north / 111_195, 4.45 + east / (111_195 * Math.Cos(50.45 * Math.PI / 180)), heading));
            north += 100 * Math.Cos(heading * Math.PI / 180);
            east  += 100 * Math.Sin(heading * Math.PI / 180);
            if (t >= 300 && heading < 90) heading += 3;
        }

        var largest = 0.0;
        for (var phase = 0; phase < poll; phase += 3)
        {
            var samples = new List<TrajectoryPoint>();
            Dictionary<DateTime, InterpolatedPoint> old = [];
            for (var t = phase; t < path.Count; t += poll)
            {
                samples.Add(new TrajectoryPoint(T0.AddSeconds(t),
                    path[t].Lat + (samples.Count % 2 == 0 ? 100 : -100) / 111_195.0, path[t].Lon, 900, 100, path[t].Heading, false, false, 0));
                var now   = T0.AddSeconds(t + PositionAge);
                var track = new TrajectoryInterpolationService()
                    .Interpolate(new PathSmootherService().Smooth(samples), T0, now, TimeSpan.FromSeconds(1), PositionTier.SmoothedInterpolated)
                    .ToDictionary(p => p.TimestampUtc);
                var shown = now.AddSeconds(ReadDelay - delay);
                if (old.TryGetValue(shown, out var a) && track.TryGetValue(shown, out var b))
                    largest = Math.Max(largest, Geo.HaversineM(a.Lat, a.Lon, b.Lat, b.Lon));
                old = track;
            }
        }
        return largest;
    }
}
