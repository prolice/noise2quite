/**
 * Polar noise footprint profile DTO.
 *
 * Mirrors the C# FootprintProfileDto.  Describes, for each azimuth angle,
 * the ground distance at which SPL crosses each threshold (40/50/60/70 dB).
 *
 * **Coordinate frame: BODY FRAME (rear-biased)**
 * - Azimuth 0° = aircraft nose (forward).
 * - Azimuth 180° = aircraft tail (rear, strongest noise lobe).
 *
 * The frontend must rotate the polygon by the aircraft heading so that
 * the rear lobe appears behind the direction of travel.
 */
export interface FootprintProfileDto {
  /** Angular resolution in degrees (e.g. 2). */
  azimuthStepDeg: number;
  /** SPL thresholds in ascending order, e.g. [40, 50, 60, 70]. */
  thresholdsDb: number[];
  /**
   * radiiMetersByThresh[tIdx][azIdx] = ground distance (m) for threshold tIdx at azimuth azIdx.
   * radiiMetersByThresh[0] = r40 (largest), radiiMetersByThresh[3] = r70 (smallest).
   * Azimuth is in BODY FRAME: index 0 = nose (0°), index 90 = right (180°/step), etc.
   */
  radiiMetersByThresh: number[][];
  /** Altitude at compute time (rounded to nearest 1000 ft bucket). */
  profileAltitudeFt: number;
  /** UTC timestamp of the computation. */
  computedAtUtc: string;
  /** Opaque cache key (use to detect whether a new fetch is needed). */
  cacheKey: string;

  // ── Debug / orientation fields ──────────────────────────────────────────────

  /**
   * Coordinate frame: "body-frame rear-biased".
   * Azimuth 0° = nose, 180° = tail. Frontend rotates by heading.
   */
  orientationMode?: string;
  /** Ground absorption model name (e.g. "ramped"). */
  groundAbsorptionModelName?: string;
  /** Ramp transition distance d0 (metres). */
  groundAbsorptionD0M?: number;
  /** Maximum broadband ground attenuation at sea level (dB). */
  groundAbsorptionAmax0DB?: number;
  /** Altitude exponent p. */
  groundAbsorptionP?: number;
  /** Attenuation samples at reference distances for debug display. */
  groundAbsorptionSamples?: {
    at100M:  number;
    at500M:  number;
    at1000M: number;
    at3000M: number;
    at8000M: number;
  };
}



