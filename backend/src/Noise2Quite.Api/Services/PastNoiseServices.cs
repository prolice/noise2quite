using Noise2Quite.Tracks;

namespace Noise2Quite.Api.Services;

public static class PastNoiseServices
{
    /// <summary>
    /// What computes the noise of recorded flights: the same for the site and for Noise2Quite.TrackAgent.
    /// Each adds its own <see cref="PointsDataService"/>, <see cref="NoiseHistoryService"/>,
    /// <see cref="ITrackReader"/> and <see cref="INoiseDayStore"/>.
    /// </summary>
    public static IServiceCollection AddPastNoise(this IServiceCollection services)
    {
        services.AddSingleton<ResourcePathResolver>();
        services.AddSingleton<AirportsDatService>();
        services.AddSingleton<AirportSwitchService>();
        services.AddSingleton<NoiseDataService>();
        services.AddSingleton<AircraftRegistryService>();
        services.AddSingleton<MetarService>();
        services.AddSingleton<VirtualNoiseComputerService>();
        services.AddSingleton<RawPresenceService>();
        services.AddSingleton<IRawPresenceService>(sp => sp.GetRequiredService<RawPresenceService>());
        services.AddSingleton<TrafficKindService>();
        services.AddSingleton<AltitudeService>();
        services.AddSingleton<TrajectoryInterpolationService>();
        services.AddSingleton<AirportGround>();
        services.AddSingleton<TrackHistoryService>();
        services.AddSingleton<PastTrafficService>();
        services.AddSingleton<PastNoiseService>();
        return services;
    }
}
