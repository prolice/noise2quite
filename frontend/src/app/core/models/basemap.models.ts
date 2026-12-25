import { tr } from '../i18n/i18n';
import { environment } from '../../../environments/environment';

// ── Basemap definition ────────────────────────────────────────────────────────

/** A single basemap tile layer definition. */
export interface BasemapDef {
  id:              string;
  /** English user-friendly label shown in the Settings UI. */
  uiLabel:         string;
  urlTemplate:     string;
  /** Tile server subdomains used when the URL contains {s}. */
  subdomains?:     string[];
  minZoom?:        number;
  maxZoom?:        number;
  attributionHtml: string;
  /**
   * When true the URL contains a {scale} placeholder.
   * At runtime substitute "@2x" when L.Browser.retina is true, "" otherwise.
   * Only used by CARTO raster tiles.
   */
  supportsScale2x?: boolean;
}

// ── Stable id union (compile-time safety) ────────────────────────────────────
export type BasemapId =
  | 'osm_standard'
  | 'osmfr'
  | 'hot'
  | 'cyclosm'
  | 'cyclosm_lite'
  | 'osmbe_fr'
  | 'osmbe_nl'
  | 'carto_light_all'
  | 'carto_light_nolabels'
  | 'carto_light_only_labels'
  | 'carto_dark_all'
  | 'carto_dark_nolabels'
  | 'carto_dark_only_labels'
  | 'carto_voyager'
  | 'carto_voyager_nolabels'
  | 'carto_voyager_only_labels'
  | 'carto_voyager_labels_under'
  | 'openmaps_opentopomap'
  | 'openmaps_openhikingmap';

// ── Map settings persisted in localStorage ───────────────────────────────────
/** How the pictures of the map are shown. All but the first are filters of the browser, for any map. */
export type BasemapLook = 'normal' | 'light' | 'light-gray' | 'gray' | 'dark' | 'dark-gray';

export const BASEMAP_LOOKS: { id: BasemapLook; uiLabel: string }[] = [
  { id: 'normal',     uiLabel: tr('Normal') },
  { id: 'light',      uiLabel: tr('Light') },
  { id: 'light-gray', uiLabel: tr('Light, in gray') },
  { id: 'gray',       uiLabel: tr('Gray') },
  { id: 'dark',       uiLabel: tr('Dark') },
  { id: 'dark-gray',  uiLabel: tr('Dark, in gray') },
];

export interface MapSettings {
  /** Basemap actively displayed (applied on startup if present). */
  currentBasemapId:  BasemapId;
  /** Fallback when currentBasemapId is absent on fresh load. */
  defaultBasemapId:  BasemapId;
  /** Tile layer opacity 0.20–1.00, default 1.0. */
  basemapOpacity:    number;
  basemapLook:       BasemapLook;
}

export const DEFAULT_MAP_SETTINGS: MapSettings = {
  currentBasemapId: 'osm_standard',
  defaultBasemapId: 'osm_standard',
  basemapOpacity:   1.0,
  basemapLook:      'normal',
};

// ── Attribution fragments ─────────────────────────────────────────────────────
const OSM_COPY =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const CARTO_ATTR =
  `${OSM_COPY} &copy; <a href="https://carto.com/attributions">CARTO</a>`;

const CARTO_SUBS: string[] = ['a', 'b', 'c', 'd'];

// ── All the maps known ───────────────────────────────────────────────────────
const ALL_BASEMAPS: BasemapDef[] = [
  // ── OSM family ────────────────────────────────────────────────────────────
  {
    id:              'osm_standard',
    uiLabel:         tr('Standard (OpenStreetMap)'),
    urlTemplate:     'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    maxZoom:         19,
    attributionHtml: OSM_COPY,
  },
  {
    id:              'osmfr',
    uiLabel:         tr('French style (OSM France)'),
    urlTemplate:     'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png',
    subdomains:      ['a', 'b', 'c'],
    minZoom:         1,
    maxZoom:         20,
    attributionHtml:
      `data ${OSM_COPY}/ODbL - tiles by <a href="https://openstreetmap.fr/">OSM France</a>`,
  },
  {
    id:              'hot',
    uiLabel:         tr('Humanitarian (HOT)'),
    urlTemplate:     'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
    subdomains:      ['a', 'b', 'c'],
    minZoom:         1,
    maxZoom:         19,
    attributionHtml:
      `data ${OSM_COPY}/ODbL - tiles courtesy of <a href="https://hot.openstreetmap.org/">Humanitarian OpenStreetMap Team</a>`,
  },
  {
    id:              'cyclosm',
    uiLabel:         tr('Cycling (CyclOSM)'),
    urlTemplate:     'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
    subdomains:      ['a', 'b', 'c'],
    maxZoom:         20,
    attributionHtml:
      `${OSM_COPY} - tiles by <a href="https://www.openstreetmap.fr/">OSM France</a> (CyclOSM)`,
  },
  {
    id:              'cyclosm_lite',
    uiLabel:         tr('Cycling infrastructure (CyclOSM Lite)'),
    urlTemplate:     'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm-lite/{z}/{x}/{y}.png',
    subdomains:      ['a', 'b', 'c'],
    maxZoom:         20,
    attributionHtml:
      `${OSM_COPY} - tiles by <a href="https://www.openstreetmap.fr/">OSM France</a> (CyclOSM Lite)`,
  },
  {
    id:              'osmbe_fr',
    uiLabel:         tr('Belgium (French labels)'),
    urlTemplate:     'https://tile.openstreetmap.be/osmbe-fr/{z}/{x}/{y}.png',
    maxZoom:         18,
    attributionHtml:
      '&copy; <a href="http://openstreetmap.org">OpenStreetMap</a> contributors, Tiles courtesy of <a href="https://geo6.be/">GEO-6</a>',
  },
  {
    id:              'osmbe_nl',
    uiLabel:         tr('Belgium (Dutch labels)'),
    urlTemplate:     'https://tile.openstreetmap.be/osmbe-nl/{z}/{x}/{y}.png',
    maxZoom:         18,
    attributionHtml:
      '&copy; <a href="http://openstreetmap.org">OpenStreetMap</a> contributors, Tiles courtesy of <a href="https://geo6.be/">GEO-6</a>',
  },

  // ── CARTO Light family ────────────────────────────────────────────────────
  {
    id:              'carto_light_all',
    uiLabel:         tr('Light (CARTO Positron)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },
  {
    id:              'carto_light_nolabels',
    uiLabel:         tr('Light (No labels)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },
  {
    id:              'carto_light_only_labels',
    uiLabel:         tr('Light (Labels only)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },

  // ── CARTO Dark family ─────────────────────────────────────────────────────
  {
    id:              'carto_dark_all',
    uiLabel:         tr('Dark (CARTO Dark Matter)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },
  {
    id:              'carto_dark_nolabels',
    uiLabel:         tr('Dark (No labels)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },
  {
    id:              'carto_dark_only_labels',
    uiLabel:         tr('Dark (Labels only)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },

  // ── CARTO Voyager family ──────────────────────────────────────────────────
  {
    id:              'carto_voyager',
    uiLabel:         'Voyager (CARTO)',
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },
  {
    id:              'carto_voyager_nolabels',
    uiLabel:         tr('Voyager (No labels)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },
  {
    id:              'carto_voyager_only_labels',
    uiLabel:         tr('Voyager (Labels only)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },
  {
    id:              'carto_voyager_labels_under',
    uiLabel:         tr('Voyager (Labels under)'),
    urlTemplate:     'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_labels_under/{z}/{x}/{y}{scale}.png',
    subdomains:      CARTO_SUBS,
    maxZoom:         20,
    supportsScale2x: true,
    attributionHtml: CARTO_ATTR,
  },

  // ── Openmaps.fr ───────────────────────────────────────────────────────────
  {
    id:              'openmaps_opentopomap',
    uiLabel:         tr('Topographic (OpenTopoMap-R)'),
    urlTemplate:     'https://tile.openmaps.fr/opentopomap/{z}/{x}/{y}.png',
    maxZoom:         19,
    attributionHtml:
      '<a href="https://github.com/sletuffe/OpenTopoMap">&copy; OpenTopoMap-R</a> ' +
      '<a href="https://openmaps.fr/donate">❤️ Donation</a> ' +
      '<a href="http://www.openstreetmap.org/copyright">&copy; OpenStreetMap</a>',
  },
  {
    id:              'openmaps_openhikingmap',
    uiLabel:         tr('Hiking (OpenHikingMap)'),
    urlTemplate:     'https://tile.openmaps.fr/openhikingmap/{z}/{x}/{y}.png',
    maxZoom:         19,
    attributionHtml:
      '<a href="https://wiki.openstreetmap.org/wiki/OpenHikingMap">&copy; OpenHikingMap</a> ' +
      '<a href="https://openmaps.fr/donate">❤️ Donation</a> ' +
      '<a href="http://www.openstreetmap.org/copyright">&copy; OpenStreetMap</a>',
  },
];

// ── Maps offered ─────────────────────────────────────────────────────────────

/**
 * The maps that can be shown. CARTO answers a request without key with a normal status and a
 * picture that says "API KEY REQUIRED": nothing tells the browser, so its maps need a key here.
 */
export function availableBasemaps(cartoKey: string): BasemapDef[] {
  return ALL_BASEMAPS.flatMap(b =>
    b.attributionHtml !== CARTO_ATTR ? [b]
    : cartoKey ? [{ ...b, urlTemplate: `${b.urlTemplate}?key=${encodeURIComponent(cartoKey)}` }]
    : []);
}

export const BASEMAP_REGISTRY: BasemapDef[] = availableBasemaps(environment.cartoKey);

// ── Lookup helpers ────────────────────────────────────────────────────────────

/** O(1) lookup map: id → BasemapDef */
export const BASEMAP_MAP: Readonly<Record<string, BasemapDef>> =
  Object.fromEntries(BASEMAP_REGISTRY.map(b => [b.id, b]));

/** Look up a definition by id; returns undefined when not found. */
export function getBasemapById(id: string): BasemapDef | undefined {
  return BASEMAP_MAP[id];
}

/** Fallback id used when nothing is persisted. */
export const DEFAULT_BASEMAP_ID: BasemapId = 'osm_standard';

