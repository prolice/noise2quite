using System.Globalization;
using Noise2Quite.Acoustics;

namespace Noise2Quite.Api.Models;

/// <summary>Bound from "NoiseArchive". Without either value the noise history stays in memory only.</summary>
public sealed class NoiseArchiveOptions
{
    public const string Section = "NoiseArchive";

    /// <summary>For the Azurite emulator: UseDevelopmentStorage=true.</summary>
    public string ConnectionString { get; init; } = "";

    /// <summary>Table endpoint of a storage account, opened with the managed identity of the application.</summary>
    public string Endpoint { get; init; } = "";

    public bool Enabled => ConnectionString.Length > 0 || Endpoint.Length > 0;
}

/// <summary>
/// Names what a series of levels describes: one place, heard one way, with one model. A point that
/// is moved or listens differently starts a new series, so that no average mixes two places. So does
/// one whose ground becomes known: its distance to the aircraft changes.
/// </summary>
public static class NoiseSeries
{
    /// <summary>To be raised when the model gives other levels for the same flights.</summary>
    private const int ModelVersion = 1;

    public static string Of(string airport, VirtualNoisePoint p, ListeningCone cone)
    {
        // Table Storage refuses these characters in a key.
        var id = string.Concat(p.Id.ToUpperInvariant().Select(c => c is '/' or '\\' or '#' or '?' or '|' || char.IsControl(c) ? '_' : c));
        var ground = p.GroundM is { } m ? string.Create(CultureInfo.InvariantCulture, $"|g{m:0}") : "";
        return string.Create(CultureInfo.InvariantCulture,
            $"{airport}|{id}|{p.Lat:F5}|{p.Lon:F5}|{cone.HalfAngle_deg:0.#}|{cone.Length_km:0.##}|m{ModelVersion}{ground}{p.Settings.Key}");
    }
}

/// <summary>Noise during <see cref="Seconds10"/> seconds.</summary>
public struct NoiseSlot
{
    public const int Seconds10 = 10;

    public double Energy;        // Σ 10^(Lp/10) over the seconds with aircraft
    public float  Lmax_dB;
    public byte   Seconds;       // covered by data; the others are unknown, not silent
    public byte   MaxAircraft;
    public byte   FirstHeard;    // seconds from the start of the slot, when MaxAircraft > 0
    public byte   LastHeard;
}

/// <summary>The slots of one UTC hour of one series.</summary>
public sealed record NoiseHour(string Series, DateTime StartUtc, NoiseSlot[] Slots)
{
    public const int SlotCount = 3600 / NoiseSlot.Seconds10;

    /// <summary>For each slot, whichever side covers more seconds.</summary>
    public NoiseHour MergedWith(NoiseHour? other)
        => other is null ? this
         : this with { Slots = Slots.Zip(other.Slots, (a, b) => b.Seconds > a.Seconds ? b : a).ToArray() };

    public NoiseHourTotal Total => new(StartUtc, Slots.Sum(s => s.Energy), Slots.Sum(s => s.Seconds));
}

public readonly record struct NoiseHourTotal(DateTime StartUtc, double Energy, int Seconds);

/// <summary>One aircraft heard at one point, from the first second to the last.</summary>
/// <param name="Lmax_dB">Loudest second.</param>
/// <param name="Sel_dB">Level of one second that carries the energy of the whole pass.</param>
/// <param name="Distance_m">Distance of the aircraft at its loudest.</param>
public sealed record NoisePass(
    string Icao24, string? Callsign, DateTime StartUtc, DateTime LoudestUtc,
    double Lmax_dB, double Sel_dB, double Distance_m, int DurationSeconds);

/// <summary>Response DTO for GET /api/points/{id}/indicators.</summary>
/// <param name="Lden_dB">Null until day, evening and night have each been recorded, or when no aircraft was heard.</param>
/// <param name="Zone">Zone of the Walloon noise exposure plan with this Lden, null at other airports.</param>
/// <param name="DaysRecorded">Time covered by data in the last 365 days.</param>
/// <param name="Partial">Too little of the year is recorded to stand for it.</param>
/// <param name="Durable">False when a restart of the server erases the history.</param>
/// <param name="Passes">The latest of the last 24 hours, newest first.</param>
/// <param name="PassCount">All those of the last 24 hours.</param>
public sealed record NoiseIndicators(
    string PointId, double? Lden_dB, string? Zone,
    NoisePeriodLevel Day, NoisePeriodLevel Evening, NoisePeriodLevel Night,
    double DaysRecorded, bool Partial, bool Durable,
    int PassCount, IReadOnlyList<NoisePass> Passes);

/// <param name="Leq_dB">Energy mean over the recorded time, silence included. Null when no aircraft was heard.</param>
public sealed record NoisePeriodLevel(double? Leq_dB, double HoursRecorded);
