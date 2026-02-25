// Production environment configuration.
// Used when running: ng build --configuration production
export const environment = {
  production: true,
  apiBaseUrl: 'https://your-api.azurewebsites.net',

  auth: {
    tenantId:    'YOUR_TENANT_ID',
    clientId:    'YOUR_SPA_CLIENT_ID',
    authority:   'https://YOUR_TENANT_NAME.ciamlogin.com/YOUR_TENANT_ID',
    redirectUri: 'https://your-app.azurestaticapps.net',
    apiScope:    'api://YOUR_API_CLIENT_ID/access_as_user',
  },
} as const;

