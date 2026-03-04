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
   * Set to true to enable POST+GET 4s cadence; false for legacy delayed/smooth.
   */
  useNewTrafficPipeline: true,

  auth: {
    tenantId:    '<REDACTED-TOKEN>',
    clientId:    '<REDACTED-TOKEN>',
    authority:   'https://YOUR_TENANT.ciamlogin.com/<REDACTED-TOKEN>/v2.0',
    redirectUri: 'https://ashy-dune-0178fc103.1.azurestaticapps.net',
    apiScope:    'api://<REDACTED-TOKEN>/access_as_user',
  },
} as const;

