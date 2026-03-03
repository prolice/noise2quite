/**
 * tier-decision-aggregator.spec.ts
 * ════════════════════════════════════════════════════════════════════════════
 * Unit tests for aggregateTierDecisionTraces().
 *
 * Coverage:
 *   1. Empty input → all zeros, empty reason arrays.
 *   2. All Tier 3 aircraft → no reasons, tier3Count = N.
 *   3. All Tier 1 (DR-only) → correct reason counts.
 *   4. Mixed tiers → per-tier reason counts and chosenTier breakdown.
 *   5. Multiple reasons per aircraft → all reasons counted independently.
 *   6. Examples capped at 3 per reason code.
 *   7. Reasons sorted by count descending.
 *   8. PR Acceptance Gate: Smoothed=0 / Fallback=13 scenario shows clear
 *      aggregated reasons for why Tier 3 and Tier 2 were not selected.
 *
 * Runner: vitest (no Angular TestBed needed — pure function).
 */

import { describe, it, expect } from 'vitest';
import { aggregateTierDecisionTraces } from './tier-decision-aggregator';
import { TierDecisionTrace } from '../../../core/models/tier-decision.models';

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Build a Tier-3 trace (no failures). */
function makeTier3Trace(icao24: string): TierDecisionTrace {
  return {
    icao24,
    chosenTier: 3,
    attemptedTiers: [3],
    tier3Failures: [],
    tier2Failures: [],
    fallbackReasons: [],
  };
}

/** Build a DR-only trace with the canonical SmoothTrackMissing + InterpTrackMissing. */
function makeDrTrace(icao24: string): TierDecisionTrace {
  return {
    icao24,
    chosenTier: 1,
    attemptedTiers: [3, 2, 1],
    tier3Failures: [
      { code: 'SmoothTrackMissing', message: 'No cached backend track — dead-reckoning only' },
    ],
    tier2Failures: [
      { code: 'InterpTrackMissing', message: 'No cached interpolated track — no backend data received yet' },
    ],
    fallbackReasons: [
      { code: 'FallbackUsedBecauseNoHigherTierAvailable', message: 'Dead-reckoning used: no Tier 2 or Tier 3 track available' },
    ],
  };
}

/** Build a Tier-2 trace (Tier 3 failed but Tier 2 succeeded). */
function makeTier2Trace(icao24: string): TierDecisionTrace {
  return {
    icao24,
    chosenTier: 2,
    attemptedTiers: [3, 2],
    tier3Failures: [
      { code: 'SmoothTrackMissing', message: 'No Tier 3 (smooth) track cached; only Tier 2 available' },
    ],
    tier2Failures: [],
    fallbackReasons: [],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Test: empty input
// ─────────────────────────────────────────────────────────────────────────────

describe('aggregateTierDecisionTraces — empty input', () => {
  it('returns all-zero summary for an empty traces array', () => {
    const summary = aggregateTierDecisionTraces([]);
    expect(summary.visibleCount).toBe(0);
    expect(summary.tier3Count).toBe(0);
    expect(summary.tier2Count).toBe(0);
    expect(summary.tier1Count).toBe(0);
    expect(summary.tier3Reasons).toHaveLength(0);
    expect(summary.tier2Reasons).toHaveLength(0);
    expect(summary.fallbackReasons).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: all Tier 3
// ─────────────────────────────────────────────────────────────────────────────

describe('aggregateTierDecisionTraces — all Tier 3', () => {
  it('counts tier3Count and leaves reason arrays empty', () => {
    const traces = [makeTier3Trace('ABC1'), makeTier3Trace('ABC2'), makeTier3Trace('ABC3')];
    const summary = aggregateTierDecisionTraces(traces);
    expect(summary.visibleCount).toBe(3);
    expect(summary.tier3Count).toBe(3);
    expect(summary.tier2Count).toBe(0);
    expect(summary.tier1Count).toBe(0);
    expect(summary.tier3Reasons).toHaveLength(0);
    expect(summary.tier2Reasons).toHaveLength(0);
    expect(summary.fallbackReasons).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: all DR-only
// ─────────────────────────────────────────────────────────────────────────────

describe('aggregateTierDecisionTraces — all DR-only (Tier 1)', () => {
  it('counts tier1Count and aggregates reason codes correctly', () => {
    const traces = [makeDrTrace('DR001'), makeDrTrace('DR002'), makeDrTrace('DR003')];
    const summary = aggregateTierDecisionTraces(traces);

    expect(summary.tier1Count).toBe(3);
    expect(summary.tier2Count).toBe(0);
    expect(summary.tier3Count).toBe(0);

    // All 3 aircraft triggered SmoothTrackMissing
    expect(summary.tier3Reasons).toHaveLength(1);
    expect(summary.tier3Reasons[0].code).toBe('SmoothTrackMissing');
    expect(summary.tier3Reasons[0].count).toBe(3);

    // All 3 aircraft triggered InterpTrackMissing
    expect(summary.tier2Reasons).toHaveLength(1);
    expect(summary.tier2Reasons[0].code).toBe('InterpTrackMissing');
    expect(summary.tier2Reasons[0].count).toBe(3);

    // All 3 aircraft triggered FallbackUsedBecauseNoHigherTierAvailable
    expect(summary.fallbackReasons).toHaveLength(1);
    expect(summary.fallbackReasons[0].code).toBe('FallbackUsedBecauseNoHigherTierAvailable');
    expect(summary.fallbackReasons[0].count).toBe(3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: mixed tiers
// ─────────────────────────────────────────────────────────────────────────────

describe('aggregateTierDecisionTraces — mixed tiers', () => {
  it('correctly splits tier counts and aggregates reasons by tier', () => {
    const traces: TierDecisionTrace[] = [
      makeTier3Trace('T3_A'),
      makeTier3Trace('T3_B'),
      makeTier2Trace('T2_A'),
      makeDrTrace('DR_A'),
      makeDrTrace('DR_B'),
    ];
    const summary = aggregateTierDecisionTraces(traces);

    expect(summary.visibleCount).toBe(5);
    expect(summary.tier3Count).toBe(2);
    expect(summary.tier2Count).toBe(1);
    expect(summary.tier1Count).toBe(2);

    // Tier 3 reasons: Tier2 aircraft + 2 DR aircraft all triggered SmoothTrackMissing
    const t3Missing = summary.tier3Reasons.find(r => r.code === 'SmoothTrackMissing');
    expect(t3Missing).toBeDefined();
    expect(t3Missing!.count).toBe(3); // T2_A + DR_A + DR_B

    // Tier 2 reasons: only the 2 DR aircraft triggered InterpTrackMissing
    const t2Missing = summary.tier2Reasons.find(r => r.code === 'InterpTrackMissing');
    expect(t2Missing).toBeDefined();
    expect(t2Missing!.count).toBe(2);

    // T2_A has no tier2 failures (it succeeded at Tier 2)
    expect(summary.tier2Reasons.find(r => r.examples.includes('T2_A'))).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: multiple reasons per aircraft
// ─────────────────────────────────────────────────────────────────────────────

describe('aggregateTierDecisionTraces — multiple reasons per aircraft', () => {
  it('counts each reason code independently even when one aircraft emits multiple', () => {
    const multiReasonTrace: TierDecisionTrace = {
      icao24: 'MULTI',
      chosenTier: 1,
      attemptedTiers: [3, 2, 1],
      tier3Failures: [
        { code: 'SmoothTrackStale', message: 'Track is stale', details: { ageMs: 35000, thresholdMs: 30000 } },
        { code: 'SmoothQualityTooLow', message: 'Quality is Poor' },
      ],
      tier2Failures: [
        { code: 'InterpInsufficientPoints', message: 'Only 1 point', details: { pointCount: 1, minRequired: 2 } },
        { code: 'InterpGapTooLarge', message: 'Gap exceeds threshold' },
      ],
      fallbackReasons: [
        { code: 'FallbackUsedBecauseNoHigherTierAvailable', message: 'DR fallback' },
      ],
    };

    const summary = aggregateTierDecisionTraces([multiReasonTrace]);

    // Both Tier 3 reason codes should be present, each with count=1
    expect(summary.tier3Reasons).toHaveLength(2);
    const staleCodes = summary.tier3Reasons.map(r => r.code);
    expect(staleCodes).toContain('SmoothTrackStale');
    expect(staleCodes).toContain('SmoothQualityTooLow');
    for (const r of summary.tier3Reasons) expect(r.count).toBe(1);

    // Both Tier 2 reason codes present
    expect(summary.tier2Reasons).toHaveLength(2);
    const t2Codes = summary.tier2Reasons.map(r => r.code);
    expect(t2Codes).toContain('InterpInsufficientPoints');
    expect(t2Codes).toContain('InterpGapTooLarge');

    // Fallback reason present
    expect(summary.fallbackReasons).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: examples capped at 3
// ─────────────────────────────────────────────────────────────────────────────

describe('aggregateTierDecisionTraces — example ICAO capping', () => {
  it('stores at most 3 example ICAOs per reason code', () => {
    // 10 DR aircraft all triggering SmoothTrackMissing
    const traces = Array.from({ length: 10 }, (_, i) => makeDrTrace(`ICAO${i.toString().padStart(2, '0')}`));
    const summary = aggregateTierDecisionTraces(traces);

    const r = summary.tier3Reasons.find(x => x.code === 'SmoothTrackMissing')!;
    expect(r.count).toBe(10);
    expect(r.examples.length).toBeLessThanOrEqual(3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: sort by count descending
// ─────────────────────────────────────────────────────────────────────────────

describe('aggregateTierDecisionTraces — sort order', () => {
  it('returns reasons sorted by count descending', () => {
    const traces: TierDecisionTrace[] = [
      // 5 aircraft with SmoothTrackMissing
      ...Array.from({ length: 5 }, (_, i) => ({
        icao24: `MISS${i}`,
        chosenTier: 1 as const,
        attemptedTiers: [3, 2, 1] as Array<3 | 2 | 1>,
        tier3Failures: [{ code: 'SmoothTrackMissing' as const, message: 'Missing' }],
        tier2Failures: [],
        fallbackReasons: [],
      })),
      // 2 aircraft with SmoothTrackStale
      ...Array.from({ length: 2 }, (_, i) => ({
        icao24: `STALE${i}`,
        chosenTier: 1 as const,
        attemptedTiers: [3, 2, 1] as Array<3 | 2 | 1>,
        tier3Failures: [{ code: 'SmoothTrackStale' as const, message: 'Stale' }],
        tier2Failures: [],
        fallbackReasons: [],
      })),
    ];

    const summary = aggregateTierDecisionTraces(traces);
    expect(summary.tier3Reasons[0].code).toBe('SmoothTrackMissing');
    expect(summary.tier3Reasons[0].count).toBe(5);
    expect(summary.tier3Reasons[1].code).toBe('SmoothTrackStale');
    expect(summary.tier3Reasons[1].count).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test: PR Acceptance Gate
// ─────────────────────────────────────────────────────────────────────────────

describe('aggregateTierDecisionTraces — PR Acceptance Gate (Smoothed=0, Fallback=13)', () => {
  /**
   * Scenario: 13 visible aircraft, all using the fallback path.
   *   - smoothedUsedCount = 0
   *   - fallbackUsedCount = 13
   * Expected: the panel shows clear reasons why Tier 3 is unavailable
   *           and (since Tier 2 checkpoint chain is also missing) why
   *           Tier 2 is not used either.
   */
  it('produces clear aggregated reasons when all 13 aircraft are in fallback', () => {
    const traces: TierDecisionTrace[] = Array.from({ length: 13 }, (_, i) => makeDrTrace(`AC${i.toString().padStart(3, '0')}`));

    const summary = aggregateTierDecisionTraces(traces);

    // Counters
    expect(summary.visibleCount).toBe(13);
    expect(summary.tier3Count).toBe(0);
    expect(summary.tier2Count).toBe(0);
    expect(summary.tier1Count).toBe(13);

    // Tier 3 explanation: every aircraft triggered SmoothTrackMissing
    const t3Missing = summary.tier3Reasons.find(r => r.code === 'SmoothTrackMissing');
    expect(t3Missing).toBeDefined();
    expect(t3Missing!.count).toBe(13);
    expect(t3Missing!.message).toContain('dead-reckoning');
    expect(t3Missing!.examples.length).toBeGreaterThan(0);
    expect(t3Missing!.examples.length).toBeLessThanOrEqual(3);

    // Tier 2 explanation: every aircraft triggered InterpTrackMissing
    const t2Missing = summary.tier2Reasons.find(r => r.code === 'InterpTrackMissing');
    expect(t2Missing).toBeDefined();
    expect(t2Missing!.count).toBe(13);

    // Fallback reason present for all 13
    const fallback = summary.fallbackReasons.find(r => r.code === 'FallbackUsedBecauseNoHigherTierAvailable');
    expect(fallback).toBeDefined();
    expect(fallback!.count).toBe(13);
  });

  it('shows examples of affected aircraft in the reason', () => {
    const icaos = ['ABC001', 'DEF002', 'GHI003', 'JKL004'];
    const traces = icaos.map(id => makeDrTrace(id));
    const summary = aggregateTierDecisionTraces(traces);

    const t3Missing = summary.tier3Reasons.find(r => r.code === 'SmoothTrackMissing')!;
    // Examples should be the first 3 ICAOs (capped)
    expect(t3Missing.examples).toContain('ABC001');
    expect(t3Missing.examples).toContain('DEF002');
    expect(t3Missing.examples).toContain('GHI003');
    expect(t3Missing.examples).not.toContain('JKL004'); // 4th is cut off
  });

  it('handles a mix where some aircraft have Tier 2 but none have Tier 3', () => {
    // 10 aircraft with Tier 2, 3 aircraft with DR
    const traces: TierDecisionTrace[] = [
      ...Array.from({ length: 10 }, (_, i) => makeTier2Trace(`T2_${i}`)),
      ...Array.from({ length: 3 }, (_, i) => makeDrTrace(`DR_${i}`)),
    ];
    const summary = aggregateTierDecisionTraces(traces);

    expect(summary.visibleCount).toBe(13);
    expect(summary.tier3Count).toBe(0);
    expect(summary.tier2Count).toBe(10);
    expect(summary.tier1Count).toBe(3);

    // All 13 triggered a Tier 3 reason
    const t3Missing = summary.tier3Reasons.find(r => r.code === 'SmoothTrackMissing')!;
    expect(t3Missing.count).toBe(13);

    // Only the 3 DR aircraft triggered a Tier 2 reason
    const t2Missing = summary.tier2Reasons.find(r => r.code === 'InterpTrackMissing')!;
    expect(t2Missing.count).toBe(3);
  });
});

