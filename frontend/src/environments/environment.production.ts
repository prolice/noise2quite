// Production environment configuration.
// Used when running: ng build --configuration production
export const environment = {
  production: true,
  version:    '0.1.1-beta',
  apiBaseUrl: 'https://noise2quite-api.azurewebsites.net',
  /**
   * Live traffic. When false, the map only shows past flights: Replay and Tracks.
   * The server has the same choice, `Live:Enabled` in appsettings.json: change both.
   */
  live: false,

  /** Base URL used to build static image URLs served by the backend. */
  imageBaseUrl: 'https://noise2quite-api.azurewebsites.net',

  /**
   * Deterministic traffic pipeline feature flag.
   */
  useNewTrafficPipeline: true,

  /** Address geocoder on the map. */
  enableAddressSearch: true,

  /**
   * Key of the CARTO base maps (light, dark, Voyager). Without one, CARTO only sends pictures that
   * say "API KEY REQUIRED": these maps are then not offered. Free: https://carto.com/basemaps/apikey.
   * Visitors can read it: restrict it to the hosts of the site.
   */
  cartoKey: '' as string,
} as const;
