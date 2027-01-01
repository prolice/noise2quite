import { Injectable, computed, signal } from '@angular/core';
import * as L from 'leaflet';
import {
  BasemapDef,
  BasemapId,
  BasemapLook,
  MapSettings,
  BASEMAP_LOOKS,
  BASEMAP_REGISTRY,
  DEFAULT_BASEMAP_ID,
  DEFAULT_MAP_SETTINGS,
  getBasemapById,
} from '../models/basemap.models';
import { CachedTileLayer, TileCache } from './tile-cache';

const STORAGE_KEY = 'n2q_map_settings';

const MIN_OPACITY = 0.20;
const MAX_OPACITY = 1.00;

/**
 * Manages basemap selection, default basemap, opacity, and persistence.
 *
 * Usage (inside MapComponent):
 *   1) ngAfterViewInit → basemapSvc.attach(map)
 *   2) basemapSvc.setCurrentBasemap(id)       ← switch live
 *   3) basemapSvc.setDefaultBasemap(id)       ← change startup default
 *   4) basemapSvc.setBasemapOpacity(0.7)      ← live fade
 *   5) basemapSvc.setCurrentAsDefault()       ← convenience button
 *   6) basemapSvc.resetSettings()             ← reset all to defaults
 *
 * All settings are persisted to localStorage automatically.
 */
@Injectable({ providedIn: 'root' })
export class BasemapService {

  // ── Public readonly state (reactive, for template binding) ─────────────────

  /** Full registry for the settings dropdown. */
  readonly registry: BasemapDef[] = BASEMAP_REGISTRY;
  readonly looks = BASEMAP_LOOKS;

  /** Currently applied basemap id. */
  readonly currentBasemapId = signal<BasemapId>(this._settings().currentBasemapId);

  /** Default basemap id (used on next cold start). */
  readonly defaultBasemapId = signal<BasemapId>(this._settings().defaultBasemapId);

  /** Current tile opacity (0.20–1.00). */
  readonly basemapOpacity = signal<number>(this._settings().basemapOpacity);

  /** Normal, light, gray, dark… */
  readonly basemapLook = signal<BasemapLook>(this._settings().basemapLook);

  /** Look asked by a layer that needs another background, for as long as it is shown. Never saved. */
  private readonly lent = signal<BasemapLook | null>(null);
  readonly shownLook = computed(() => this.lent() ?? this.basemapLook());
  lend(look: BasemapLook | null): void { this.lent.set(look); this._applyLook(); }

  // ── Private Leaflet state ──────────────────────────────────────────────────
  private _map:       L.Map | null        = null;
  private _baseLayer: L.TileLayer | null  = null;
  private readonly _tiles = new TileCache();

  // ── Attach / detach ────────────────────────────────────────────────────────

  /**
   * Wire up to the Leaflet map instance.
   * Call this once in ngAfterViewInit, AFTER L.map() is created.
   * Immediately applies the persisted (or default) basemap + opacity.
   */
  attach(map: L.Map): void {
    this._map = map;
    const s = this._settings();
    // Startup rule: use currentBasemapId if set, else defaultBasemapId
    const id = s.currentBasemapId ?? s.defaultBasemapId ?? DEFAULT_BASEMAP_ID;
    this._applyBasemap(id, s.basemapOpacity);
    this._applyLook();
  }

  // ── Settings API ───────────────────────────────────────────────────────────

  /**
   * Switch the currently displayed basemap.
   * Applies immediately to the map; persists the new id.
   */
  setCurrentBasemap(id: BasemapId): void {
    if (id === this.currentBasemapId() && this._baseLayer) return;
    console.log(`[Basemap] switch → ${id}`);
    this.currentBasemapId.set(id);
    this._persist({ currentBasemapId: id });
    this._applyBasemap(id, this.basemapOpacity());
  }

  /**
   * Set which basemap is applied when the user has no persisted current choice
   * (i.e. on a fresh load / after resetSettings).
   */
  setDefaultBasemap(id: BasemapId): void {
    this.defaultBasemapId.set(id);
    this._persist({ defaultBasemapId: id });
  }

  /** Promote the current basemap to also be the default. */
  setCurrentAsDefault(): void {
    this.setDefaultBasemap(this.currentBasemapId());
  }

  /**
   * Change tile layer opacity live (0.20–1.00).
   * Clamps the value and persists it.
   */
  setBasemapOpacity(raw: number): void {
    const opacity = Math.min(MAX_OPACITY, Math.max(MIN_OPACITY, raw));
    console.log(`[Basemap] opacity → ${opacity}`);
    this.basemapOpacity.set(opacity);
    this._persist({ basemapOpacity: opacity });
    this._baseLayer?.setOpacity(opacity);
  }

  /** Change how the map pictures look, for every basemap; persists the choice. */
  setBasemapLook(look: BasemapLook): void {
    this.basemapLook.set(look);
    this.lent.set(null);   // the last choice wins
    this._persist({ basemapLook: look });
    this._applyLook();
  }

  /** Reset all basemap settings to factory defaults. */
  resetSettings(): void {
    console.log('[Basemap] reset settings');
    this.currentBasemapId.set(DEFAULT_MAP_SETTINGS.currentBasemapId);
    this.defaultBasemapId.set(DEFAULT_MAP_SETTINGS.defaultBasemapId);
    this.basemapOpacity.set(DEFAULT_MAP_SETTINGS.basemapOpacity);
    this.basemapLook.set(DEFAULT_MAP_SETTINGS.basemapLook);
    this._saveAll(DEFAULT_MAP_SETTINGS);
    this._applyLook();
    this._applyBasemap(DEFAULT_MAP_SETTINGS.currentBasemapId, DEFAULT_MAP_SETTINGS.basemapOpacity);
  }

  /** Returns a display label for a given id (safe fallback). */
  labelFor(id: string): string {
    return getBasemapById(id)?.uiLabel ?? id;
  }

  /** The filters are in styles.scss: they change the pictures only, not what is drawn over them. */
  private _applyLook(): void {
    if (this._map) this._map.getContainer().dataset['basemap'] = this.shownLook();
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private _applyBasemap(id: string, opacity: number): void {
    if (!this._map) return;

    const def: BasemapDef =
      getBasemapById(id) ?? getBasemapById(DEFAULT_BASEMAP_ID)!;

    // Remove existing base layer
    if (this._baseLayer) {
      this._baseLayer.remove();
      this._baseLayer = null;
    }

    // Resolve {scale} placeholder for Retina
    const url = def.supportsScale2x
      ? def.urlTemplate.replace('{scale}', L.Browser.retina ? '@2x' : '')
      : def.urlTemplate;

    console.log(`[Basemap] applying "${def.id}"`);

    // Build Leaflet TileLayer options
    const opts: L.TileLayerOptions = {
      attribution: def.attributionHtml,
      opacity:     Math.min(MAX_OPACITY, Math.max(MIN_OPACITY, opacity)),
    };
    if (def.minZoom !== undefined) opts.minZoom = def.minZoom;
    if (def.maxZoom !== undefined) opts.maxZoom = def.maxZoom;
    if (def.subdomains?.length)    opts.subdomains = def.subdomains;

    this._baseLayer = new CachedTileLayer(url, opts, this._tiles);

    // Add to map then push behind all overlays (tilePane is lowest by default;
    // bringToBack is an explicit safety measure in case anything else was added).
    this._baseLayer.addTo(this._map);
    this._baseLayer.bringToBack();
  }

  // ── Persistence ────────────────────────────────────────────────────────────

  /** Load the full settings object from localStorage (with safe fallbacks). */
  private _settings(): MapSettings {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<MapSettings>;
        return {
          currentBasemapId: this._validId(parsed.currentBasemapId) ?? DEFAULT_MAP_SETTINGS.currentBasemapId,
          defaultBasemapId: this._validId(parsed.defaultBasemapId) ?? DEFAULT_MAP_SETTINGS.defaultBasemapId,
          basemapOpacity:   this._clampOpacity(parsed.basemapOpacity),
          basemapLook:      BASEMAP_LOOKS.find(l => l.id === parsed.basemapLook)?.id ?? DEFAULT_MAP_SETTINGS.basemapLook,
        };
      }
    } catch {
      // localStorage unavailable or JSON parse error
    }
    return { ...DEFAULT_MAP_SETTINGS };
  }

  /** Merge a partial settings update into localStorage. */
  private _persist(patch: Partial<MapSettings>): void {
    this._saveAll({ ...this._settings(), ...patch });
  }

  private _saveAll(s: MapSettings): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    } catch {
      // Ignore write errors (private browsing / quota exceeded)
    }
  }

  private _validId(id: unknown): BasemapId | undefined {
    if (typeof id === 'string' && getBasemapById(id)) return id as BasemapId;
    return undefined;
  }

  private _clampOpacity(v: unknown): number {
    const n = typeof v === 'number' ? v : DEFAULT_MAP_SETTINGS.basemapOpacity;
    return Math.min(MAX_OPACITY, Math.max(MIN_OPACITY, n));
  }
}
