// ============================================================================
// Noise2Quite – Minimal Azure Infrastructure
// ============================================================================
// Resources created:
//   • Azure App Service Plan (Linux, F1 Free)
//   • Azure App Service  (backend .NET 10 API)
//   • Azure Static Web App (frontend Angular, Free tier)
//   • Storage account    (noise history, Table Storage: a few cents a month)
//
// ⚠ F1 Free has no "Always On". The process sleeps after ~20 min of inactivity.
//   Background services (traffic poller, METAR, noise ticker) will pause while
//   the app is asleep. A GitHub Actions keep-warm cron job pings /health every
//   14 minutes to prevent sleep during active hours (see deploy.yml).
//
// Deploy with:
//   az deployment group create \
//     --resource-group noise2quite-rg \
//     --template-file infra/main.bicep \
//     --parameters @infra/parameters.json
// ============================================================================

@description('Short identifier prefix used to name all resources.')
param appName string = 'noise2quite'

@description('Azure region for all resources.')
param location string = resourceGroup().location

// ── Traffic poller ───────────────────────────────────────────────────────────
@description('Bounding-box centre latitude for the OpenSky traffic poller.')
param trafficCenterLat string = '50.4592'

@description('Bounding-box centre longitude for the OpenSky traffic poller.')
param trafficCenterLon string = '4.4525'

// ── Entra External ID ────────────────────────────────────────────────────────
@description('Microsoft Entra External ID tenant ID.')
@secure()
param entraTenantId string = ''

@description('Microsoft Entra External ID API client ID.')
@secure()
param entraClientId string = ''

@description('Microsoft Entra External ID authority URL.')
param entraAuthority string = ''

// ── OpenSky credentials (optional) ──────────────────────────────────────────
@description('OpenSky Network username (optional – anonymous if empty).')
@secure()
param openSkyUser string = ''

@description('OpenSky Network password (optional).')
@secure()
param openSkyPassword string = ''

// ── Sign-in with other services (optional: no button without them) ──────────
@description('Google: client id and secret of the OAuth client (docs/DEPLOY.md).')
param googleClientId string = ''
@secure()
param googleClientSecret string = ''

@description('Facebook: id and secret of the application.')
param facebookClientId string = ''
@secure()
param facebookClientSecret string = ''

@description('X: client id and secret (OAuth 2.0). Its API is paid for.')
param twitterClientId string = ''
@secure()
param twitterClientSecret string = ''

// ── Past flights ────────────────────────────────────────────────────────────
// Made by tracks.bicep. Without them and without Live, the map has nothing to show.
@description('Cosmos DB account with the past flights (empty: no Replay and no Tracks).')
param tracksAccount string = 'noise2quite-7pxdjy2ihprwa'

@description('Resource group of that account.')
param tracksResourceGroup string = 'noise2quite-tracks'

@description('Subscription of that account. It must be in the same tenant as the API.')
param tracksSubscriptionId string = subscription().subscriptionId

// ── JWT signing secret ──────────────────────────────────────────────────────
// MUST be a 32+ char random string; the API refuses to boot in Production if
// this resolves to the public placeholder shipped in appsettings.json.
@description('JWT signing secret (32+ char random string).')
@secure()
@minLength(32)
param jwtSecretKey string

// ── First super administrator ───────────────────────────────────────────────
// Read only while no super administrator exists. The password must be changed
// at first login; empty both values afterwards.
@description('E-mail of the first super administrator (empty: none is created).')
@secure()
param initialAdminEmail string = ''

@description('Password of the first super administrator, 12 characters at least.')
@secure()
param initialAdminPassword string = ''

@description('Own domain of the site, www included; empty without one. Declared by hand on the Static Web App: Azure must validate its DNS entries first.')
param siteDomain string = 'noise2quite.be'

var siteUrl = empty(siteDomain) ? 'https://${staticWebApp.properties.defaultHostname}' : 'https://${siteDomain}'

// Built-in role "Storage Table Data Contributor"
var storageTableDataContributor = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
// Built-in role "Storage Blob Data Contributor"
var storageBlobDataContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

// ============================================================================
// Azure Static Web App – Angular frontend (Free tier)
// Declared first so apiApp can reference its hostname for CORS.
// ============================================================================
resource staticWebApp 'Microsoft.Web/staticSites@2023-01-01' = {
  name: '${appName}-web'
  location: location
  sku: {
    name: 'Free'
    tier: 'Free'
  }
  properties: {
    allowConfigFileUpdates: true
  }
}

// ============================================================================
// Log Analytics workspace + Application Insights (workspace-based)
// ----------------------------------------------------------------------------
// Provides structured logs, request traces, exception telemetry, and live
// metrics for the API. Free tier (5 GB/mo) keeps the project at $0/month.
// ============================================================================
resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2022-10-01' = {
  name: '${appName}-logs'
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: json('0.1') }   // same cap as the agent's logs in tracks.bicep
  }
}

resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: '${appName}-ai'
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logAnalytics.id
    IngestionMode: 'LogAnalytics'
    publicNetworkAccessForIngestion: 'Enabled'
    publicNetworkAccessForQuery: 'Enabled'
  }
}

// ============================================================================
// App Service Plan – Linux, F1 Free
// ============================================================================
resource appServicePlan 'Microsoft.Web/serverfarms@2023-01-01' = {
  name: '${appName}-plan'
  location: location
  kind: 'linux'
  sku: {
    name: 'F1'
    tier: 'Free'
  }
  properties: {
    reserved: true   // required for Linux
  }
}

// ============================================================================
// Storage account – noise history in Table Storage
// Opened with the identity of the application only: there is no key to keep secret.
// ============================================================================
resource noiseStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'n2q${uniqueString(resourceGroup().id, appName)}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  // Daily copies of the accounts database (AccountsBackupService). A deleted copy can be brought
  // back for 7 days, so that an intruder in the API cannot erase them at once.
  resource blobs 'blobServices' = {
    name: 'default'
    properties: { deleteRetentionPolicy: { enabled: true, days: 7 } }
    resource backups 'containers' = {
      name: 'accounts-backup'
      properties: { publicAccess: 'None' }
    }
  }

  resource oldBackups 'managementPolicies' = {
    name: 'default'
    properties: {
      policy: {
        rules: [
          {
            name: 'accounts-backup-30-days'
            type: 'Lifecycle'
            definition: {
              filters: { blobTypes: [ 'blockBlob' ], prefixMatch: [ 'accounts-backup/' ] }
              actions: { baseBlob: { delete: { daysAfterCreationGreaterThan: 30 } } }
            }
          }
        ]
      }
    }
    dependsOn: [ blobs ]
  }
}

resource apiWritesBackups 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(noiseStorage::blobs::backups.id, apiApp.id, storageBlobDataContributor)
  scope: noiseStorage::blobs::backups
  properties: {
    principalId: apiApp.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageBlobDataContributor)
  }
}

resource apiWritesNoise 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(noiseStorage.id, apiApp.id, storageTableDataContributor)
  scope: noiseStorage
  properties: {
    principalId: apiApp.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageTableDataContributor)
  }
}

// ============================================================================
// App Service – .NET 10 backend
// alwaysOn: false  – not supported on F1 (would cause deployment error)
// ============================================================================
resource apiApp 'Microsoft.Web/sites@2023-01-01' = {
  name: '${appName}-api'
  location: location
  kind: 'app,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: appServicePlan.id
    httpsOnly: true
    clientAffinityEnabled: false   // one server only: no cookie, as the privacy page says
    siteConfig: {
      linuxFxVersion: 'DOTNETCORE|10.0'
      alwaysOn: false         // F1 does not support alwaysOn
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
      http20Enabled: true

      appSettings: [
        { name: 'ASPNETCORE_ENVIRONMENT',                  value: 'Production' }
        { name: 'ASPNETCORE_URLS',                         value: 'http://+:8080' }
        { name: 'Logging__LogLevel__Default',              value: 'Warning' }
        { name: 'Logging__LogLevel__Microsoft.AspNetCore', value: 'Warning' }
        { name: 'AllowedHosts',                            value: '${appName}-api.azurewebsites.net' }
        { name: 'ExternalAuth__FrontendBaseUrl',           value: siteUrl }
        { name: 'ExternalAuth__Google__ClientId',               value: googleClientId }
        { name: 'ExternalAuth__Google__ClientSecret',           value: googleClientSecret }
        { name: 'ExternalAuth__Facebook__ClientId',             value: facebookClientId }
        { name: 'ExternalAuth__Facebook__ClientSecret',         value: facebookClientSecret }
        { name: 'ExternalAuth__Twitter__ClientId',              value: twitterClientId }
        { name: 'ExternalAuth__Twitter__ClientSecret',          value: twitterClientSecret }
        { name: 'Cors__AllowedOrigins__0',                 value: 'https://${staticWebApp.properties.defaultHostname}' }
        { name: 'Cors__AllowedOrigins__1',                 value: siteUrl }
        { name: 'Cors__AllowedOrigins__2',                 value: empty(siteDomain) ? siteUrl : 'https://www.${siteDomain}' }
        // Accounts and uploaded overlays: out of /home/site/wwwroot, which a deployment replaces.
        // /home is a network share: unix-dotfile does without the file locks and shared memory it lacks.
        { name: 'WEBSITES_ENABLE_APP_SERVICE_STORAGE',     value: 'true' }
        { name: 'ConnectionStrings__DefaultConnection',    value: 'Data Source=/home/data/noise2quite.db;Vfs=unix-dotfile' }
        { name: 'OverlayUploads__Directory',               value: '/home/data/overlays' }
        // The package is mounted whole and read-only: a deployment no longer replaces the files of
        // a running API. Nothing may be written next to the program: see /home/data above.
        { name: 'WEBSITE_RUN_FROM_PACKAGE',                value: '1' }
        // Without it, the API does not start on a new database.
        { name: 'MIGRATE_ON_STARTUP',                      value: 'true' }
        { name: 'AccountsBackup__ContainerUrl',            value: '${noiseStorage.properties.primaryEndpoints.blob}accounts-backup' }
        { name: 'NoiseArchive__Endpoint',                  value: noiseStorage.properties.primaryEndpoints.table }
        { name: 'TrackHistory__CosmosEndpoint',            value: empty(tracksAccount) ? '' : 'https://${tracksAccount}.documents.azure.com:443/' }
        { name: 'Metar__RefreshIntervalMinutes',           value: '15' }
        { name: 'TrafficPoller__BoundingBox__CenterLat',   value: trafficCenterLat }
        { name: 'TrafficPoller__BoundingBox__CenterLon',   value: trafficCenterLon }
        { name: 'EntraId__TenantId',                       value: entraTenantId }
        { name: 'EntraId__ClientId',                       value: entraClientId }
        { name: 'EntraId__Authority',                      value: entraAuthority }
        { name: 'EntraId__Audience',                       value: 'api://${entraClientId}' }
        { name: 'OpenSky__Username',                       value: openSkyUser }
        { name: 'OpenSky__Password',                       value: openSkyPassword }
        { name: 'WEBSITES_PORT',                           value: '8080' }
        // ── Jwt secret — MUST override the public placeholder in appsettings.json.
        //    Use a 32+ char random string. Generate with:
        //      openssl rand -base64 48
        //    Override at deploy time via parameters or pipeline variable group.
        { name: 'Jwt__SecretKey',                          value: jwtSecretKey }
        { name: 'InitialAdmin__Email',                     value: initialAdminEmail }
        { name: 'InitialAdmin__Password',                  value: initialAdminPassword }
        // Only the App Service front end can reach the container, from addresses that
        // change; it adds the client address last, and one proxy is believed.
        { name: 'ReverseProxy__TrustedNetworks__0',        value: '0.0.0.0/0' }
        { name: 'ReverseProxy__TrustedNetworks__1',        value: '::/0' }
        // ── Application Insights wiring (workspace-based) ──
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING',   value: appInsights.properties.ConnectionString }
        { name: 'ApplicationInsightsAgent_EXTENSION_VERSION', value: '~3' }
        { name: 'XDT_MicrosoftApplicationInsights_Mode',   value: 'Recommended' }
      ]

      healthCheckPath: '/health'
    }
  }
}

// ============================================================================
// Past flights – read with the identity of the application, no key
// ============================================================================
module apiReadsTracks 'tracks-reader.bicep' = if (!empty(tracksAccount)) {
  name: '${appName}-api-reads-tracks'
  scope: resourceGroup(tracksSubscriptionId, tracksResourceGroup)
  params: {
    accountName: tracksAccount
    principalId: apiApp.identity.principalId
  }
}

// ============================================================================
// Outputs
// ============================================================================
output apiUrl string           = 'https://${apiApp.properties.defaultHostName}'
output frontendUrl string      = siteUrl
output appServiceName string   = apiApp.name
output staticWebAppName string = staticWebApp.name
