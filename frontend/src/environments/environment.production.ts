// Production environment configuration.
// Used when running: ng build --configuration production
export const environment = {
  production: true,
  version:    '0.1.1-beta',
  apiBaseUrl: 'https://noise2quite-api.azurewebsites.net',
  /** Base URL used to build static image URLs served by the backend. */
  imageBaseUrl: 'https://noise2quite-api.azurewebsites.net',

  /**
   * Deterministic traffic pipeline feature flag.
   */
  useNewTrafficPipeline: true,

  /** Address geocoder on the map. */
  enableAddressSearch: true,
} as const;
