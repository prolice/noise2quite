using System.Globalization;

namespace Noise2Quite.Acoustics;

/// <summary>Highest A-weighted level of a pass (dB(A)) at the ten distances of the directive.</summary>
public sealed class NoiseCurve
{
    private static readonly double[] LogDistance_m =
        [.. new double[] { 200, 400, 630, 1000, 2000, 4000, 6300, 10000, 16000, 25000 }.Select(ft => Math.Log10(ft * 0.3048))];

    private readonly double[] _levels;

    public NoiseCurve(double[] levels)
        => _levels = levels.Length == LogDistance_m.Length ? levels : throw new ArgumentException("Ten levels expected.", nameof(levels));

    /// <summary>
    /// Level at a distance in the average atmosphere of the directive, linear in the logarithm
    /// of the distance (eq. 2.7.20). The first and last slopes are kept beyond the table.
    /// </summary>
    public double Level_dB(double distance_m)
    {
        var x = Math.Log10(Math.Max(distance_m, 1.0));
        var i = 1;
        while (i < LogDistance_m.Length - 1 && x > LogDistance_m[i]) i++;
        return _levels[i - 1] + (_levels[i] - _levels[i - 1]) * (x - LogDistance_m[i - 1]) / (LogDistance_m[i] - LogDistance_m[i - 1]);
    }

    public static NoiseCurve Blend(NoiseCurve from, NoiseCurve to, double share)
        => new([.. from._levels.Zip(to._levels, (a, b) => a + share * (b - a))]);

    public NoiseCurve Plus(double level_dB) => new([.. _levels.Select(l => l + level_dB)]);

    /// <summary>Mean of the energies.</summary>
    public static NoiseCurve Mean(NoiseCurve a, NoiseCurve b)
        => new([.. a._levels.Zip(b._levels, (x, y) => 10.0 * Math.Log10((Math.Pow(10.0, x / 10.0) + Math.Pow(10.0, y / 10.0)) / 2.0))]);
}

/// <summary>
/// One aircraft of the ANP database, as published in Directive (EU) 2015/996, appendix I: how
/// much thrust it needs, and how loud it is at that thrust and distance. See Anp/README.md.
/// </summary>
public sealed class AnpAircraft
{
    /// <summary>
    /// Thrust of the takeoff roll over the rated one. An assumption: airlines often take off with
    /// less than full thrust, down to 25 % less.
    /// </summary>
    public const double RollThrustShare = 0.9;

    /// <summary>
    /// Least thrust of a climb over the rated climb thrust. An assumption: the deepest climb derate
    /// commonly used is about 20 %. It covers climbs slowed down by an acceleration, which
    /// the track alone shows as a low thrust.
    /// </summary>
    public const double MinClimbShare = 0.8;

    /// <summary>Below this thrust per engine, a piston aircraft: it takes off and climbs without the reductions of the airlines.</summary>
    private const double LightMaxThrust_lb = 1_000;

    private const double SameThrust = 0.95;

    private const double Gravity_mps2 = 9.80665;

    private const double FtPerM = 1 / 0.3048, KnotsPerMps = 1 / 0.514444;

    /// <param name="Power_hp">Propeller aircraft given by their power: power times efficiency. Zero for the others.</param>
    private readonly record struct Rating(double E, double F, double Ga, double Gb, double H, double Power_hp)
    {
        /// <summary>
        /// Corrected net thrust (lb), appendix B, eq. B-1, at 15 °C at sea level. From the power: eq. B-5,
        /// where the pressure cancels out, as the power of a piston engine falls with it.
        /// </summary>
        public double Thrust_lb(double speed_mps, double height_m)
        {
            if (Power_hp > 0) return 326.0 * Power_hp / Math.Max(speed_mps * KnotsPerMps, 1.0);
            var h = Math.Clamp(height_m, 0.0, 3_048.0) * FtPerM;   // the coefficients describe departures up to 10 000 ft
            var density = Math.Pow(1.0 - 2.25577e-5 * Math.Clamp(height_m, 0.0, 11_000.0), 4.25588);
            return E + F * speed_mps * Math.Sqrt(density) * KnotsPerMps + Ga * h + Gb * h * h + H * (15.0 - 0.0019812 * h);
        }
    }

    private sealed record Row(double Power, NoiseCurve Curve);

    private readonly int _engines;
    private readonly double _maxThrust_lb, _landingWeight_lb, _departureWeight_lb;
    private readonly bool _powerIsPercent, _light;
    private readonly Rating _takeoff, _climb;
    private readonly IReadOnlyList<Row> _approachRows, _departureRows;
    private readonly string[] _data;
    private readonly IReadOnlyList<Row> _approach, _departure;

    /// <summary>Name in the ANP database, such as 737800.</summary>
    public string Id { get; }

    /// <summary>What was added to the departure and approach tables (dB). Null for an aircraft of the directive.</summary>
    public (double Departure_dB, double Approach_dB)? Adjustment { get; private init; }

    /// <summary>Which tables are used, for the noise trace.</summary>
    public string Description => Adjustment is not { } a ? Id : string.Create(CultureInfo.InvariantCulture,
        $"{Id} as the closest type ({a.Departure_dB:+0.0;-0.0;0.0} dB leaving, {a.Approach_dB:+0.0;-0.0;0.0} dB arriving)");

    private AnpAircraft(string[] c, IReadOnlyList<Row> approach, IReadOnlyList<Row> departure)
    {
        (_data, _approach, _departure) = (c, approach, departure);
        Id                  = c[1];
        _engines            = int.Parse(c[3], CultureInfo.InvariantCulture);
        _maxThrust_lb       = Number(c[4]);
        _landingWeight_lb   = 0.9 * Number(c[5]);
        _departureWeight_lb = Number(c[6]);
        _powerIsPercent     = c[7] == "%";
        _light              = _maxThrust_lb < LightMaxThrust_lb;
        double Power(int column) => c.Length > column ? Number(c[column]) : 0.0;
        _takeoff            = new(Number(c[8]),  Number(c[9]),  Number(c[10]), Number(c[11]), Number(c[12]), Power(18));
        _climb              = new(Number(c[13]), Number(c[14]), Number(c[15]), Number(c[16]), Number(c[17]), Power(19));
        // Each set is extended by the other one where it has no thrust of its own. Not by a thrust nearly
        // the same: the 172 is 3.5 dB louder leaving at 59.6 % than landing at 58.2 %, and would jump.
        _approachRows  = [.. approach, .. departure.Where(r => r.Power > approach[^1].Power / SameThrust)];
        _departureRows = [.. approach.Where(r => r.Power < departure[0].Power * SameThrust), .. departure];
    }

    // ── Substitution ──────────────────────────────────────────────────────────

    /// <summary>
    /// Tables for an aircraft that has none, made from those of this one: ECAC Doc 29, 5th ed.,
    /// vol. 1, section 6.4.4, method A. The noise is shifted by the difference between the certified
    /// levels (eq. 6-1 and 6-2); weight and thrust are kept.
    /// </summary>
    public AnpAircraft StandingFor(AircraftNoiseReference missing, AircraftNoiseReference own)
    {
        var departure = (missing.TakeOff_EPNdB + missing.Sideline_EPNdB - own.TakeOff_EPNdB - own.Sideline_EPNdB) / 2.0;
        var approach  = missing.Approach_EPNdB - own.Approach_EPNdB;
        static IReadOnlyList<Row> Shift(IReadOnlyList<Row> rows, double by) => [.. rows.Select(r => new Row(r.Power, r.Curve.Plus(by)))];
        return new AnpAircraft(_data, Shift(_approach, approach), Shift(_departure, departure)) { Adjustment = (departure, approach) };
    }

    // ── Thrust ────────────────────────────────────────────────────────────────

    /// <summary>Corrected net thrust per engine (lb) in level flight or descent, near the landing weight.</summary>
    public double ApproachThrust_lb(double speed_mps, double verticalRate_mps, double height_m)
        => Balance_lb(_landingWeight_lb, speed_mps, verticalRate_mps, height_m);

    /// <summary>
    /// Corrected net thrust per engine (lb) of a climb: what the track needs, between
    /// <see cref="MinClimbShare"/> of the climb rating and the takeoff rating. Near the ground it
    /// goes to the one of the roll, so that nothing jumps at lift-off.
    /// </summary>
    /// <param name="acceleration_mps2">
    /// Of the ground speed. When the flaps come in, an aircraft climbs less to gain speed, at the same
    /// thrust: without this it would be taken for a reduction. Not used on arrival, where it was not tried.
    /// </param>
    public double DepartureThrust_lb(double speed_mps, double verticalRate_mps, double height_m, double acceleration_mps2 = 0)
    {
        // A propeller at low speed: no more than its static thrust.
        var most  = _light ? Math.Min(_takeoff.Thrust_lb(speed_mps, height_m), _maxThrust_lb) : _takeoff.Thrust_lb(speed_mps, height_m);
        var least = Math.Min((_light ? 1.0 : MinClimbShare) * _climb.Thrust_lb(speed_mps, height_m), most);
        var climb = Math.Clamp(Balance_lb(_departureWeight_lb, speed_mps, verticalRate_mps + speed_mps * acceleration_mps2 / Gravity_mps2, height_m), least, most);
        var share = Math.Clamp(height_m / AircraftAcousticCalibrator.FullPowerMaxHeight_m, 0.0, 1.0);
        var roll  = (_light ? 1.0 : RollThrustShare) * most;
        return roll + share * (climb - roll);
    }

    /// <summary>Appendix B, eq. B-12 and B-25: thrust that balances drag and weight at a constant speed.</summary>
    private double Balance_lb(double weight_lb, double speed_mps, double verticalRate_mps, double height_m)
        => ThrustEstimate.Share(speed_mps, verticalRate_mps, height_m) / ThrustEstimate.WeightOverThrust * weight_lb / _engines;

    // ── Noise ─────────────────────────────────────────────────────────────────

    public NoiseCurve ApproachNoise(double thrust_lb)  => At(_approachRows,  thrust_lb);
    public NoiseCurve DepartureNoise(double thrust_lb) => At(_departureRows, thrust_lb);

    /// <summary>Linear in thrust (eq. 2.7.19), held at the lowest and highest thrusts of the table.</summary>
    private NoiseCurve At(IReadOnlyList<Row> rows, double thrust_lb)
    {
        var power = _powerIsPercent ? 100.0 * thrust_lb / _maxThrust_lb : thrust_lb;
        if (power <= rows[0].Power)  return rows[0].Curve;
        if (power >= rows[^1].Power) return rows[^1].Curve;
        var i = 1;
        while (power > rows[i].Power) i++;
        return NoiseCurve.Blend(rows[i - 1].Curve, rows[i].Curve,
            (power - rows[i - 1].Power) / (rows[i].Power - rows[i - 1].Power));
    }

    // ── Data ──────────────────────────────────────────────────────────────────

    private static readonly Lazy<Dictionary<string, AnpAircraft>> ByDesignator = new(Load);

    public static IReadOnlyCollection<string> Designators => ByDesignator.Value.Keys;

    /// <summary>The aircraft of an ICAO type designator, such as B738. Null when the directive has none.</summary>
    public static AnpAircraft? Find(string? designator)
        => designator is null ? null : ByDesignator.Value.GetValueOrDefault(designator.Trim());

    /// <summary>Types without tables → the closest type that has some. See Anp/README.md.</summary>
    public static IReadOnlyDictionary<string, string> Substitutes => SubstituteOf.Value;

    private static readonly Lazy<Dictionary<string, string>> SubstituteOf = new(()
        => Read("anp_substitutes.csv").ToDictionary(c => c[0], c => c[1], StringComparer.OrdinalIgnoreCase));

    private static readonly Lazy<Dictionary<string, AnpAircraft>> LightTables = new(()
        => Read("anp_classes.csv").ToDictionary(c => c[0], c => Find(c[1])!.AsClosestType(), StringComparer.OrdinalIgnoreCase));

    /// <summary>
    /// Tables of a light propeller aircraft that has none and no noise certificate in EPNdB: those of its
    /// type in anp_classes.csv, else of its ICAO class (L1P: one piston engine). Null for the other classes.
    /// </summary>
    public static AnpAircraft? ForLight(string? icaoClass, string? designator)
    {
        if (icaoClass is not { Length: 3 } || FallbackNoiseReference.IsVeryLight(designator)) return null;
        if (designator is not null && LightTables.Value.TryGetValue(designator.Trim(), out var tables)) return tables;
        // Seaplanes and amphibians are heard like the others.
        return char.ToUpperInvariant(icaoClass[0]) is 'L' or 'S' or 'A' ? LightTables.Value.GetValueOrDefault("L" + icaoClass[1..]) : null;
    }

    /// <summary>The same tables, said to be borrowed.</summary>
    private AnpAircraft AsClosestType() => new(_data, _approach, _departure) { Adjustment = (0, 0) };

    private static Dictionary<string, AnpAircraft> Load()
    {
        var noise = Read("anp_lamax.csv").ToLookup(c => (Id: c[0], Operation: c[1]),
            c => new Row(Number(c[2]), new NoiseCurve([.. c[3..].Select(Number)])));
        return Read("anp_aircraft.csv").ToDictionary(c => c[0], c => new AnpAircraft(c,
            [.. noise[(c[2], "A")].OrderBy(r => r.Power)], [.. noise[(c[2], "D")].OrderBy(r => r.Power)]), StringComparer.OrdinalIgnoreCase);
    }

    private static IEnumerable<string[]> Read(string file)
    {
        using var stream = typeof(AnpAircraft).Assembly.GetManifestResourceStream(file)
            ?? throw new InvalidOperationException($"{file} is not embedded.");
        using var reader = new StreamReader(stream);
        return [.. reader.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(l => l[0] != '#').Skip(1).Select(l => l.Split(','))];
    }

    private static double Number(string text) => double.Parse(text, CultureInfo.InvariantCulture);
}
