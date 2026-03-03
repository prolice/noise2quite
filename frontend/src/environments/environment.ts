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

  auth: {
    // ── Microsoft Entra External ID ──────────────────────────────────────────
    // Replace these placeholders with real values from the Azure portal.
    // Tenant:   Azure portal → Entra External ID → Overview → Tenant ID
    // ClientId: Azure portal → App registrations → <SPA app> → Application (client) ID
    tenantId:    'YOUR_TENANT_ID',
    clientId:    'YOUR_SPA_CLIENT_ID',
    // Authority: https://<tenant-name>.ciamlogin.com/<tenant-id>
    authority:   'https://YOUR_TENANT_NAME.ciamlogin.com/YOUR_TENANT_ID',
    redirectUri: 'http://localhost:4200',
    // Scope exposed by the API app registration (api://<API_CLIENT_ID>/access_as_user)
    apiScope:    'api://YOUR_API_CLIENT_ID/access_as_user',
  },
} as const;

