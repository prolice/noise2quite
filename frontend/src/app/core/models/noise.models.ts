/**
 * Mirrors backend NoiseDataResponse record.
 * Noise levels are in EPNdB (Effective Perceived Noise decibels).
 */
export interface NoiseDataResponse {
  /** Type key found in noise_raw.csv (may differ from the queried string when fuzzy-matched). */
  matchedType:       string;
  manufacturer:      string;
  model:             string;
  /** True when the query matched exactly; false when Levenshtein was used. */
  isExactMatch:      boolean;
  /** Edit-distance score – 0 = exact, higher = more different. */
  matchScore:        number;
  /** Average take-off noise level across all certified MTOW variants (EPNdB). */
  avgTakeoffEpndb:   number;
  /** Average sideline noise level (EPNdB). */
  avgSidelineEpndb:  number;
  /** Average approach noise level (EPNdB). */
  avgApproachEpndb:  number;
  /** Maximum MTOW found for this type (tonnes). */
  maxMtowTonnes:     number;
  /** Number of certification rows that were averaged. */
  sampleCount:       number;
  /** Certification source label (e.g. "MAdB_JETS_20251009_"). */
  certSource:        string;
}

