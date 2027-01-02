import * as L from 'leaflet';

/**
 * What the map draws, from the back to the front: the only place where this order is written. Surfaces first, then lines,
 * then signs, then text: what is read is never under what is looked at.
 * The windows over the map have their own list, `--z-…` in styles.scss.
 */
export const PANES = {
  // Leaflet: tilePane 200, the map itself
  densityPane:           210,
  noiseZonesPane:        220,
  // Surfaces and routes published for the airport: a background
  overlayAirspaceCTR:    300,
  overlayAirspaceOther:  305,
  'aero-airspace':       310,
  'aero-depCorridors':   320,
  'aero-appCorridors':   322,
  'aero-approach':       330,
  overlayProcSTAR:       334,
  'aero-star':           336,
  overlayProcSID:        338,
  'aero-sid':            340,
  overlayGeneric:        350,
  overlayRunways:        355,
  'aero-runways':        360,
  // What is computed or drawn for the moment shown
  footprintPane:         370,
  zonePane:              380,
  forecastWind:          385,
  forecastPane:          390,
  // Leaflet: overlayPane 400, the trails and the monitoring area
  trackBundlePane:       420,
  // Signs and names
  overlayNavaids:        430,
  overlayFixes:          432,
  'aero-fixes':          434,
  'aero-navaids':        436,
  'aero-names':          440,
  trackDeviationPane:    450,
  // What somebody measures: the ruler, and the line from an address to an aircraft
  measurePane:           460,
  // Leaflet: markerPane 600, the stations and above them the aircraft
  footprintLabels:       620,
  whichPane:             630,
  stationBeacon:         640,
  // Leaflet: tooltipPane 650
  debugPane:             690,
  // Leaflet: popupPane 700
} as const;
export type PaneName = keyof typeof PANES;

/** In the pane of the markers, Leaflet puts the lowest on the screen in front: this keeps every aircraft above every station. */
export const STATION_BEHIND = -10_000;

/** The pane at its place, made at the first call. @param mouse its shapes answer to the mouse. */
export function paneOf(map: L.Map, name: PaneName, mouse = false): HTMLElement {
  const pane = map.getPane(name) ?? map.createPane(name);
  pane.style.zIndex = String(PANES[name]);
  if (!mouse) pane.style.pointerEvents = 'none';
  return pane;
}
