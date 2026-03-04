// Development environment configuration.
// Used when running: ng serve
export const environment = {
  production: false,
  version:    '0.1.1-dev',
  apiBaseUrl: 'http://localhost:5000',
  /**
   * Base URL for backend-hosted static images.
   * Empty string = same origin (proxy.conf.json forwards /api/* to :5000,
   * which covers the new image route /api/resources/images/*).
   */
  imageBaseUrl: '',

  /**
   * When true, the new deterministic traffic pipeline is used:
   *   - 4 s: POST /api/traffic/window/smooth-cache → GET /api/traffic/window/view
   *   - 500 ms: animation-only tick (no HTTP)
   *
   * When false, the legacy TrafficService (5 s delayed/smooth poll) is used.
   * Set to true to activate the new pipeline; flip back to false to revert.
   */
  useNewTrafficPipeline: true,

  auth: {
    // ── Microsoft Entra External ID ──────────────────────────────────────────
    tenantId:    'YOUR_TENANT_ID',
    clientId:    'YOUR_SPA_CLIENT_ID',
    authority:   'https://YOUR_TENANT_NAME.ciamlogin.com/YOUR_TENANT_ID',
    redirectUri: 'http://localhost:4200',
    apiScope:    'api://YOUR_API_CLIENT_ID/access_as_user',
  },
} as const;

