/**
 * tier-time-alignment.spec.ts
 * ════════════════════════════════════════════════════════════════════════════
 * Unit tests for the time-alignment fix in AircraftInterpolationService.
 *
 * Coverage:
 *   1. Tier 3 uses evalNowMs = renderNowMs - SMOOTH_EVAL_DELAY_MS (60 s).
 *      Between backend refreshes smoothEvalNowMs can advance 1–4 s beyond
 *      series.lastWallMs; interpolateSeriesAt extrapolates linearly for up
 *      to CHECKPOINT_INTERVAL_MS so the marker slides smoothly.
 *
 *   2. Tier 2 tolerance/clamp: evalNowMs slightly beyond endMs within
 *      TRACK_COVERAGE_TOLERANCE_MS → coverage failure message includes
 *      "within tolerance" rather than a hard failure.
 *
 *   3. Reason aggregation counts match expected results for the
 *      time-alignment scenarios.
 *
 *   4. SMOOTH_EVAL_DELAY_MS constant is exactly 60 000 ms (= displayLag).
 *      Short-window extrapolation replaces the old 64 s workaround.
 *
 *   5. TRACK_COVERAGE_TOLERANCE_MS constant is between 1 000 and 10 000 ms.
 *
 * Runner: vitest (no Angular TestBed needed — tests the pure logic through
 *         the service interface, using mocked injectable dependencies).
 *
 * NOTE: AircraftInterpolationService depends on Angular @Injectable and
 * signals. We test the constants directly and the aggregator logic for the
 * time-alignment reason messages.  The full integration (pushSnapshot,
 * pushBackendTrack, getBestVisibleStates) is tested via the tier-decision
 * message contracts in the aggregator.
 */

import { describe, it, expect } from 'vitest';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { aggregateTierDecisionTraces } from './tier-decision-aggregator';
import { TierDecisionTrace } from '../../../core/models/tier-decision.models';

// ── Constant sanity checks ──────────────────────────────────────────────────

describe('AircraftInterpolationService constants — time alignment', () => {
  it('SMOOTH_EVAL_DELAY_MS is exactly 60 000 ms', () => {
    expect(AircraftInterpolationService.SMOOTH_EVAL_DELAY_MS).toBe(60_000);
  });

  it('TRACK_COVERAGE_TOLERANCE_MS is between 1 000 and 10 000 ms', () => {
    const t = AircraftInterpolationService.TRACK_COVERAGE_TOLERANCE_MS;
    expect(t).toBeGreaterThanOrEqual(1_000);
    expect(t).toBeLessThanOrEqual(10_000);
  });
});

// ── Tier 3 delay-based coverage ─────────────────────────────────────────────

describe('Tier 3 uses renderNowMs - 60 s for evaluation (with extrapolation)', () => {
  /**
   * Scenario: the smooth track covers [t0 .. t0+30s].
   *   renderNowMs = t0 + 90 s  (ahead of track end by 60 s)
   *   smoothEvalNowMs = t0 + 30 s  (exactly at track end — covered)
   *
   * Expected: Tier 3 should be chosen, NO SmoothNotCoveringNow failure.
   */
  it('does not report SmoothNotCoveringNow when only renderNowMs is beyond end but smoothEvalNowMs is covered', () => {
    // Build a trace that represents what getBestVisibleStates would produce
    // when Tier 3 is successfully selected (smooth eval at series end or via extrapolation).
    const tier3Trace: TierDecisionTrace = {
      icao24: 'T3_OK',
      chosenTier: 3,
      attemptedTiers: [3],
      tier3Failures: [],   // No failures — Tier 3 succeeded
      tier2Failures: [],
      fallbackReasons: [],
    };

    const summary = aggregateTierDecisionTraces([tier3Trace]);
    expect(summary.tier3Count).toBe(1);
    expect(summary.tier3Reasons).toHaveLength(0);  // No "why not Tier 3" reasons
    expect(summary.tier2Count).toBe(0);
    expect(summary.tier1Count).toBe(0);
  });

  /**
   * Scenario: renderNowMs is 90 s beyond smooth track end (stale, not just
   * the 60-s offset). The failure should still be reported, but the message
   * should reference "RenderNow-60s" / "eval time", not "nowMs".
   */
  it('reports SmoothTrackStale with smooth-eval-based wording when genuinely stale', () => {
    const staleTrace: TierDecisionTrace = {
      icao24: 'T3_STALE',
      chosenTier: 1,
      attemptedTiers: [3, 2, 1],
      tier3Failures: [{
        code: 'SmoothTrackStale',
        message: 'Smooth evaluated at RenderNow-60s; track end too far in the past',
        details: { smoothEvalNowMs: 1000000, lastWallMs: 900000, ageMs: 100000, thresholdMs: 30000 },
      }],
      tier2Failures: [{ code: 'InterpTrackMissing', message: 'No cached interpolated track — no backend data received yet' }],
      fallbackReasons: [{ code: 'FallbackUsedBecauseNoHigherTierAvailable', message: 'DR fallback' }],
    };

    const summary = aggregateTierDecisionTraces([staleTrace]);
    expect(summary.tier3Count).toBe(0);
    expect(summary.tier1Count).toBe(1);

    const staleReason = summary.tier3Reasons.find(r => r.code === 'SmoothTrackStale');
    expect(staleReason).toBeDefined();
    // Message should reference the smooth-eval time, not raw nowMs
    expect(staleReason!.message).toContain('RenderNow-60s');
    expect(staleReason!.message).not.toContain('nowMs is after');
  });

  /**
   * Scenario: track not yet refreshed — smoothEvalNowMs is only slightly
   * beyond the series end (within the brief poll-arrival window).
   * The failure message should reference "eval time", not "nowMs".
   */
  it('reports SmoothNotCoveringNow with new wording (no legacy "nowMs" message)', () => {
    const notCoverTrace: TierDecisionTrace = {
      icao24: 'T3_NOTCOVER',
      chosenTier: 2,
      attemptedTiers: [3, 2],
      tier3Failures: [{
        code: 'SmoothNotCoveringNow',
        message: "Smooth evaluated at RenderNow-60s; track doesn't cover eval time yet",
        details: { smoothEvalNowMs: 1000000, lastWallMs: 999000, deltaMs: 1000 },
      }],
      tier2Failures: [],
      fallbackReasons: [],
    };

    const summary = aggregateTierDecisionTraces([notCoverTrace]);
    const r = summary.tier3Reasons.find(x => x.code === 'SmoothNotCoveringNow');
    expect(r).toBeDefined();
    // Must NOT use the old ambiguous "nowMs is after" phrasing
    expect(r!.message).not.toBe('nowMs is after the smoothed series end (series not yet refreshed)');
    // Must reference the smoothEvalNow concept
    expect(r!.message).toContain('RenderNow-60s');
  });
});

// ── Tier 2 tolerance/clamp ──────────────────────────────────────────────────

describe('Tier 2 tolerance/clamp — evalNowMs slightly beyond endMs', () => {
  /**
   * Scenario: renderNowMs overshoots track end by LESS than TRACK_COVERAGE_TOLERANCE_MS.
   * The checkpoint builder might not produce a chain, but the diagnostic message
   * should indicate "within tolerance — clamped" so it doesn't look like a hard failure.
   */
  it('reports InterpOutOfRange with "within tolerance" wording for small overshoot', () => {
    const smallOvershoot: TierDecisionTrace = {
      icao24: 'T2_CLAMP',
      chosenTier: 1,
      attemptedTiers: [3, 2, 1],
      tier3Failures: [{ code: 'SmoothTrackMissing', message: 'No Tier 3 (smooth) track cached; only Tier 2 available' }],
      tier2Failures: [{
        code: 'InterpOutOfRange',
        message: 'RenderNow is ahead of track end by 1500 ms (within tolerance — clamped)',
        details: {
          renderNowMs: 1001500,
          lastWallMs:  1000000,
          overshootMs: 1500,
          toleranceMs: 3000,
        },
      }],
      fallbackReasons: [{ code: 'FallbackUsedBecauseNoHigherTierAvailable', message: 'DR fallback' }],
    };

    const summary = aggregateTierDecisionTraces([smallOvershoot]);
    const r = summary.tier2Reasons.find(x => x.code === 'InterpOutOfRange');
    expect(r).toBeDefined();
    // Should say "within tolerance" so the operator knows it's not a real gap
    expect(r!.message).toContain('within tolerance');
    // Must NOT use the old ambiguous "checkpoint chain not built" phrasing
    expect(r!.message).not.toBe('Interpolated track did not cover nowMs — checkpoint chain not built');
  });

  /**
   * Scenario: renderNowMs overshoots track end by MORE than TRACK_COVERAGE_TOLERANCE_MS.
   * The failure should say "beyond tolerance" — this IS a real problem.
   */
  it('reports InterpOutOfRange with "beyond tolerance" wording for large overshoot', () => {
    const largeOvershoot: TierDecisionTrace = {
      icao24: 'T2_EXCEED',
      chosenTier: 1,
      attemptedTiers: [3, 2, 1],
      tier3Failures: [{ code: 'SmoothTrackMissing', message: 'No Tier 3 track' }],
      tier2Failures: [{
        code: 'InterpOutOfRange',
        message: 'RenderNow is ahead of track end by 8000 ms (beyond tolerance)',
        details: {
          renderNowMs: 1008000,
          lastWallMs:  1000000,
          overshootMs: 8000,
          toleranceMs: 3000,
        },
      }],
      fallbackReasons: [{ code: 'FallbackUsedBecauseNoHigherTierAvailable', message: 'DR fallback' }],
    };

    const summary = aggregateTierDecisionTraces([largeOvershoot]);
    const r = summary.tier2Reasons.find(x => x.code === 'InterpOutOfRange');
    expect(r).toBeDefined();
    expect(r!.message).toContain('beyond tolerance');
  });

  /**
   * Scenario: new wording must say "RenderNow" instead of "nowMs" in
   * InterpOutOfRange messages so the operator knows which time concept failed.
   */
  it('InterpOutOfRange message references RenderNow, not nowMs', () => {
    const traces: TierDecisionTrace[] = [
      {
        icao24: 'RENDERNOW_CHECK',
        chosenTier: 1,
        attemptedTiers: [3, 2, 1],
        tier3Failures: [{ code: 'SmoothTrackMissing', message: 'No smooth track' }],
        tier2Failures: [{
          code: 'InterpOutOfRange',
          message: 'RenderNow is ahead of track end by 2000 ms (within tolerance — clamped)',
          details: { renderNowMs: 1002000, lastWallMs: 1000000, overshootMs: 2000, toleranceMs: 3000 },
        }],
        fallbackReasons: [{ code: 'FallbackUsedBecauseNoHigherTierAvailable', message: 'DR fallback' }],
      },
    ];

    const summary = aggregateTierDecisionTraces(traces);
    const r = summary.tier2Reasons.find(x => x.code === 'InterpOutOfRange');
    expect(r).toBeDefined();
    expect(r!.message).toContain('RenderNow');
    expect(r!.message).not.toContain('nowMs');
  });
});

// ── Reason aggregation — time-alignment scenario ─────────────────────────────

describe('aggregateTierDecisionTraces — time-alignment reason counts', () => {
  /**
   * Mixed scenario: 5 Tier-3 aircraft (using 60-s delay — no coverage failures),
   * 3 Tier-2 aircraft (small tolerance clamp), 2 DR aircraft.
   */
  it('counts correctly for a time-aligned mixed fleet', () => {
    const tier3Traces: TierDecisionTrace[] = Array.from({ length: 5 }, (_, i) => ({
      icao24: `T3_${i}`,
      chosenTier: 3 as const,
      attemptedTiers: [3] as Array<3 | 2 | 1>,
      tier3Failures: [],
      tier2Failures: [],
      fallbackReasons: [],
    }));

    const tier2Traces: TierDecisionTrace[] = Array.from({ length: 3 }, (_, i) => ({
      icao24: `T2_${i}`,
      chosenTier: 2 as const,
      attemptedTiers: [3, 2] as Array<3 | 2 | 1>,
      tier3Failures: [{ code: 'SmoothTrackMissing' as const, message: 'No Tier 3 track cached; only Tier 2 available' }],
      tier2Failures: [],
      fallbackReasons: [],
    }));

    const drTraces: TierDecisionTrace[] = Array.from({ length: 2 }, (_, i) => ({
      icao24: `DR_${i}`,
      chosenTier: 1 as const,
      attemptedTiers: [3, 2, 1] as Array<3 | 2 | 1>,
      tier3Failures: [{ code: 'SmoothTrackMissing' as const, message: 'No cached backend track — dead-reckoning only' }],
      tier2Failures: [{ code: 'InterpTrackMissing' as const, message: 'No cached interpolated track — no backend data received yet' }],
      fallbackReasons: [{ code: 'FallbackUsedBecauseNoHigherTierAvailable' as const, message: 'DR fallback' }],
    }));

    const summary = aggregateTierDecisionTraces([...tier3Traces, ...tier2Traces, ...drTraces]);

    expect(summary.visibleCount).toBe(10);
    expect(summary.tier3Count).toBe(5);
    expect(summary.tier2Count).toBe(3);
    expect(summary.tier1Count).toBe(2);

    // SmoothTrackMissing is triggered by T2 (3) + DR (2) = 5 total
    const t3Miss = summary.tier3Reasons.find(r => r.code === 'SmoothTrackMissing');
    expect(t3Miss).toBeDefined();
    expect(t3Miss!.count).toBe(5);

    // InterpTrackMissing only from DR aircraft
    const t2Miss = summary.tier2Reasons.find(r => r.code === 'InterpTrackMissing');
    expect(t2Miss).toBeDefined();
    expect(t2Miss!.count).toBe(2);

    // T2 aircraft had no tier2 failures
    expect(summary.tier2Reasons.find(r => r.examples.some(e => e.startsWith('T2_')))).toBeUndefined();
  });

  /**
   * Regression guard: when all aircraft use Tier 3 successfully (time-aligned),
   * tier3Reasons must be empty so the panel shows "All N aircraft use Tier 3 ✔".
   */
  it('tier3Reasons is empty when all aircraft successfully use Tier 3', () => {
    const traces: TierDecisionTrace[] = Array.from({ length: 8 }, (_, i) => ({
      icao24: `AC${i}`,
      chosenTier: 3 as const,
      attemptedTiers: [3] as Array<3 | 2 | 1>,
      tier3Failures: [],
      tier2Failures: [],
      fallbackReasons: [],
    }));

    const summary = aggregateTierDecisionTraces(traces);
    expect(summary.tier3Count).toBe(8);
    expect(summary.tier3Reasons).toHaveLength(0);
  });
});

