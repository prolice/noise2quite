/**
 * Polar noise footprint profile DTO.
 *
 * Mirrors the C# FootprintProfileDto.  Describes, for each azimuth angle,
 * the ground distance at which SPL crosses each threshold (40/50/60/70 dB).
 *
 * The frontend translates + rotates the polar isolines to follow the aircraft.
 */
export interface FootprintProfileDto {
  /** Angular resolution in degrees (e.g. 2). */
  azimuthStepDeg: number;
  /** SPL thresholds in ascending order, e.g. [40, 50, 60, 70]. */
  thresholdsDb: number[];
  /**
   * radiiMetersByThresh[tIdx][azIdx] = ground distance (m) for threshold tIdx at azimuth azIdx.
   * radiiMetersByThresh[0] = r40 (largest), radiiMetersByThresh[3] = r70 (smallest).
   */
  radiiMetersByThresh: number[][];
  /** Altitude at compute time (rounded to nearest 1000 ft bucket). */
  profileAltitudeFt: number;
  /** UTC timestamp of the computation. */
  computedAtUtc: string;
  /** Opaque cache key (use to detect whether a new fetch is needed). */
  cacheKey: string;
}

