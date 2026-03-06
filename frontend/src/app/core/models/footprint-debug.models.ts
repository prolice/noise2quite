/**
 * Live debug state for the noise footprint overlay feature.
 *
 * Updated continuously by NoiseFootprintLayerService as it processes
 * HTTP requests, cache lookups and Leaflet rendering ticks.
 * Consumed by the "Footprint" debug panel tab in MapComponent.
 */
export interface FootprintDebugState {
  // ── Selection / visibility ─────────────────────────────────────────────────
  selectedIcao24:         string | null;
  footprintToggleEnabled: boolean;
  overlayVisible:         boolean;
  /** Human-readable explanation of why the overlay is not visible. */
  reasonNotVisible:       string;   // e.g. 'toggle off' | 'no selection' | 'loading' | 'error' | ''

  // ── Altitude / recompute ───────────────────────────────────────────────────
  currentAltitudeFt:             number | null;
  profileAltitudeFt:             number | null;
  absDeltaFt:                    number | null;
  needsRecompute:                boolean;
  altitudeRecomputeThresholdFt:  number;   // always 1000

  // ── API call stats ─────────────────────────────────────────────────────────
  lastRequestUrl:      string;
  /** 'idle' | 'loading' | 'success' | 'error' */
  requestState:        'idle' | 'loading' | 'success' | 'error';
  lastRequestStartUtc: string | null;
  lastResponseUtc:     string | null;
  lastLatencyMs:       number | null;
  lastHttpStatus:      number | null;
  lastErrorMessage:    string | null;
  requestsTotal:       number;
  requestsSuccess:     number;
  requestsError:       number;

  // ── Cache stats ────────────────────────────────────────────────────────────
  cacheEntriesCount:  number;
  cacheHits:          number;
  cacheMisses:        number;
  /** Computed: cacheHits / (cacheHits + cacheMisses), expressed as %. */
  cacheHitRatePct:    number | null;
  activeCacheKey:     string | null;
  /** Seconds since the active profile's computedAtUtc. */
  profileAgeSeconds:  number | null;

  // ── Render stats ───────────────────────────────────────────────────────────
  polygonsCount:        number;
  verticesPerPolygon:   number;
  lastRenderUpdateMs:   number | null;
  layersAttached:       boolean;

  // ── Orientation / physics model info ──────────────────────────────────────
  /**
   * Coordinate frame used for the profile: "body-frame rear-biased".
   * Azimuth 0° = nose, 180° = tail. Frontend rotates by heading.
   */
  orientationMode:        string | null;
  /** Heading (degrees) applied by the frontend at the last render tick. */
  rotationDegApplied:     number | null;
  /** Ground absorption model name (e.g. "ramped"). */
  groundAbsorptionModel:  string | null;
  /** Ramp transition distance d0 (metres). */
  groundAbsorptionD0M:    number | null;
  /** Maximum broadband ground attenuation at sea level (dB). */
  groundAbsorptionAmax0:  number | null;
  /** Altitude exponent p. */
  groundAbsorptionP:      number | null;
  /** Ground absorption sample at 100 m (dB). */
  gaSampleAt100m:         number | null;
  /** Ground absorption sample at 1 000 m (dB). */
  gaSampleAt1000m:        number | null;
  /** Ground absorption sample at 8 000 m (dB). */
  gaSampleAt8000m:        number | null;
}

/** Factory for a blank / initial state. */
export function makeInitialFootprintDebugState(): FootprintDebugState {
  return {
    selectedIcao24:                null,
    footprintToggleEnabled:        false,
    overlayVisible:                false,
    reasonNotVisible:              'no selection',

    currentAltitudeFt:             null,
    profileAltitudeFt:             null,
    absDeltaFt:                    null,
    needsRecompute:                false,
    altitudeRecomputeThresholdFt:  1000,

    lastRequestUrl:      '',
    requestState:        'idle',
    lastRequestStartUtc: null,
    lastResponseUtc:     null,
    lastLatencyMs:       null,
    lastHttpStatus:      null,
    lastErrorMessage:    null,
    requestsTotal:       0,
    requestsSuccess:     0,
    requestsError:       0,

    cacheEntriesCount:  0,
    cacheHits:          0,
    cacheMisses:        0,
    cacheHitRatePct:    null,
    activeCacheKey:     null,
    profileAgeSeconds:  null,

    polygonsCount:       0,
    verticesPerPolygon:  0,
    lastRenderUpdateMs:  null,
    layersAttached:      false,

    orientationMode:       null,
    rotationDegApplied:    null,
    groundAbsorptionModel: null,
    groundAbsorptionD0M:   null,
    groundAbsorptionAmax0: null,
    groundAbsorptionP:     null,
    gaSampleAt100m:        null,
    gaSampleAt1000m:       null,
    gaSampleAt8000m:       null,
  };
}



