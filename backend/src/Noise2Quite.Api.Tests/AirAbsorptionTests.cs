using Noise2Quite.Acoustics;
using Noise2Quite.Api.Models;

namespace Noise2Quite.Api.Tests;

/// <summary>Checked against the worked example of ECAC Doc 29, 4th ed., vol. 2, appendix D.</summary>
public class AirAbsorptionTests
{
    [Theory]
    // Table D-3, SAE-ARP-5534 column: 10 °C, 80 %, in dB per 100 m.
    [InlineData(100,  0.026)]
    [InlineData(250,  0.104)]
    [InlineData(500,  0.201)]
    [InlineData(1000, 0.364)]
    [InlineData(2000, 0.893)]
    [InlineData(4000, 2.922)]
    public void Coefficient_MatchesDoc29(double nominal, double expected)
    {
        var frequency = 1000.0 * Math.Pow(10.0, Math.Round(10.0 * Math.Log10(nominal / 1000.0)) / 10.0);
        var actual    = 100.0 * AirAbsorption.Coefficient_dBPerMetre(frequency, 10, 80, 1013.25);
        Assert.InRange(actual, expected * 0.97 - 0.0005, expected * 1.03 + 0.0005);
    }

    [Theory]
    // Table D-4, DEP_103: level at each distance (ft), in the average atmosphere, then at 10 °C and 80 %.
    [InlineData(400,   90.3, 90.6)]
    [InlineData(1000,  80.6, 81.3)]
    [InlineData(4000,  63.6, 65.4)]
    [InlineData(10000, 50.7, 53.2)]
    [InlineData(25000, 35.3, 38.9)]
    public void Loss_MatchesDoc29(double feet, double average, double cool)
    {
        const double at1000ft = 80.6;
        double Level(AirAbsorption air)
            => at1000ft + AirAbsorption.Standard.Loss_dB(305) - 20 * Math.Log10(feet / 1000) - air.Loss_dB(feet * 0.305);

        Assert.Equal(average, Level(AirAbsorption.Standard),   0.15);
        Assert.Equal(cool,    Level(AirAbsorption.For(10, 80)), 0.15);
    }

    [Fact]
    public void Metar_GivesTheHumidity()
    {
        var meteo = new MetarObservation { Temp = 6, Dewp = 4, Altim = 1020 }.ToMeteo();
        Assert.Equal(87, meteo.RelativeHumidity_pct!.Value, 0.5);
        Assert.Equal(AirAbsorption.For(6, meteo.RelativeHumidity_pct.Value, 1020).Loss_dB(3000), meteo.Air.Loss_dB(3000), 6);
    }

    [Fact]
    public void MissingWeather_UsesTheAverageAtmosphere()
    {
        Assert.Same(AirAbsorption.Standard, new Meteo().Air);
        Assert.Same(AirAbsorption.Standard, new MetarObservation { Temp = 6 }.ToMeteo().Air);
    }
}
