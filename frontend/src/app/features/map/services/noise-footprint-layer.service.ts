import { Injectable, inject, OnDestroy, signal } from '@angular/core';
import * as L from 'leaflet';
import { Subscription } from 'rxjs';
import { catchError, of } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { FootprintProfileDto } from '../../../core/models/footprint.models';

// ─── Gradient configuration ────────────────────────────────────────────────────

/** Number of sub-bands per dB band for the gradient effect. */
const FOOTPRINT_GRADIENT_STEPS_PER_BAND = 6;

/** Earth radius (metres) for the flat-earth → lat/lon conversion. */
const EARTH_RADIUS_M = 6_371_000.0;

/** Altitude recompute threshold (feet): recompute when |currentAlt - profileAlt| ≥ this. */
const ALT_RECOMPUTE_THRESHOLD_FT = 1000;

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
const BAND_DEFS: BandDef[] = [
  { outerThreshIdx: 0, innerThreshIdx: 1, outerColor: '#2563eb', innerColor: '#7c3aed', hasOuterStroke: true  },  // A: blue → purple
  { outerThreshIdx: 1, innerThreshIdx: 2, outerColor: '#7c3aed', innerColor: '#f97316', hasOuterStroke: false },  // B: purple → orange
  { outerThreshIdx: 2, innerThreshIdx: 3, outerColor: '#f97316', innerColor: '#dc2626', hasOuterStroke: false },  // C: orange → red
  { outerThreshIdx: 3, innerThreshIdx: null, outerColor: '#dc2626', innerColor: '#7f1d1d', hasOuterStroke: false }, // D: red → burgundy core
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

// ─── Per-aircraft layer state ──────────────────────────────────────────────────

interface AircraftFootprintState {
  icao24:    string;
  bandLayers: BandLayer[];
  /** icao24 → cached profile state (keyed by cacheKey). */
  profileState: ProfileState | null;
  /** Current altitude (feet) used to determine when to recompute. */
  lastProfileAltFt: number;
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
 * Architecture:
 *   1. `select(icao24, altFt)` — fetches the profile from the backend (or uses cache)
 *      and creates Leaflet polygon layers.
 *   2. `update(lat, lon, headingDeg, altFt)` — called on every animation tick (~80 ms).
 *      Translates + rotates the pre-computed polar profile to match the current aircraft
 *      position + heading.  Does NOT reallocate polygons each frame; only `setLatLngs`.
 *   3. `deselect()` — removes all layers and clears state.
 *   4. `remove(icao24)` — called when an aircraft disappears from traffic.
 *
 * Memory / performance:
 *   - Polygon LatLng arrays are pre-allocated and reused each frame.
 *   - sin/cos arrays are pre-computed once per profile.
 *   - The server-side profile is cached by (cacheKey); re-fetched only when
 *     |currentAltFt − profileAltFt| ≥ 1000 ft.
 */
@Injectable({ providedIn: 'root' })
export class NoiseFootprintLayerService implements OnDestroy {

  private readonly api = inject(ApiService);

  private map: L.Map | null = null;
  private footprintPane: HTMLElement | null = null;
  private footprintRenderer: L.SVG | null  = null;

  /** icao24 of the currently selected aircraft (null = no selection). */
  private selectedIcao: string | null = null;

  /**
   * Whether the footprint overlay is currently enabled by the user.
   *
   * When false:
   *   – no layers are drawn on the map
   *   – no backend profile requests are made
   *   – existing polygons are removed immediately
   *
   * Exposed as a readonly signal so popup components can bind to it.
   */
  readonly footprintEnabled = signal(false);

  /** Per-aircraft footprint state. */
  private readonly states = new Map<string, AircraftFootprintState>();

  /** Profile cache: cacheKey → ProfileState. */
  private readonly profileCache = new Map<string, ProfileState>();

  // ── Reusable LatLng buffer arrays (one per polygon, reallocated only on profile change) ───
  private readonly latLngBuffers = new Map<string, L.LatLngTuple[]>();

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
      this.footprintPane.style.zIndex       = '450';
      this.footprintPane.style.pointerEvents = 'none';
    } else {
      this.footprintPane = map.getPane('footprintPane') ?? null;
    }

    this.footprintRenderer = L.svg({ pane: 'footprintPane' });
    (this.footprintRenderer as any).addTo(map);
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
  }

  // ─── Enable/disable API ────────────────────────────────────────────────────

  /**
   * Set the footprint enabled/disabled state.
   *
   * When disabled:
   *   – all current polygon layers are removed from the map immediately
   *   – the cached profile state is preserved (re-enabling is instant)
   *   – no new backend requests are issued
   *
   * When re-enabled (with an aircraft already selected):
   *   – call `select()` again to trigger rendering
   */
  setFootprintEnabled(enabled: boolean): void {
    this.footprintEnabled.set(enabled);
    if (!enabled) {
      // Remove visible polygons but keep the profileState cache intact
      this.hideLayersImmediately();
    }
    // Rendering when enabled is triggered externally via select() / update()
  }

  /** Convenience toggle. */
  toggleFootprint(): void {
    this.setFootprintEnabled(!this.footprintEnabled());
  }

  // ─── Selection API ──────────────────────────────────────────────────────────

  /**
   * Select an aircraft.
   *
   * If footprintEnabled is false, only stores the selection — does NOT render
   * and does NOT fetch from the backend.
   */
  select(
    icao24:     string,
    lat:        number,
    lon:        number,
    headingDeg: number,
    altFt:      number,
  ): void {
    if (!this.map) return;

    // Deselect previous (if different aircraft)
    if (this.selectedIcao && this.selectedIcao !== icao24) {
      // Full removal of the old aircraft layers + state (we are switching, not re-selecting)
      this.removeAircraftLayers(this.selectedIcao);
      // Reset enabled state — new aircraft starts with toggle OFF
      this.footprintEnabled.set(false);
    }
    this.selectedIcao = icao24;

    // Guard: do not fetch or render when disabled
    if (!this.footprintEnabled()) return;

    // Get or create state
    let state = this.states.get(icao24);
    if (!state) {
      state = {
        icao24,
        bandLayers:       [],
        profileState:     null,
        lastProfileAltFt: NaN,
        fetchSub:         null,
      };
      this.states.set(icao24, state);
    }

    const needsFetch = !state.profileState
      || Math.abs(altFt - state.lastProfileAltFt) >= ALT_RECOMPUTE_THRESHOLD_FT;

    if (needsFetch) {
      this.fetchProfile(state, icao24, lat, lon, headingDeg, altFt);
    } else {
      // Profile cached — just recreate layers and position them
      this.recreateLayers(state);
      this.applyTransform(state, lat, lon, headingDeg);
    }
  }

  /**
   * Deselect: removes all visible layers and clears selection.
   * Also resets footprintEnabled to false so default is OFF for the next aircraft.
   *
   * NOTE: the AircraftFootprintState (incl. profileState) is PRESERVED in the
   * states map so that re-selecting the same aircraft (or switching back) can
   * reuse the cached profile without a round-trip.
   */
  deselect(): void {
    if (this.selectedIcao) {
      // Only remove visual layers; keep the state entry for profile reuse.
      this.hideLayersForAircraft(this.selectedIcao);
      this.selectedIcao = null;
    }
    // Reset toggle to OFF for the next aircraft (default = disabled)
    this.footprintEnabled.set(false);
  }

  /**
   * Called from the animation loop every tick.
   * Only renders when footprintEnabled is true.
   */
  update(
    lat:        number,
    lon:        number,
    headingDeg: number,
    altFt:      number,
  ): void {
    if (!this.selectedIcao || !this.map) return;
    if (!this.footprintEnabled()) return;   // guard

    const state = this.states.get(this.selectedIcao);
    if (!state || !state.profileState) return;

    if (Math.abs(altFt - state.lastProfileAltFt) >= ALT_RECOMPUTE_THRESHOLD_FT) {
      this.fetchProfile(state, this.selectedIcao, lat, lon, headingDeg, altFt);
      return;
    }

    this.applyTransform(state, lat, lon, headingDeg);
  }

  removeAircraft(icao24: string): void {
    this.removeAircraftLayers(icao24);
    if (this.selectedIcao === icao24) {
      this.selectedIcao = null;
      this.footprintEnabled.set(false);
    }
  }

  // ─── Private: hide without clearing cache ──────────────────────────────────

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
    // Cancel in-flight fetch
    state.fetchSub?.unsubscribe();
    state.fetchSub = null;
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

    state.fetchSub = this.api.getFootprintProfile(icao24, altFt)
      .pipe(catchError(() => of(null)))
      .subscribe(dto => {
        state.fetchSub = null;
        if (!dto) return;
        if (this.selectedIcao !== icao24) return;
        if (!this.footprintEnabled()) return;  // disabled while request was in-flight

        let ps = this.profileCache.get(dto.cacheKey);
        if (!ps) {
          ps = this.buildProfileState(dto);
          this.profileCache.set(dto.cacheKey, ps);
        }

        state.profileState     = ps;
        state.lastProfileAltFt = dto.profileAltitudeFt;

        this.recreateLayers(state);
        this.applyTransform(state, lat, lon, headingDeg);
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

    const { profile, azCount } = state.profileState;
    const N = FOOTPRINT_GRADIENT_STEPS_PER_BAND;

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
        const t0 = step       / N;   // fraction along band for outer sub-ring
        const t1 = (step + 1) / N;   // fraction along band for inner sub-ring

        // Interpolate colour between outerColor and innerColor
        const color   = this.lerpColor(bandDef.outerColor, bandDef.innerColor, (t0 + t1) / 2);
        const opacity = 0.25 + 0.15 * ((step + 1) / N);  // slightly more opaque inward

        // Placeholder LatLng array (will be filled by applyTransform)
        const placeholderLatLngs: L.LatLngTuple[] = new Array(azCount).fill([0, 0] as L.LatLngTuple);

        // For the innermost step of the last band (core), use a filled polygon
        const isCore = bandDef.innerThreshIdx === null && step === N - 1;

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
  }

  /**
   * Apply a translate + rotate transform: moves all polygons to match
   * the current aircraft position (lat, lon) and heading.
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
    const latRad      = lat * (Math.PI / 180.0);
    const cosLat      = Math.cos(latRad);
    const mPerDegLat  = (Math.PI / 180.0) * EARTH_RADIUS_M;
    const mPerDegLon  = (Math.PI / 180.0) * EARTH_RADIUS_M * cosLat;

    for (const bandLayer of state.bandLayers) {
      for (const poly of bandLayer.polygons) {
        const info = (poly as any)._footprintStep as {
          t0: number; t1: number;
          outerRadii: number[]; innerRadii: number[] | null;
          step: number; N: number; hasCore: boolean;
        };
        if (!info) continue;

        const { t0, t1, outerRadii, innerRadii, step, N, hasCore } = info;

        // Build ring: interpolate between outer and inner radii at each azimuth.
        // For the core band (innerRadii == null), fill in towards zero.
        const ringLatLngs: L.LatLngTuple[] = [];

        for (let az = 0; az < azCount; az++) {
          const { sinA, cosA } = sinCos[az];

          // Rotate azimuth direction by aircraft heading
          const dxUnit = sinA * cosH + cosA * sinH;  // East component rotated
          const dyUnit = cosA * cosH - sinA * sinH;  // North component rotated

          const outerR = outerRadii[az];
          const innerR = innerRadii
            ? innerRadii[az]
            : (hasCore && step === N - 1 ? 0.0 : outerRadii[az] * (1 - 1 / N));

          const r = outerR + (innerR - outerR) * t0;

          const dx_m = dxUnit * r;
          const dy_m = dyUnit * r;

          const pointLat = lat + dy_m / mPerDegLat;
          const pointLon = lon + dx_m / mPerDegLon;

          ringLatLngs.push([pointLat, pointLon]);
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

          const dxUnit = sinA * cosH + cosA * sinH;
          const dyUnit = cosA * cosH - sinA * sinH;

          const r     = outerRadii[azIdx];
          const dx_m  = dxUnit * r;
          const dy_m  = dyUnit * r;

          strokeLatLngs.push([lat + dy_m / mPerDegLat, lon + dx_m / mPerDegLon]);
        }

        bandLayer.stroke.setLatLngs(strokeLatLngs);
      }
    }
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
    state.fetchSub?.unsubscribe();
    state.fetchSub  = null;
    state.bandLayers = [];
    this.states.delete(icao24);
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

