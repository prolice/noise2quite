using System.Globalization;
using Noise2Quite.Acoustics;
using Noise2Quite.Api.Services;

namespace Noise2Quite.Api.Models;

/// <summary>
/// How a station measures, beside its listening cone. The default values are those of every station
/// before they could be changed: with them, the levels and the names of the series stay the same.
/// </summary>
/// <param name="MicHeightM">Height of the microphone above the ground (m).</param>
/// <param name="SoftGroundPercent">Share of soft ground around the station. 100: the lateral attenuation of ECAC Doc 29, made for grass. 0: none, as over water or concrete.</param>
/// <param name="CorrectionDb">Added to the level of every aircraft, to follow a real microphone at the same place.</param>
/// <param name="PassLevelDb">An aircraft that stays below it is in the averages, but is not counted as a pass.</param>
/// <param name="PassSeconds">An aircraft heard for less time is not counted as a pass either.</param>
/// <param name="SoftGroundLandingPercent">Share of soft ground for the aircraft that do not climb. Null: the same as for the others.</param>
/// <param name="Zone">
/// Where the station is from the runways, as an administrator chose it: one of <see cref="Zones"/>. Null: worked out from
/// the runways by the page. It only says which settings to suggest and never changes a level.
/// </param>
public sealed record StationSettings(
    double MicHeightM = VirtualNoiseComputerService.ReceiverHeight_m, double SoftGroundPercent = 100, double CorrectionDb = 0,
    double PassLevelDb = NoisePassTracker.MinLmax_dB, int PassSeconds = 1, double? SoftGroundLandingPercent = null, string? Zone = null)
{
    /// <summary>Same names as ZONES of station-zone.ts.</summary>
    public static readonly string[] Zones = ["BesideRunway", "NearAxis", "Far", "Custom"];

    public static readonly StationSettings Default = new();

    /// <summary>Why it is refused, null when it is fine.</summary>
    public string? Error()
        => MicHeightM is not (>= 1.2 and <= 30)       ? "The microphone must be between 1.2 and 30 m above the ground."
         : SoftGroundPercent is not (>= 0 and <= 100) ? "The share of soft ground must be between 0 and 100 %."
         : CorrectionDb is not (>= -10 and <= 10)     ? "The correction must be between -10 and 10 dB."
         : PassLevelDb is not (>= 35 and <= 80)       ? "The level of a pass must be between 35 and 80 dB(A)."
         : PassSeconds is not (>= 1 and <= 60)        ? "The shortest pass must last between 1 and 60 seconds."
         : SoftGroundLandingPercent is not (null or >= 0 and <= 100) ? "The share of soft ground for landings must be between 0 and 100 %."
         : Zone is not null && !Zones.Contains(Zone)  ? "This zone does not exist."
         : null;

    /// <summary>
    /// Share of the lateral attenuation for an aircraft, from 0 to 1. It goes from one share to the other as the
    /// aircraft starts to climb, like its noise. An unknown vertical rate, or a takeoff roll, is not a landing.
    /// </summary>
    public double SoftGroundFor(double? verticalRate_mps, bool takeoffRoll)
    {
        if (SoftGroundLandingPercent is not { } landing || takeoffRoll || verticalRate_mps is not { } rate) return SoftGroundPercent / 100;
        return (landing + (SoftGroundPercent - landing) * AircraftAcousticCalibrator.ClimbShare(rate)) / 100;
    }

    /// <summary>For the name of a series: empty by default.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string Key => this with { Zone = null } == Default ? "" : string.Create(CultureInfo.InvariantCulture,
        $"|h{MicHeightM:0.##}s{SoftGroundPercent:0.#}c{CorrectionDb:0.##}p{PassLevelDb:0.#}t{PassSeconds}{(SoftGroundLandingPercent is { } l ? $"l{l.ToString("0.#", CultureInfo.InvariantCulture)}" : "")}");
}

/// <summary>What an administrator changes at several stations at once. An angle or a length of 0 is the default one.</summary>
/// <param name="ZoneOf">The only station that takes the zone of the settings: a zone belongs to one place. The others keep theirs.</param>
public sealed record StationsChange(IReadOnlyList<string>? PointIds, double ConeHalfAngleDeg, double InfluenceRadiusKm, StationSettings? Settings, string? ZoneOf = null);

/// <param name="Owner">User name.</param>
public sealed record PrivateStation(VirtualNoisePoint Point, string Owner);

/// <param name="Id">Of the public station. The present one without it.</param>
public sealed record StationPublication(string? Id, string? Name);

/// <summary>A day that is over, at one station, with other settings.</summary>
public sealed record StationTrialAsk(string? PointId, DateOnly Date, double ConeHalfAngleDeg, double InfluenceRadiusKm, StationSettings? Settings);

/// <param name="Now">With the present settings.</param>
/// <param name="Tried">With those asked. Nothing is saved.</param>
public sealed record StationTrial(string PointId, DateOnly Date, NoiseIndicators Now, NoiseIndicators Tried);
