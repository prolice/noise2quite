namespace Noise2Quite.Acoustics;

/// <summary>
/// Immutable 3-D vector — faithful C# port of the PHP Vec3 class.
/// Uses double precision throughout.
/// </summary>
public readonly struct Vec3
{
    public double X { get; init; }
    public double Y { get; init; }
    public double Z { get; init; }

    public Vec3(double x, double y, double z)
    {
        X = x;
        Y = y;
        Z = z;
    }

    // ── Arithmetic ────────────────────────────────────────────────────────────

    /// <summary>Component-wise subtraction: a − b.</summary>
    public static Vec3 Sub(Vec3 a, Vec3 b)
        => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);

    /// <summary>Component-wise addition: a + b.</summary>
    public static Vec3 Add(Vec3 a, Vec3 b)
        => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);

    /// <summary>Scalar multiplication.</summary>
    public static Vec3 Scale(Vec3 v, double s)
        => new(v.X * s, v.Y * s, v.Z * s);

    // ── Geometry ──────────────────────────────────────────────────────────────

    /// <summary>Dot product.</summary>
    public static double Dot(Vec3 a, Vec3 b)
        => a.X * b.X + a.Y * b.Y + a.Z * b.Z;

    /// <summary>Euclidean norm (length).</summary>
    public static double Norm(Vec3 v)
        => Math.Sqrt(Dot(v, v));

    /// <summary>
    /// Returns the unit vector in the same direction.
    /// Returns the zero vector when the input norm is ≤ 0.
    /// </summary>
    public static Vec3 Normalize(Vec3 v)
    {
        var n = Norm(v);
        return n <= 0.0 ? new Vec3(0, 0, 0) : Scale(v, 1.0 / n);
    }

    public override string ToString() => $"({X:G6}, {Y:G6}, {Z:G6})";
}

