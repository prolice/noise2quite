/**
 * EBCI monitoring area constants — single source of truth for both the
 * TrafficService (live poll bounds) and the MapComponent (bbox overlay).
 *
 * Must mirror backend appsettings.json → TrafficPoller.BoundingBox.
 * Formula: Δlat = R / 111.32,  Δlon = R / (111.32 × cos(lat))
 */
export const MONITORING_BBOX = {
  centerLat:  50.4592,
  centerLon:   4.4525,
  radiusKm:   70,

  // Pre-computed cardinal bounds
  lamin: 49.830200,
  lomin:  2.916284,
  lamax: 51.088400,
  lomax:  5.988716,
} as const;

