/**
 * tier-decision.models.ts
 * ════════════════════════════════════════════════════════════════════════════
 * Typed enums and interfaces for the per-aircraft tier-selection diagnostics
 * produced by the animation pipeline.
 *
 * DEVELOPER NOTE
 * ──────────────
 * Where is the trace generated?
 *   → AircraftInterpolationService.getBestVisibleStates() instruments each
 *     aircraft and produces a TierDecisionTrace for every visible aircraft.
 *     The traces are aggregated per-tick into a TierDegradationSummary.
 *
 * How to add a new reason code?
 *   1. Add a value to TierFailureReasonCode below (use a descriptive name).
 *   2. In AircraftInterpolationService.getBestVisibleStates(), push a
 *      TierFailureReason with your new code + a human-readable message at the
 *      point in the selection logic where that condition is detected.
 *   3. The panel automatically aggregates + renders all reason codes without
 *      further UI changes.
 *
 * How does the panel aggregate and render?
 *   → MapComponent exposes an `animPipelineSummary` signal that is updated on
 *     every animation tick by reading `AircraftInterpolationService.pipelineSummary`.
 *   → The template iterates over tier3Reasons / tier2Reasons maps and renders
 *     counts + top examples in the right-hand column of the pipeline card.
 */

// ── Tier 3 (smooth) failure reason codes ──────────────────────────────────────

export type Tier3ReasonCode =
  | 'SmoothTrackMissing'         // No cached backend track at all
  | 'SmoothTrackStale'           // Series lastWallMs too far in the past
  | 'SmoothNotCoveringNow'       // nowMs is outside [firstWallMs, lastWallMs]
  | 'SmoothInsufficientHistory'  // pointCount < minimum
  | 'SmoothQualityTooLow'        // quality === 'Poor'
  | 'SmoothGapTooLarge'          // max gap between consecutive points exceeded
  | 'SmoothInvalidData'          // NaN / out-of-range coordinates
  | 'SmoothBackendError';        // fetch error / tier downgraded

// ── Tier 2 (interp) failure reason codes ──────────────────────────────────────

export type Tier2ReasonCode =
  | 'InterpTrackMissing'          // No cached interpolated track
  | 'InterpInsufficientPoints'    // < 2 points in cache
  | 'InterpOutOfRange'            // nowMs outside the interpolated series range
  | 'InterpGapTooLarge'           // gap too large for reliable interpolation
  | 'InterpInvalidData'           // NaN / impossible values in cached points
  | 'InterpBackendError';         // tier is only 'smoothInterpolated' but series is stale

// ── Dead-reckoning / fallback reason codes ────────────────────────────────────

export type FallbackReasonCode =
  | 'DeadReckonMissingVelocityOrHeading'
  | 'DeadReckonLastSnapshotTooOld'
  | 'DeadReckonDtTooLarge'
  | 'FallbackUsedBecauseNoHigherTierAvailable';

export type TierFailureReasonCode = Tier3ReasonCode | Tier2ReasonCode | FallbackReasonCode;

// ── Structured failure reason ─────────────────────────────────────────────────

export interface TierFailureReason {
  /** Machine-readable code — stable across versions. */
  code: TierFailureReasonCode;
  /** Human-readable English message. */
  message: string;
  /** Optional structured details (age, threshold, point counts, etc.). */
  details?: Record<string, number | string | boolean>;
}

// ── Per-aircraft decision trace ───────────────────────────────────────────────

export interface TierDecisionTrace {
  icao24: string;
  /** Tier that was ultimately chosen for this aircraft this tick. */
  chosenTier: 1 | 2 | 3;
  /** Ordered list of tiers that were attempted (3 → 2 → 1). */
  attemptedTiers: Array<3 | 2 | 1>;
  /** Reasons why Tier 3 was NOT chosen (empty if Tier 3 WAS chosen). */
  tier3Failures: TierFailureReason[];
  /** Reasons why Tier 2 was NOT chosen (empty if Tier 2+ was chosen). */
  tier2Failures: TierFailureReason[];
  /** Reasons why fallback/DR was used instead of a higher tier. */
  fallbackReasons: TierFailureReason[];
}

// ── Aggregated per-tick summary ────────────────────────────────────────────────

/** One aggregated entry per reason code. */
export interface AggregatedReason {
  code: TierFailureReasonCode;
  /** Human-readable message (taken from the first occurrence). */
  message: string;
  /** Number of aircraft this tick that triggered this reason. */
  count: number;
  /** Up to 3 ICAO24 examples for quick debugging. */
  examples: string[];
}

/**
 * Per-tick timestamp info surfaced in the debug panel.
 * Shows which times are used for tier evaluation vs actual rendering.
 */
export interface PipelineTimeInfo {
  /** Real-time wall-clock ms driving the animation (from _monoNow). */
  renderNowMs: number;
  /**
   * Time used to evaluate the Tier 3 smooth series.
   * = renderNowMs - SMOOTH_EVAL_DELAY_MS (60 000 ms).
   */
  smoothEvalNowMs: number;
  /**
   * Tolerance window (ms) used when clamping track coverage checks for
   * Tier 2 and other tiers.
   */
  coverageToleranceMs: number;
}

/**
 * Per-tick aggregated diagnostics for the "Degradation / Why not best tier?"
 * panel column.  Produced by aggregateTierDecisionTraces() in O(n).
 */
export interface TierDegradationSummary {
  /** Total visible aircraft this tick. */
  visibleCount: number;
  /** Aircraft using Tier 3 (smoothed) this tick. */
  tier3Count: number;
  /** Aircraft using Tier 2 (interpolated) this tick. */
  tier2Count: number;
  /** Aircraft using dead-reckoning this tick. */
  tier1Count: number;

  /** Aggregated counts of why Tier 3 was not used. */
  tier3Reasons: AggregatedReason[];
  /** Aggregated counts of why Tier 2 was not used (among aircraft NOT using Tier 3). */
  tier2Reasons: AggregatedReason[];
  /** Aggregated fallback/DR reasons. */
  fallbackReasons: AggregatedReason[];
}

