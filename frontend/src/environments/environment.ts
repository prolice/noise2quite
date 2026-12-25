// Development environment configuration.
// Used when running: ng serve
export const environment = {
  production: false,
  version:    '0.1.1-dev',
  apiBaseUrl: 'http://localhost:5000',
  /** Live traffic. When false, the map only shows past flights: Replay and Tracks. */
  live: true,

  /**
   * Base URL for backend-hosted static images.
   * Empty string = same origin (proxy.conf.json forwards /api/* to :5000,
   * which covers the new image route /api/resources/images/*).
   */
  imageBaseUrl: '',

  /**
   * When true, the new deterministic traffic pipeline is used:
   *   - 15 s: GET /api/live (tracks and noise, prepared by the server after each poll)
   *   - 500 ms: animation-only tick (no HTTP)
   *
   * When false, the legacy TrafficService (5 s delayed/smooth poll) is used.
   * Set to true to activate the new pipeline; flip back to false to revert
   * (without noise levels: they come with GET /api/live).
   */
  useNewTrafficPipeline: true,

  /**
   * When true, a geocoder search bar is shown on the map allowing
   * users to search for addresses / places. Uses Nominatim (OpenStreetMap).
   * Set to false to hide the geocoder control completely.
   */
  enableAddressSearch: true,

  /**
   * Key of the CARTO base maps (light, dark, Voyager). Without one, CARTO only sends pictures that
   * say "API KEY REQUIRED": these maps are then not offered. Free: https://carto.com/basemaps/apikey.
   * Visitors can read it: restrict it to the hosts of the site (here `localhost`, with a key of its own).
   */
  cartoKey: '' as string,
} as const;
