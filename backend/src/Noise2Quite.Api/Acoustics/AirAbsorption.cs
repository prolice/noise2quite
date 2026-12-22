namespace Noise2Quite.Acoustics;

/// <summary>
/// Sound absorbed by the air, for given weather: ECAC Doc 29, 4th ed., vol. 2, appendix D.
/// The air absorbs high frequencies far more than low ones, so the loss is computed per
/// one-third octave band on a reference aircraft spectrum, then A-weighted and summed.
/// It therefore grows more slowly with distance than a fixed number of dB per km.
/// </summary>
public sealed class AirAbsorption
{
    /// <summary>Centre frequencies: 50 Hz to 10 kHz.</summary>
    private static readonly double[] Frequencies_Hz =
        [.. Enumerable.Range(-13, 24).Select(i => 1000.0 * Math.Pow(10.0, i / 10.0))];

    /// <summary>
    /// Doc 29 table D-2, class 103 (departure, two high-bypass turbofans), at 305 m, in dB.
    /// Used for every aircraft: the approach class gives the same losses within 0.3 dB
    /// (table D-4), but propeller aircraft and helicopters are not described by it.
    /// </summary>
    private static readonly double[] Spectrum_dB =
        [56.7, 66.1, 70.1, 72.8, 76.6, 73.0, 74.5, 77.0, 75.3, 72.2, 72.2, 71.2,
         70.2, 70.0, 69.6, 71.1, 70.6, 67.1, 63.4, 63.5, 58.2, 51.5, 42.3, 37.7];
    private const double SpectrumDistance_m = 305.0;

    /// <summary>Doc 29 table D-1, in dB per 100 m: the atmosphere of the published spectra.</summary>
    private static readonly double[] Air1845_dB =
        [0.033, 0.033, 0.033, 0.066, 0.066, 0.098, 0.131, 0.131, 0.197, 0.230, 0.295, 0.361,
         0.459, 0.590, 0.754, 0.983, 1.311, 1.705, 2.295, 3.115, 3.607, 5.246, 7.213, 9.836];

    /// <summary>A-weighted energy of each band at the source, for a total of 1.</summary>
    private static readonly double[] SourceEnergy = BuildSourceEnergy();

    /// <summary>Average atmosphere of Doc 29, used when the weather is unknown.</summary>
    public static readonly AirAbsorption Standard = new([.. Air1845_dB.Select(a => a / 100.0)]);

    /// <summary>Atmosphere of the certified levels: ICAO Annex 16, 25 °C and 70 % humidity.</summary>
    public static readonly AirAbsorption Certification = For(25.0, 70.0);

    private readonly double[] _dBPerMetre;

    private AirAbsorption(double[] dBPerMetre) => _dBPerMetre = dBPerMetre;

    /// <summary>Absorption for a temperature, a relative humidity and a pressure (ISO 9613-1).</summary>
    public static AirAbsorption For(double temperature_C, double humidity_pct, double pressure_hPa = 1013.25)
        => new([.. Frequencies_Hz.Select(f => Coefficient_dBPerMetre(f, temperature_C, humidity_pct, pressure_hPa))]);

    /// <summary>A-weighted level lost over a distance (dB), not counting the spreading of the sound.</summary>
    public double Loss_dB(double distance_m)
    {
        var energy = 0.0;
        for (var i = 0; i < SourceEnergy.Length; i++)
            energy += SourceEnergy[i] * Math.Pow(10.0, -_dBPerMetre[i] * distance_m / 10.0);
        return -10.0 * Math.Log10(Math.Max(energy, double.Epsilon));
    }

    /// <summary>ISO 9613-1:1993, equations 3 to 5 and B.1 to B.3.</summary>
    public static double Coefficient_dBPerMetre(double frequency_Hz, double temperature_C, double humidity_pct, double pressure_hPa)
    {
        const double referencePressure_hPa = 1013.25, reference_K = 293.15, triplePoint_K = 273.16;
        var kelvin   = temperature_C + 273.15;
        var t        = kelvin / reference_K;
        var pressure = pressure_hPa / referencePressure_hPa;
        var f2       = frequency_Hz * frequency_Hz;

        var saturation = Math.Pow(10.0, -6.8346 * Math.Pow(triplePoint_K / kelvin, 1.261) + 4.6151);
        var vapour     = humidity_pct * saturation / pressure;   // molar concentration, %
        var oxygen     = pressure * (24.0 + 4.04e4 * vapour * (0.02 + vapour) / (0.391 + vapour));
        var nitrogen   = pressure / Math.Sqrt(t)
                       * (9.0 + 280.0 * vapour * Math.Exp(-4.170 * (Math.Pow(t, -1.0 / 3.0) - 1.0)));

        return 8.686 * f2 * (
            1.84e-11 / pressure * Math.Sqrt(t)
            + Math.Pow(t, -2.5) * (
                0.01275 * Math.Exp(-2239.1 / kelvin) / (oxygen   + f2 / oxygen)
              + 0.1068  * Math.Exp(-3352.0 / kelvin) / (nitrogen + f2 / nitrogen)));
    }

    private static double[] BuildSourceEnergy()
    {
        var energy = Frequencies_Hz
            .Select((f, i) => Math.Pow(10.0, (Spectrum_dB[i] + Air1845_dB[i] / 100.0 * SpectrumDistance_m + AWeighting_dB(f)) / 10.0))
            .ToArray();
        var total = energy.Sum();
        return [.. energy.Select(e => e / total)];
    }

    /// <summary>A-weighting (IEC 61672-1).</summary>
    private static double AWeighting_dB(double f)
    {
        var f2 = f * f;
        return 2.0 + 20.0 * Math.Log10(
            148693636.0 * f2 * f2   // 12194²
            / ((f2 + 424.36) * Math.Sqrt((f2 + 11599.29) * (f2 + 544496.41)) * (f2 + 148693636.0)));
    }
}
