/**
 * tier-decision-aggregator.ts
 * ════════════════════════════════════════════════════════════════════════════
 * Pure aggregation helper: given an array of TierDecisionTrace objects
 * (one per visible aircraft per tick), produces a TierDegradationSummary
 * in O(n) time.
 *
 * This module is intentionally free of Angular / RxJS dependencies so it
 * can be tested with plain vitest without TestBed.
 */

import {
  TierDecisionTrace,
  TierDegradationSummary,
  AggregatedReason,
  TierFailureReason,
  TierFailureReasonCode,
} from '../../../core/models/tier-decision.models';

const MAX_EXAMPLES = 3;

/**
 * Merge a list of TierFailureReason entries into an aggregation map.
 * The map key is the reason code; each entry accumulates a count and
 * up to MAX_EXAMPLES ICAO24 identifiers.
 */
function mergeReasons(
  map: Map<TierFailureReasonCode, AggregatedReason>,
  reasons: TierFailureReason[],
  icao24: string,
): void {
  for (const r of reasons) {
    let agg = map.get(r.code);
    if (!agg) {
      agg = { code: r.code, message: r.message, count: 0, examples: [] };
      map.set(r.code, agg);
    }
    agg.count++;
    if (agg.examples.length < MAX_EXAMPLES) {
      agg.examples.push(icao24);
    }
  }
}

/** Sort aggregated reasons by count descending. */
function sortedReasons(map: Map<TierFailureReasonCode, AggregatedReason>): AggregatedReason[] {
  return [...map.values()].sort((a, b) => b.count - a.count);
}

/**
 * Aggregate an array of per-aircraft TierDecisionTrace objects into a
 * TierDegradationSummary suitable for direct binding in the debug panel.
 *
 * @param traces  Per-aircraft traces produced during getBestVisibleStates().
 * @returns       Aggregated summary with reason counts and examples.
 */
export function aggregateTierDecisionTraces(
  traces: TierDecisionTrace[],
): TierDegradationSummary {
  let tier3Count = 0;
  let tier2Count = 0;
  let tier1Count = 0;

  const tier3Map:    Map<TierFailureReasonCode, AggregatedReason> = new Map();
  const tier2Map:    Map<TierFailureReasonCode, AggregatedReason> = new Map();
  const fallbackMap: Map<TierFailureReasonCode, AggregatedReason> = new Map();

  for (const trace of traces) {
    if (trace.chosenTier === 3) tier3Count++;
    else if (trace.chosenTier === 2) tier2Count++;
    else tier1Count++;

    if (trace.tier3Failures.length > 0) {
      mergeReasons(tier3Map, trace.tier3Failures, trace.icao24);
    }
    if (trace.tier2Failures.length > 0) {
      mergeReasons(tier2Map, trace.tier2Failures, trace.icao24);
    }
    if (trace.fallbackReasons.length > 0) {
      mergeReasons(fallbackMap, trace.fallbackReasons, trace.icao24);
    }
  }

  return {
    visibleCount:   traces.length,
    tier3Count,
    tier2Count,
    tier1Count,
    tier3Reasons:    sortedReasons(tier3Map),
    tier2Reasons:    sortedReasons(tier2Map),
    fallbackReasons: sortedReasons(fallbackMap),
  };
}

