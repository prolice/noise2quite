<?php
// ==========================================
// BACKEND : Modèle de bruit avion
// ==========================================

// --- Petit vecteur 3D ---
class Vec3
{
    public float $x;
    public float $y;
    public float $z;

    public function __construct(float $x, float $y, float $z)
    {
        $this->x = $x;
        $this->y = $y;
        $this->z = $z;
    }

    public static function sub(Vec3 $a, Vec3 $b): Vec3
    {
        return new Vec3($a->x - $b->x, $a->y - $b->y, $a->z - $b->z);
    }

    public static function add(Vec3 $a, Vec3 $b): Vec3
    {
        return new Vec3($a->x + $b->x, $a->y + $b->y, $a->z + $b->z);
    }

    public static function scale(Vec3 $v, float $s): Vec3
    {
        return new Vec3($v->x * $s, $v->y * $s, $v->z * $s);
    }

    public static function dot(Vec3 $a, Vec3 $b): float
    {
        return $a->x * $b->x + $a->y * $b->y + $a->z * $b->z;
    }

    public static function norm(Vec3 $v): float
    {
        return sqrt(self::dot($v, $v));
    }

    public static function normalize(Vec3 $v): Vec3
    {
        $n = self::norm($v);
        if ($n <= 0.0) {
            return new Vec3(0.0, 0.0, 0.0);
        }
        return self::scale($v, 1.0 / $n);
    }
}

// --- Modèle acoustique mono-bande ---
function aircraftDirectivity_dB(float $angleRad, float $Dmax_dB = 6.0): float
{
    if ($angleRad < 0.0) {
        $angleRad = 0.0;
    } elseif ($angleRad > M_PI) {
        $angleRad = M_PI;
    }

    $Afront_dB = 20.0;
    $n_back    = 4.0;

    $cosHalf = cos(0.5 * $angleRad);
    if ($cosHalf < 0.0) {
        $cosHalf = 0.0;
    }
    $shape = pow($cosHalf, $n_back);

    $D_dB = $shape * $Dmax_dB - (1.0 - $shape) * $Afront_dB;

    return $D_dB;
}

function geometricSpreading_dB(float $distance_m): float
{
    $distance_m = max($distance_m, 1.0);
    return 20.0 * log10($distance_m) + 11.0;
}

function atmosphericAbsorption_dB(float $distance_m, float $alpha_dB_per_m): float
{
    return max(0.0, $alpha_dB_per_m * $distance_m);
}

function groundEffect_dB(float $distance_m, float $groundAbsCoeff): float
{
    $groundAbsCoeff = max(0.0, min(1.0, $groundAbsCoeff));
    $Amax   = 3.0 * $groundAbsCoeff;
    $r0     = 200.0;
    $factor = 1.0 - exp(-$distance_m / $r0);
    return max(0.0, $Amax * $factor);
}

function meteoEffect_dB(Vec3 $windVector, Vec3 $propagationDir, float $distance_m): float
{
    $U = Vec3::norm($windVector);
    if ($U <= 0.1) return 0.0;

    $Uref = 10.0;
    $Cmet = 1.0; // dB/km pour U=Uref

    $windDir = Vec3::normalize($windVector);
    $propDir = Vec3::normalize($propagationDir);
    $cosPhi  = Vec3::dot($windDir, $propDir);
    $cosPhi  = max(-1.0, min(1.0, $cosPhi));

    $distance_km = $distance_m / 1000.0;
    $Amet = -$Cmet * $cosPhi * ($U / $Uref) * $distance_km;

    return $Amet;
}

function computeAircraftNoiseAtReceiver(
    Vec3 $aircraftPos,
    Vec3 $aircraftVel,
    Vec3 $receiverPos,
    float $Lw_dB,
    float $alpha_dB_per_m,
    float $groundAbsCoeff,
    Vec3 $windVector,
    float $directivityMax_dB
): float {
    $propagation = Vec3::sub($receiverPos, $aircraftPos);
    $distance    = Vec3::norm($propagation);
    if ($distance <= 0.1) $distance = 0.1;
    $propDir     = Vec3::normalize($propagation);

    $speed = Vec3::norm($aircraftVel);
    if ($speed <= 0.1) {
        $D_dB = 0.0;
    } else {
        $velDir = Vec3::normalize($aircraftVel);
        $backAxis = Vec3::scale($velDir, -1.0);

        $cosPsi = Vec3::dot($backAxis, $propDir);
        $cosPsi = max(-1.0, min(1.0, $cosPsi));
        $psi    = acos($cosPsi);

        $D_dB = aircraftDirectivity_dB($psi, $directivityMax_dB);
    }

    $A_div    = geometricSpreading_dB($distance);
    $A_atm    = atmosphericAbsorption_dB($distance, $alpha_dB_per_m);
    $A_ground = groundEffect_dB($distance, $groundAbsCoeff);
    $A_meteo  = meteoEffect_dB($windVector, $propDir, $distance);

    $totalAtt = $A_div + $A_atm + $A_ground + $A_meteo;

    return $Lw_dB + $D_dB - $totalAtt;
}

/**
 * API interne : calcule un snapshot de bruit virtuel.
 */
function computeVirtualNoiseSnapshot(array $data): array
{
    if (!isset($data['aircraft'], $data['snapshot'], $data['receiver'])) {
        return ['error' => 'Champs aircraft, snapshot et receiver requis.'];
    }

    $aircraft = $data['aircraft'];
    $snapshot = $data['snapshot'];
    $receiver = $data['receiver'];
    $meteo    = $data['meteo'] ?? [];

    $Lw_dB           = isset($aircraft['Lw_dB']) ? (float)$aircraft['Lw_dB'] : 140.0;
    $directivityMax  = isset($aircraft['directivityMax_dB']) ? (float)$aircraft['directivityMax_dB'] : 6.0;
    $alpha_dB_per_km = isset($aircraft['alpha_dB_per_km']) ? (float)$aircraft['alpha_dB_per_km'] : 0.5;
    $alpha_dB_per_m  = $alpha_dB_per_km / 1000.0;
    $groundAbsCoeff  = isset($aircraft['groundAbsCoeff']) ? (float)$aircraft['groundAbsCoeff'] : 0.7;

    $latR     = (float)($receiver['lat'] ?? 0.0);
    $lonR     = (float)($receiver['lon'] ?? 0.0);
    $hR       = (float)($receiver['height_m'] ?? 1.5);
    $latR_rad = deg2rad($latR);
    $lonR_rad = deg2rad($lonR);

    $latA     = (float)($snapshot['lat'] ?? $latR);
    $lonA     = (float)($snapshot['lon'] ?? $lonR);
    $altA     = (float)($snapshot['alt_m'] ?? 0.0);
    $trackDeg = (float)($snapshot['track_deg'] ?? 0.0);
    $v_ms     = (float)($snapshot['ground_speed_ms'] ?? 0.0);

    $latA_rad = deg2rad($latA);
    $lonA_rad = deg2rad($lonA);

    $R_earth = 6371000.0;
    $dxA = ($lonA_rad - $lonR_rad) * cos($latR_rad) * $R_earth;
    $dyA = ($latA_rad - $latR_rad) * $R_earth;
    $dzA = $altA;

    $aircraftPos = new Vec3($dxA, $dyA, $dzA);
    $receiverPos = new Vec3(0.0, 0.0, $hR);

    $trackRad = deg2rad($trackDeg);
    $vx = $v_ms * sin($trackRad);
    $vy = $v_ms * cos($trackRad);
    $vz = 0.0;
    $aircraftVel = new Vec3($vx, $vy, $vz);

    $windSpeed_ms = (float)($meteo['wind_speed_ms'] ?? 0.0);
    $windDir_deg  = (float)($meteo['wind_dir_deg'] ?? 0.0);
    $windTo_deg   = fmod($windDir_deg + 180.0, 360.0);
    $windTo_rad   = deg2rad($windTo_deg);
    $wx = $windSpeed_ms * sin($windTo_rad);
    $wy = $windSpeed_ms * cos($windTo_rad);
    $wz = 0.0;
    $windVec = new Vec3($wx, $wy, $wz);

    $Lp_dB = computeAircraftNoiseAtReceiver(
        $aircraftPos,
        $aircraftVel,
        $receiverPos,
        $Lw_dB,
        $alpha_dB_per_m,
        $groundAbsCoeff,
        $windVec,
        $directivityMax
    );

    $distance = Vec3::norm(Vec3::sub($receiverPos, $aircraftPos));

    return [
        'Lp_dB'         => $Lp_dB,
        'distance_m'    => $distance,
        'aircraftId'    => $aircraft['icao24'] ?? ($aircraft['id'] ?? null),
        'receiverLat'   => $latR,
        'receiverLon'   => $lonR,
        'snapshotLat'   => $latA,
        'snapshotLon'   => $lonA,
        'wind_speed_ms' => $windSpeed_ms,
        'wind_dir_deg'  => $windDir_deg
    ];
}