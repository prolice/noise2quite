import { tenth } from '../../../core/i18n/i18n';
import { Injectable, inject, OnDestroy, signal } from '@angular/core';
import * as L from 'leaflet';
import { Subscription } from 'rxjs';
import { catchError, of } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { ApiService } from '../../../core/services/api.service';
import { FootprintProfileDto } from '../../../core/models/footprint.models';
import { FootprintDebugService } from '../../../core/services/footprint-debug.service';

// ─── Gradient configuration ────────────────────────────────────────────────────

/** Number of sub-bands per dB band for the gradient effect. */
const FOOTPRINT_GRADIENT_STEPS_PER_BAND = 6;

/** Earth radius (metres) for the flat-earth → lat/lon conversion. */
const EARTH_RADIUS_M = 6_371_000.0;

/** Altitude recompute threshold (feet): recompute when |currentAlt - profileAlt| ≥ this. */
const ALT_RECOMPUTE_THRESHOLD_FT = 300;

/** Shortest time between two requests while the selected aircraft climbs or descends. */
const MIN_REFETCH_MS = 10_000;
/** The same in a replay, where the time can go 60 times faster. */
const MIN_REPLAY_REFETCH_MS = 2_000;
/** In a replay, a profile is not kept further from its moment (s). */
const MAX_PROFILE_AGE_S = 180;

// ─── Band definitions ─────────────────────────────────────────────────────────

interface BandDef {
  /** Index of the outer threshold in thresholdsDb (lower dB). */
  outerThreshIdx: number;
  /** Index of the inner threshold in thresholdsDb (higher dB), or null for the core. */
  innerThreshIdx: number | null;
  /** CSS colour at the outer edge of this band. */
  outerColor: string;
  /** CSS colour at the inner edge of this band (or fill colour for core). */
  innerColor: string;
  /** Whether to draw the outer contour stroke for this band. */
  hasOuterStroke: boolean;
}

// ─── Visual spec ──────────────────────────────────────────────────────────────
// Layer A (40–50 dB): blue → purple, outer pronounced stroke
// Layer B (50–60 dB): purple → orange
// Layer C (60–70 dB): orange → red
// Layer D (70+ dB core): red → burgundy fill
export const FOOTPRINT_COLOURS = ['#2563eb', '#7c3aed', '#f97316', '#dc2626', '#7f1d1d'];
const [BLUE, PURPLE, ORANGE, RED, BURGUNDY] = FOOTPRINT_COLOURS;
const BAND_DEFS: BandDef[] = [
  { outerThreshIdx: 0, innerThreshIdx: 1, outerColor: BLUE, innerColor: PURPLE, hasOuterStroke: true  },  // A: blue → purple
  { outerThreshIdx: 1, innerThreshIdx: 2, outerColor: PURPLE, innerColor: ORANGE, hasOuterStroke: false },  // B: purple → orange
  { outerThreshIdx: 2, innerThreshIdx: 3, outerColor: ORANGE, innerColor: RED, hasOuterStroke: false },  // C: orange → red
  { outerThreshIdx: 3, innerThreshIdx: null, outerColor: RED, innerColor: BURGUNDY, hasOuterStroke: false }, // D: red → burgundy core
];

// ─── Cached profile state ──────────────────────────────────────────────────────

interface ProfileState {
  profile: FootprintProfileDto;
  /** Pre-computed sin/cos arrays for each azimuth sample. */
  sinCos: Array<{ sinA: number; cosA: number }>;
  /** Number of azimuth samples. */
  azCount: number;
}

// ─── Leaflet polygon sets for one band ────────────────────────────────────────

interface BandLayer {
  /** Gradient sub-bands (outermost first, innermost last). */
  polygons: L.Polygon[];
  /** Outer contour stroke polyline (only for Band A). */
  stroke: L.Polyline | null;
}

// ─── Reach ahead of and behind the aircraft ───────────────────────────────────

/** How far one level reaches along the axis of the aircraft (metres). */
export interface FootprintReach {
  thresholdDb: number;
  ahead_m:     number;
  behind_m:    number;
}

/** Below this radius the level does not reach the ground: the server answers its smallest radius. */
const MIN_REACH_M = 50;

/** Reach of 50 dB, or of 40 dB for an aircraft too quiet for 50. Null when neither is heard. */
export function footprintReach(profile: FootprintProfileDto): FootprintReach | null {
  for (const level of [50, 40]) {
    const radii = profile.radiiMetersByThresh[profile.thresholdsDb.indexOf(level)];
    if (!radii) continue;
    const ahead_m  = radii[0];
    const behind_m = radii[Math.round(180 / profile.azimuthStepDeg)];
    if (ahead_m >= MIN_REACH_M && behind_m >= MIN_REACH_M) return { thresholdDb: level, ahead_m, behind_m };
  }
  return null;
}

/** "850 m", "2.4 km". */
export function formatReach(metres: number): string {
  return metres < 950 ? `${Math.round(metres / 50) * 50} m` : `${tenth(metres / 1000)} km`;
}

interface ReachLayer {
  reach:  FootprintReach;
  line:   L.Polyline;
  ahead:  L.Marker;
  behind: L.Marker;
}

// ─── Per-aircraft layer state ──────────────────────────────────────────────────

interface AircraftFootprintState {
  icao24:    string;
  bandLayers: BandLayer[];
  reachLayer: ReachLayer | null;
  /** icao24 → cached profile state (keyed by cacheKey). */
  profileState: ProfileState | null;
  /**
   * Altitude (feet) sent with the last successful request. The profile's own
   * altitude is a height above ground, so it cannot be compared with it.
   */
  lastProfileAltFt: number;
  /** Moment of the replay it was computed for (Unix seconds). */
  lastMomentUtc:    number;
  lastRequestMs: number;
  /** Pending HTTP fetch subscription. */
  fetchSub: Subscription | null;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * NoiseFootprintLayerService
 *
 * Renders the noise footprint (40/50/60/70 dB SPL isolines) for the currently
 * selected aircraft on the Leaflet map.
 *
 * All HTTP, cache and render lifecycle events are reported to
 * FootprintDebugService so the debug panel "Footprint" tab can display
 * live stats without any coupling to the UI layer.
 */
@Injectable({ providedIn: 'root' })
export class NoiseFootprintLayerService implements OnDestroy {

  private readonly api      = inject(ApiService);
  private readonly debugSvc = inject(FootprintDebugService);

  private map:               L.Map | null = null;
  private footprintPane:     HTMLElement | null = null;
  private footprintRenderer: L.SVG | null  = null;

  /** icao24 of the currently selected aircraft (null = no selection). */
  readonly selectedIcao = signal<string | null>(null);

  /**
   * Whether the footprint overlay is currently enabled by the user.
   * Exposed as a readonly signal so popup components can bind to it.
   */
  readonly footprintEnabled = signal(false);

  private readonly states       = new Map<string, AircraftFootprintState>();
  private readonly profileCache = new Map<string, ProfileState>();
  private readonly latLngBuffers = new Map<string, L.LatLngTuple[]>();

  // ── Debug counters (kept internal, reflected via debugSvc) ─────────────────
  private _cacheHits    = 0;
  private _cacheMisses  = 0;
  private _reqTotal     = 0;
  private _reqSuccess   = 0;
  private _reqError     = 0;

  /** Time shown by the replay (Unix seconds), null in Live. */
  private moment: (() => number) | null = null;

  /** Live or replay: the footprints of the other one are forgotten. */
  follow(moment: (() => number) | null): void {
    this.deselect();
    for (const icao of [...this.states.keys()]) this.removeAircraftLayers(icao);
    this.states.clear();
    this.moment = moment;
  }

  /** The profile no longer fits: another altitude, or a jump in the replay, maybe to another flight. */
  private outdated(st: AircraftFootprintState, altFt: number): boolean {
    return Math.abs(altFt - st.lastProfileAltFt) >= ALT_RECOMPUTE_THRESHOLD_FT
        || (this.moment !== null && Math.abs(this.moment() - st.lastMomentUtc) > MAX_PROFILE_AGE_S);
  }

  ngOnDestroy(): void {
    this.detach();
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  /**
   * Attach this service to a Leaflet map.  Must be called before any other method.
   * Creates a dedicated pane and SVG renderer for footprint shapes.
   */
  attach(map: L.Map): void {
    this.map = map;

    // Create a dedicated pane between overlayPane (400) and markerPane (600)
    if (!map.getPane('footprintPane')) {
      this.footprintPane = map.createPane('footprintPane');
      this.footprintPane.style.zIndex        = '450';
      this.footprintPane.style.pointerEvents = 'none';
    } else {
      this.footprintPane = map.getPane('footprintPane') ?? null;
    }

    this.footprintRenderer = L.svg({ pane: 'footprintPane' });
    (this.footprintRenderer as any).addTo(map);

    this.debugSvc.patch({ layersAttached: true });
  }

  /**
   * Detach from the map, removing all layers and cleaning up.
   */
  detach(): void {
    this.deselect();
    for (const icao of [...this.states.keys()]) {
      this.removeAircraftLayers(icao);
    }
    this.states.clear();
    this.profileCache.clear();
    this.latLngBuffers.clear();
    this.map = null;
    this.debugSvc.reset();
  }

  // ─── Enable/disable API ────────────────────────────────────────────────────

  /**
   * Set the footprint enabled/disabled state.
   *
   * When disabled:
   *   – all current polygon layers are removed from the map immediately
   *   – the cached profile state is preserved (re-enabling is instant)
   *   – no new backend requests are issued
   */
  setFootprintEnabled(enabled: boolean): void {
    this.footprintEnabled.set(enabled);
    this.debugSvc.patch({
      footprintToggleEnabled: enabled,
      overlayVisible:         false,
      reasonNotVisible:       enabled ? 'loading' : 'toggle off',
    });
    if (!enabled) {
      // Remove visible polygons but keep the profileState cache intact
      this.hideLayersImmediately();
      this._refreshDebugVisibility();
    }
    // Rendering when enabled is triggered externally via select() / update()
  }

  /** Convenience toggle. */
  toggleFootprint(): void {
    this.setFootprintEnabled(!this.footprintEnabled());
  }

  // ─── Selection API ──────────────────────────────────────────────────────────

  /**
   * Select an aircraft.  If footprintEnabled is false, only stores the
   * selection — does NOT fetch or render.
   */
  select(
    icao24:     string,
    lat:        number,
    lon:        number,
    headingDeg: number,
    altFt:      number,
  ): void {
    if (!this.map) return;

    // Switching to a different aircraft → full cleanup of the old one
    const before = this.selectedIcao();
    if (before && before !== icao24) {
      this.removeAircraftLayers(before);
      this.footprintEnabled.set(false);
    }
    this.selectedIcao.set(icao24);

    // Always update the basic debug fields regardless of enabled state
    const state = this.states.get(icao24);
    this.debugSvc.patch({
      selectedIcao24:         icao24,
      footprintToggleEnabled: this.footprintEnabled(),
      currentAltitudeFt:      altFt,
      profileAltitudeFt:      state?.profileState?.profile.profileAltitudeFt ?? null,
      absDeltaFt:             state ? Math.abs(altFt - state.lastProfileAltFt) : null,
      needsRecompute:         !state?.profileState ||
                              Math.abs(altFt - (state?.lastProfileAltFt ?? NaN)) >= ALT_RECOMPUTE_THRESHOLD_FT,
    });

    if (!this.footprintEnabled()) {
      this._refreshDebugVisibility();
      return;
    }

    let st = this.states.get(icao24);
    if (!st) {
      st = { icao24, bandLayers: [], reachLayer: null, profileState: null, lastProfileAltFt: NaN, lastMomentUtc: 0, lastRequestMs: 0, fetchSub: null };
      this.states.set(icao24, st);
    }

    const needsFetch = !st.profileState || this.outdated(st, altFt);

    if (needsFetch) {
      this.fetchProfile(st, icao24, lat, lon, headingDeg, altFt);
    } else {
      this._cacheHits++;
      this._patchCacheDebug(st.profileState);
      this.recreateLayers(st);
      this.applyTransform(st, lat, lon, headingDeg);
      this._refreshDebugVisibility(st);
    }
  }

  /**
   * Deselect: removes all visible layers and clears selection.
   * Resets footprintEnabled to false (default OFF for next aircraft).
   * profileState is preserved for re-selection without a round-trip.
   */
  deselect(): void {
    const selected = this.selectedIcao();
    if (selected) {
      this.hideLayersForAircraft(selected);
      this.selectedIcao.set(null);
    }
    this.footprintEnabled.set(false);
    this.debugSvc.patch({
      selectedIcao24:         null,
      footprintToggleEnabled: false,
      overlayVisible:         false,
      reasonNotVisible:       'no selection',
      polygonsCount:          0,
    });
  }

  /**
   * Called from the animation loop every tick (~80 ms).
   * Only renders when footprintEnabled is true.
   * Also updates altitude / recompute debug fields each tick.
   */
  update(
    lat:        number,
    lon:        number,
    headingDeg: number,
    altFt:      number,
  ): void {
    const selected = this.selectedIcao();
    if (!selected || !this.map) return;

    // Always refresh altitude debug (even when overlay is disabled)
    const state = this.states.get(selected);
    this.debugSvc.patch({
      currentAltitudeFt: altFt,
      profileAltitudeFt: state?.profileState?.profile.profileAltitudeFt ?? null,
      absDeltaFt:        state ? Math.abs(altFt - state.lastProfileAltFt) : null,
      needsRecompute:    !state?.profileState ||
                         Math.abs(altFt - (state?.lastProfileAltFt ?? NaN)) >= ALT_RECOMPUTE_THRESHOLD_FT,
    });

    if (!this.footprintEnabled()) return;
    if (!state) return;

    // The current profile stays on screen, and moves, until the answer is there.
    // Without one, the last request failed: ask again.
    if ((!state.profileState || this.outdated(state, altFt))
        && state.fetchSub?.closed !== false && Date.now() - state.lastRequestMs >= (this.moment ? MIN_REPLAY_REFETCH_MS : MIN_REFETCH_MS)) {
      this.fetchProfile(state, selected, lat, lon, headingDeg, altFt);
    }
    if (!state.profileState) return;

    const t0 = performance.now();
    this.applyTransform(state, lat, lon, headingDeg);
    const elapsed = performance.now() - t0;
    this.debugSvc.patch({ lastRenderUpdateMs: Math.round(elapsed * 100) / 100 });
  }

  removeAircraft(icao24: string): void {
    this.removeAircraftLayers(icao24);
    if (this.selectedIcao() === icao24) {
      this.selectedIcao.set(null);
      this.footprintEnabled.set(false);
      this.debugSvc.patch({
        selectedIcao24:         null,
        footprintToggleEnabled: false,
        overlayVisible:         false,
        reasonNotVisible:       'no selection',
        polygonsCount:          0,
      });
    }
  }

  /**
   * Clears the in-memory profile cache and resets cache counters.
   * Forces the next render tick to re-fetch the profile from the backend.
   * UI-only helper: called by the "Force recompute" button in the debug panel.
   */
  clearProfileCache(): void {
    this.profileCache.clear();
    this._cacheHits   = 0;
    this._cacheMisses = 0;
    // Also invalidate each aircraft's profileState so the next update triggers a fetch
    for (const st of this.states.values()) {
      st.profileState     = null;
      st.lastProfileAltFt = NaN;
    }
    this.debugSvc.patch({
      cacheEntriesCount: 0,
      cacheHits:         0,
      cacheMisses:       0,
      cacheHitRatePct:   null,
      activeCacheKey:    null,
      profileAgeSeconds: null,
      needsRecompute:    true,
    });
  }

  // ─── Private: hide without clearing profile cache ──────────────────────────

  /**
   * Remove all visible polygon/polyline layers from the map but keep
   * profileState intact in the states map so re-enabling is instant.
   */
  private hideLayersImmediately(): void {
    for (const state of this.states.values()) {
      this.hideLayersForAircraft(state.icao24);
    }
  }

  /**
   * Remove visual Leaflet layers for ONE aircraft without deleting its state entry.
   * profileState and lastProfileAltFt are preserved for fast re-selection.
   */
  private hideLayersForAircraft(icao24: string): void {
    const state = this.states.get(icao24);
    if (!state) return;
    for (const band of state.bandLayers) {
      for (const poly of band.polygons) poly.remove();
      band.stroke?.remove();
    }
    state.bandLayers = [];
    this.removeReach(state);
    state.fetchSub?.unsubscribe();
    state.fetchSub = null;
    this.debugSvc.patch({ polygonsCount: 0 });
  }

  // ─── Private: fetch & render ───────────────────────────────────────────────

  private fetchProfile(
    state:      AircraftFootprintState,
    icao24:     string,
    lat:        number,
    lon:        number,
    headingDeg: number,
    altFt:      number,
  ): void {
    // Guard: never fetch when disabled
    if (!this.footprintEnabled()) return;

    state.fetchSub?.unsubscribe();
    state.fetchSub = null;

    // Build the request URL exactly as ApiService does, for debug display
    const at = this.moment ? Math.floor(this.moment()) : null;
    const requestUrl = at !== null ? `/api/history/footprint?icao24=${encodeURIComponent(icao24)}&at=${at}`
      : `/api/traffic/${encodeURIComponent(icao24)}/footprint-profile?altFt=${Math.round(altFt)}`;
    const startMs    = Date.now();

    this._reqTotal++;
    this.debugSvc.patch({
      lastRequestUrl:      requestUrl,
      requestState:        'loading',
      lastRequestStartUtc: new Date(startMs).toISOString(),
      lastResponseUtc:     null,
      lastLatencyMs:       null,
      lastHttpStatus:      null,
      lastErrorMessage:    null,
      requestsTotal:       this._reqTotal,
      reasonNotVisible:    'loading',
    });

    state.lastRequestMs = Date.now();
    state.fetchSub = (at !== null ? this.api.getHistoryFootprint(icao24, at) : this.api.getFootprintProfile(icao24, altFt))
      .pipe(
        catchError((err: unknown) => {
          const responseMs = Date.now();
          this._reqError++;
          this.debugSvc.patch({
            requestState:     'error',
            lastResponseUtc:  new Date(responseMs).toISOString(),
            lastLatencyMs:    responseMs - startMs,
            lastHttpStatus:   err instanceof HttpErrorResponse ? err.status : null,
            lastErrorMessage: err instanceof HttpErrorResponse
              ? `HTTP ${err.status}: ${err.statusText}`
              : String(err),
            requestsError:    this._reqError,
            overlayVisible:   false,
            reasonNotVisible: 'error',
          });
          return of(null);
        })
      )
      .subscribe(dto => {
        state.fetchSub = null;
        if (!dto) return;
        if (this.selectedIcao() !== icao24) return;
        if (!this.footprintEnabled()) {
          this.debugSvc.patch({ requestState: 'idle', reasonNotVisible: 'toggle off' });
          return;
        }

        const responseMs = Date.now();
        this._reqSuccess++;

        // Cache hit/miss tracking
        let ps = this.profileCache.get(dto.cacheKey);
        if (!ps) {
          ps = this.buildProfileState(dto);
          this.profileCache.set(dto.cacheKey, ps);
          this._cacheMisses++;
        } else {
          this._cacheHits++;
        }

        state.profileState     = ps;
        state.lastProfileAltFt = altFt;
        state.lastMomentUtc    = at ?? 0;

        // Profile age
        const profileAgeSeconds = dto.computedAtUtc
          ? Math.max(0, Math.round((Date.now() - new Date(dto.computedAtUtc).getTime()) / 1000))
          : null;

        this.debugSvc.patch({
          requestState:       'success',
          lastResponseUtc:    new Date(responseMs).toISOString(),
          lastLatencyMs:      responseMs - startMs,
          lastHttpStatus:     200,
          requestsSuccess:    this._reqSuccess,
          cacheEntriesCount:  this.profileCache.size,
          cacheHits:          this._cacheHits,
          cacheMisses:        this._cacheMisses,
          cacheHitRatePct:    this._hitRate(),
          activeCacheKey:     dto.cacheKey,
          profileAgeSeconds,
          profileAltitudeFt:  dto.profileAltitudeFt,
          absDeltaFt:         0,
          needsRecompute:     false,
          // ── Orientation / physics model info ────────────────────────────
          orientationMode:       dto.orientationMode       ?? 'body-frame',
        });

        this.recreateLayers(state);
        this.applyTransform(state, lat, lon, headingDeg);
        this._refreshDebugVisibility(state);
      });
  }

  /**
   * Build pre-computed sin/cos lookup for all azimuth samples.
   */
  private buildProfileState(dto: FootprintProfileDto): ProfileState {
    const azCount = dto.radiiMetersByThresh[0].length;
    const sinCos: Array<{ sinA: number; cosA: number }> = new Array(azCount);
    for (let az = 0; az < azCount; az++) {
      const azRad = (az * dto.azimuthStepDeg) * (Math.PI / 180.0);
      sinCos[az] = { sinA: Math.sin(azRad), cosA: Math.cos(azRad) };
    }
    return { profile: dto, sinCos, azCount };
  }

  /**
   * (Re-)create the full set of Leaflet polygon layers for the given aircraft state.
   * Removes any old layers first.
   */
  private recreateLayers(state: AircraftFootprintState): void {
    if (!this.map || !state.profileState) return;

    // Remove old layers
    for (const band of state.bandLayers) {
      for (const poly of band.polygons) poly.remove();
      band.stroke?.remove();
    }
    state.bandLayers = [];
    this.removeReach(state);

    const { profile, azCount } = state.profileState;
    const N = FOOTPRINT_GRADIENT_STEPS_PER_BAND;
    let totalPolygons = 0;

    for (const bandDef of BAND_DEFS) {
      const polygons: L.Polygon[] = [];
      let   stroke: L.Polyline | null = null;

      // Determine outer/inner threshold radius arrays
      const outerRadii = profile.radiiMetersByThresh[bandDef.outerThreshIdx];
      const innerRadii = bandDef.innerThreshIdx !== null
        ? profile.radiiMetersByThresh[bandDef.innerThreshIdx]
        : null;

      // Draw N gradient steps: from outer edge to inner edge of this band
      for (let step = 0; step < N; step++) {
        const t0 = step / N;   // fraction along band for outer sub-ring
        const t1 = (step + 1) / N;   // fraction along band for inner sub-ring

        // Interpolate colour between outerColor and innerColor
        const color   = this.lerpColor(bandDef.outerColor, bandDef.innerColor, (t0 + t1) / 2);
        const opacity = 0.25 + 0.15 * ((step + 1) / N);  // slightly more opaque inward
        const isCore  = bandDef.innerThreshIdx === null && step === N - 1;

        // Placeholder LatLng array (will be filled by applyTransform)
        const placeholderLatLngs: L.LatLngTuple[] = new Array(azCount).fill([0, 0] as L.LatLngTuple);

        const poly = L.polygon(placeholderLatLngs, {
          color:       'transparent',
          fillColor:   color,
          fillOpacity: isCore ? opacity + 0.05 : opacity,
          weight:      0,
          interactive: false,
          pane:        'footprintPane',
          renderer:    this.footprintRenderer ?? undefined,
        }).addTo(this.map);

        polygons.push(poly);
        totalPolygons++;

        // Store the radii-interpolation info per polygon as a property for applyTransform
        (poly as any)._footprintStep = {
          t0, t1, outerRadii, innerRadii,
          bandOuterRadii: outerRadii,
          bandInnerRadii: innerRadii,
          step, N,
          hasCore: bandDef.innerThreshIdx === null,
        };
      }

      // Outer contour stroke for Band A only
      if (bandDef.hasOuterStroke) {
        const strokeLatLngs: L.LatLngTuple[] = new Array(azCount + 1).fill([0, 0] as L.LatLngTuple);
        stroke = L.polyline(strokeLatLngs, {
          color:       '#1e3a8a',
          weight:      2.5,
          opacity:     0.85,
          interactive: false,
          pane:        'footprintPane',
          renderer:    this.footprintRenderer ?? undefined,
        }).addTo(this.map);
        (stroke as any)._footprintOuterRadii = outerRadii;
      }

      state.bandLayers.push({ polygons, stroke });
    }
    state.reachLayer = this.createReach(profile);

    this.debugSvc.patch({
      polygonsCount:       totalPolygons,
      verticesPerPolygon:  azCount,
    });
  }

  /**
   * Apply a translate + rotate transform: moves all polygons to match
   * the current aircraft position (lat, lon) and heading.
   *
   * The profile is stored in BODY FRAME (azimuth 0° = nose, 180° = tail).
   * We rotate the body-frame unit vectors by headingDeg to obtain world-frame
   * (East/North) displacement vectors:
   *   dxWorld = sin(az) * cos(H) + cos(az) * sin(H)   [East component]
   *   dyWorld = cos(az) * cos(H) − sin(az) * sin(H)   [North component]
   * This places the tail (az=180°) behind the direction of travel.
   *
   * Does NOT create new LatLng objects — reuses pre-allocated arrays.
   */
  private applyTransform(
    state:      AircraftFootprintState,
    lat:        number,
    lon:        number,
    headingDeg: number,
  ): void {
    if (!state.profileState) return;

    const { sinCos, azCount } = state.profileState;
    const headingRad = headingDeg * (Math.PI / 180.0);
    const cosH = Math.cos(headingRad);
    const sinH = Math.sin(headingRad);

    // Flat-earth conversion factors at aircraft latitude
    const latRad     = lat * (Math.PI / 180.0);
    const cosLat     = Math.cos(latRad);
    const mPerDegLat = (Math.PI / 180.0) * EARTH_RADIUS_M;
    const mPerDegLon = (Math.PI / 180.0) * EARTH_RADIUS_M * cosLat;

    for (const bandLayer of state.bandLayers) {
      for (const poly of bandLayer.polygons) {
        const info = (poly as any)._footprintStep as {
          t0: number; t1: number;
          outerRadii: number[]; innerRadii: number[] | null;
          step: number; N: number; hasCore: boolean;
        };
        if (!info) continue;

        const { t0, outerRadii, innerRadii, step, N, hasCore } = info;
        const ringLatLngs: L.LatLngTuple[] = [];

        for (let az = 0; az < azCount; az++) {
          const { sinA, cosA } = sinCos[az];
          // Rotate body-frame unit vector to world frame (East/North)
          const dxUnit = sinA * cosH + cosA * sinH;   // East
          const dyUnit = cosA * cosH - sinA * sinH;   // North

          const outerR = outerRadii[az];
          const innerR = innerRadii
            ? innerRadii[az]
            : (hasCore && step === N - 1 ? 0.0 : outerRadii[az] * (1 - 1 / N));

          const r    = outerR + (innerR - outerR) * t0;
          const dx_m = dxUnit * r;
          const dy_m = dyUnit * r;

          ringLatLngs.push([lat + dy_m / mPerDegLat, lon + dx_m / mPerDegLon]);
        }

        poly.setLatLngs(ringLatLngs);
      }

      // Update outer contour stroke
      if (bandLayer.stroke) {
        const outerRadii = (bandLayer.stroke as any)._footprintOuterRadii as number[];
        const strokeLatLngs: L.LatLngTuple[] = [];

        for (let az = 0; az <= azCount; az++) {
          const azIdx = az % azCount;
          const { sinA, cosA } = sinCos[azIdx];
          // Rotate body-frame unit vector to world frame
          const dxUnit = sinA * cosH + cosA * sinH;
          const dyUnit = cosA * cosH - sinA * sinH;
          const r      = outerRadii[azIdx];
          strokeLatLngs.push([lat + dyUnit * r / mPerDegLat, lon + dxUnit * r / mPerDegLon]);
        }

        bandLayer.stroke.setLatLngs(strokeLatLngs);
      }
    }

    if (state.reachLayer) {
      const { reach, line, ahead, behind } = state.reachLayer;
      const at = (metres: number): L.LatLngTuple => [lat + cosH * metres / mPerDegLat, lon + sinH * metres / mPerDegLon];
      const front = at(reach.ahead_m), rear = at(-reach.behind_m);
      line.setLatLngs([front, rear]);
      ahead.setLatLng(front);
      behind.setLatLng(rear);
    }

    // Report rotation applied in debug panel
    this.debugSvc.patch({ rotationDegApplied: headingDeg });
  }

  /** Line along the axis of the aircraft, with the distance written at both ends. */
  private createReach(profile: FootprintProfileDto): ReachLayer | null {
    const reach = footprintReach(profile);
    if (!reach || !this.map) return null;

    const line = L.polyline([[0, 0], [0, 0]], {
      color: '#fff', weight: 2, opacity: 0.9, dashArray: '5 5', interactive: false,
      pane: 'footprintPane', renderer: this.footprintRenderer ?? undefined,
    }).addTo(this.map);
    const label = (side: string, metres: number) => L.marker([0, 0], {
      interactive: false, keyboard: false, pane: 'footprintPane',
      icon: L.divIcon({
        className: 'footprint-reach', iconSize: [0, 0],
        html: `<span><b>${formatReach(metres)}</b> ${side} · ${reach.thresholdDb} dB</span>`,
      }),
    }).addTo(this.map!);
    return { reach, line, ahead: label('ahead', reach.ahead_m), behind: label('behind', reach.behind_m) };
  }

  private removeReach(state: AircraftFootprintState): void {
    const layer = state.reachLayer;
    layer?.line.remove();
    layer?.ahead.remove();
    layer?.behind.remove();
    state.reachLayer = null;
  }

  /**
   * Remove all Leaflet layers for an aircraft and clean up state.
   */
  private removeAircraftLayers(icao24: string): void {
    const state = this.states.get(icao24);
    if (!state) return;

    for (const band of state.bandLayers) {
      for (const poly of band.polygons) poly.remove();
      band.stroke?.remove();
    }
    this.removeReach(state);
    state.fetchSub?.unsubscribe();
    state.fetchSub   = null;
    state.bandLayers = [];
    this.states.delete(icao24);
  }

  // ─── Debug helpers ─────────────────────────────────────────────────────────

  private _hitRate(): number | null {
    const total = this._cacheHits + this._cacheMisses;
    return total === 0 ? null : Math.round((this._cacheHits / total) * 1000) / 10;
  }

  private _patchCacheDebug(ps: ProfileState | null): void {
    const profileAgeSeconds = ps?.profile?.computedAtUtc
      ? Math.max(0, Math.round((Date.now() - new Date(ps.profile.computedAtUtc).getTime()) / 1000))
      : null;
    this.debugSvc.patch({
      cacheEntriesCount: this.profileCache.size,
      cacheHits:         this._cacheHits,
      cacheMisses:       this._cacheMisses,
      cacheHitRatePct:   this._hitRate(),
      activeCacheKey:    ps?.profile?.cacheKey ?? null,
      profileAgeSeconds,
    });
  }

  /** Re-evaluate and push the overlayVisible / reasonNotVisible fields. */
  private _refreshDebugVisibility(state?: AircraftFootprintState): void {
    const hasPolygons = (state?.bandLayers?.length ?? 0) > 0;
    const enabled     = this.footprintEnabled();
    const hasProfile  = !!state?.profileState;

    let reasonNotVisible = '';
    let overlayVisible   = false;

    if (!this.selectedIcao()) {
      reasonNotVisible = 'no selection';
    } else if (!enabled) {
      reasonNotVisible = 'toggle off';
    } else if (!hasProfile) {
      reasonNotVisible = 'loading';
    } else if (!hasPolygons) {
      reasonNotVisible = 'loading';
    } else {
      overlayVisible   = true;
      reasonNotVisible = '';
    }

    this.debugSvc.patch({ overlayVisible, reasonNotVisible });
  }

  // ─── Colour interpolation ──────────────────────────────────────────────────

  /**
   * Linear interpolation between two CSS hex colours.
   * @param c0 Start colour (#rrggbb).
   * @param c1 End colour (#rrggbb).
   * @param t  Fraction [0, 1].
   */
  private lerpColor(c0: string, c1: string, t: number): string {
    const r0 = parseInt(c0.slice(1, 3), 16);
    const g0 = parseInt(c0.slice(3, 5), 16);
    const b0 = parseInt(c0.slice(5, 7), 16);
    const r1 = parseInt(c1.slice(1, 3), 16);
    const g1 = parseInt(c1.slice(3, 5), 16);
    const b1 = parseInt(c1.slice(5, 7), 16);
    const r  = Math.round(r0 + (r1 - r0) * t);
    const g  = Math.round(g0 + (g1 - g0) * t);
    const b  = Math.round(b0 + (b1 - b0) * t);
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  }
}

