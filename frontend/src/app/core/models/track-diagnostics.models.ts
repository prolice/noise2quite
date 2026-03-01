// ── Backend DTO shapes returned by /api/debug/... ──────────────────────────

export interface TierDecisionCheck {
  name:    string;
  pass:    boolean;
  details: string;
}

export interface TierDecision {
  reasons:    string[];
  checks:     TierDecisionCheck[];
  thresholds: {
    maxSpeedMs:        number;
    maxAltitudeM:      number;
    maxPositionJumpKm: number;
    minPointsForTier3: number;
    minPointsForTier2: number;
  };
}

export interface TrackDiagnosticsDto {
  aircraftId:    string;
  capturedAtUtc: string;   // ISO-8601

  tierChosen: number;      // 1 | 2 | 3
  tierLabel:  string;      // "Raw" | "Interpolated" | "SmoothedInterpolated"

  tierDecision: TierDecision;

  inputs: {
    rawPointsTotal:     number;
    validPointsCount:   number;
    smoothedPointsCount: number;
    coverageWindowSec:  number;
  };

  outliers: {
    total:        number;
    altCeiling:   number;
    speedCeiling: number;
    positionJump: number;
    onGround:     number;
  };

  gaps: {
    avgSec: number;
    p50Sec: number;
    p90Sec: number;
    maxSec: number;
  };

  interpolation: {
    ratio:             number;
    smoothingApplied:  boolean;
    smoothingAlgo:     string;
    chaikinIterations: number;
    gaussianWeights:   number[];
  };

  performance: {
    processingMs: number;
  };
}

// ── Global stats DTO ───────────────────────────────────────────────────────────

export interface GlobalTrackStatsDto {
  windowStart:    string;
  windowEnd:      string;
  windowSec:      number;

  ingestCyclesTotal:  number;
  aircraftTracked:    number;
  rawPointsTotal:     number;
  validPointsTotal:   number;
  smoothedPointsTotal: number;
  outliersTotal:      number;

  outliersAltCeiling:   number;
  outliersSpeedCeiling: number;
  outliersPositionJump: number;
  outliersOnGround:     number;

  interpolationRatioAvg: number;
  smoothingAppliedCount: number;

  gapAvgSec: number;
  gapP50Sec: number;
  gapP90Sec: number;
  gapMaxSec: number;

  procAvgMs: number;
  procP90Ms: number;
  procMaxMs: number;

  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
}

// ── Points Provenance & Divergence DTOs ───────────────────────────────────────

export interface PointSampleDto {
  timestampUtc: string;
  lat:          number;
  lon:          number;
  altM:         number | null;
}

export interface PipelineTraceDto {
  useCase:      string;   // 'FollowLive' | 'FullTrack'
  capturedAtUtc: string;
  entryPoint: {
    entryClass:  string;
    entryMethod: string;
    httpRoute:   string;
  };
  parameters: {
    windowFrom:  string;
    windowTo:    string;
    windowSec:   number;
    stepSeconds: number;
  };
  tierServed:         string;
  tierFallbackReason: string;
  metrics: {
    sourceRawCount:        number;
    pointsOut:             number;
    interpolationRatioOut: number;
    gapAvgSec:             number;
    gapMaxSec:             number;
    durationMs:            number;
    firstPointUtc:         string | null;
    lastPointUtc:          string | null;
  };
  sampleFirst5: PointSampleDto[];
  sampleLast5:  PointSampleDto[];
}

export interface TracesDivergenceDto {
  sourcesDiffer:      boolean;
  entryPointsDiffer:  boolean;
  windowsDiffer:      boolean;
  followWindowSec:    number;
  fullTrackWindowSec: number;
  stepsDiffer:        boolean;
  followStep:         number;
  fullTrackStep:      number;
  densityDiffers:     boolean;
  followPointsOut:    number;
  fullTrackPointsOut: number;
  maxDistanceM:       number;
  meanDistanceM:      number;
  pointsAboveThreshold: number;
  thresholdM:         number;
  worstPoint: {
    timestampUtc: string;
    followLat:    number;
    followLon:    number;
    fullLat:      number;
    fullLon:      number;
    deltaM:       number;
  } | null;
  samples: {
    followFirst5: PointSampleDto[];
    followLast5:  PointSampleDto[];
    fullFirst5:   PointSampleDto[];
    fullLast5:    PointSampleDto[];
  };
}

export interface PointsDiagnosticsDto {
  aircraftId:    string;
  capturedAtUtc: string;
  follow:        PipelineTraceDto | null;
  full:          PipelineTraceDto | null;
  divergence:    TracesDivergenceDto | null;
}
