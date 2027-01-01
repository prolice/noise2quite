// ============================================================================
// Noise2Quite – Daily track agent and its database
// ============================================================================
//   • Cosmos DB, free tier       1,000 RU/s and 25 GB: $0. One per subscription,
//                                and it can only be chosen when the account is created.
//   • Function App, Flex         a few minutes a day and a look every five
//                                minutes: within the monthly free grant.
//   • Storage account            code and timer state: a few cents a month.
//   • Log Analytics              capped at 0.1 GB a day: within the 5 GB free.
//
// No key of Azure anywhere: the agent opens everything with its own identity.
// The only key is that of adsb.lol, optional, for the flights just after midnight.
//
//   az group create --subscription "Azure Noise2Quite" -n noise2quite-tracks -l westeurope
//   az deployment group create --subscription "Azure Noise2Quite" -g noise2quite-tracks \
//     --template-file infra/tracks.bicep --parameters alertEmail=<address>
// ============================================================================

param appName string = 'noise2quite'
param location string = resourceGroup().location

@description('Receives the budget alerts. An alert does not stop the spending.')
param alertEmail string

@description('Monthly amount that triggers the alert, in the currency of the subscription.')
param monthlyBudget int = 2

param budgetStart string = utcNow('yyyy-MM-01')

@description('Address of the API: the agent asks it for the public stations before computing their noise.')
param siteApi string = 'https://${appName}-api.azurewebsites.net'

@secure()
@description('Free key of the API of adsb.lol (https://www.adsb.lol/request): the day is then read just after midnight. Empty: only the archives. To give again at each deployment, otherwise it is erased.')
param adsbLolKey string = ''

var suffix = uniqueString(resourceGroup().id, appName)
var storageBlobDataOwner = 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
var cosmosDataContributor = '00000000-0000-0000-0000-000000000002'

// ── Database ─────────────────────────────────────────────────────────────────
resource cosmos 'Microsoft.DocumentDB/databaseAccounts@2024-05-15' = {
  name: '${appName}-${suffix}'
  location: location
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    enableFreeTier: true
    capacity: { totalThroughputLimit: 1000 }   // nothing above the free part can be created
    locations: [ { locationName: location, failoverPriority: 0 } ]
    disableLocalAuth: true
    minimalTlsVersion: 'Tls12'
    backupPolicy: { type: 'Periodic', periodicModeProperties: { backupIntervalInMinutes: 1440, backupRetentionIntervalInHours: 48, backupStorageRedundancy: 'Local' } }
  }

  resource database 'sqlDatabases' = {
    name: 'noise2quite'
    properties: {
      resource: { id: 'noise2quite' }
      options: { throughput: 1000 }
    }

    resource tracks 'containers' = {
      name: 'tracks'
      properties: {
        resource: {
          id: 'tracks'
          partitionKey: { paths: [ '/day' ], kind: 'Hash' }   // EBCI_2026-12-22
          defaultTtl: -1                                       // each document carries its own
          indexingPolicy: {
            indexingMode: 'consistent'
            includedPaths: [ { path: '/icao24/?' }, { path: '/callsign/?' }, { path: '/registration/?' }, { path: '/startUtc/?' } ]
            excludedPaths: [ { path: '/*' } ]
          }
        }
      }
    }

    // What an administrator asks from the site: each new document wakes the agent up
    resource requests 'containers' = {
      name: 'requests'
      properties: { resource: { id: 'requests', partitionKey: { paths: [ '/airport' ], kind: 'Hash' }, defaultTtl: 86400 } }
    }

    // Where the agent notes how far it has read them
    resource leases 'containers' = {
      name: 'leases'
      properties: { resource: { id: 'leases', partitionKey: { paths: [ '/id' ], kind: 'Hash' } } }
    }
  }

  // The agent is both a reader and a writer of everything here
  resource agentWrites 'sqlRoleAssignments' = {
    name: guid(cosmos.id, agent.id, cosmosDataContributor)
    properties: {
      principalId: agent.identity.principalId
      roleDefinitionId: '${cosmos.id}/sqlRoleDefinitions/${cosmosDataContributor}'
      scope: cosmos.id
    }
  }
}

// ── Agent ────────────────────────────────────────────────────────────────────
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'n2qagent${take(suffix, 13)}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobs 'blobServices' = {
    name: 'default'
    resource code 'containers' = { name: 'code' }
  }
}

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: '${appName}-agent-plan'
  location: location
  kind: 'functionapp'
  sku: { tier: 'FlexConsumption', name: 'FC1' }
  properties: { reserved: true }
}

resource agent 'Microsoft.Web/sites@2024-04-01' = {
  name: '${appName}-agent-${suffix}'
  location: location
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}${storage::blobs::code.name}'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: { maximumInstanceCount: 40, instanceMemoryMB: 512 }
      runtime: { name: 'dotnet-isolated', version: '10.0' }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      appSettings: [
        { name: 'AzureWebJobsStorage__accountName', value: storage.name }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
        { name: 'Tracks__CosmosEndpoint', value: cosmos.properties.documentEndpoint }
        { name: 'Tracks__SiteApi', value: siteApi }
        { name: 'Tracks__AdsbLolKey', value: adsbLolKey }
        { name: 'Requests__accountEndpoint', value: cosmos.properties.documentEndpoint }
      ]
    }
  }
}

resource agentStorage 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, agent.id, storageBlobDataOwner)
  scope: storage
  properties: {
    principalId: agent.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageBlobDataOwner)
  }
}

// ── Logs and budget ──────────────────────────────────────────────────────────
resource logs 'Microsoft.OperationalInsights/workspaces@2022-10-01' = {
  name: '${appName}-agent-logs'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: json('0.1') }
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: '${appName}-agent-ai'
  location: location
  kind: 'web'
  properties: { Application_Type: 'web', WorkspaceResourceId: logs.id }
}

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: '${appName}-agent-budget'
  properties: {
    category: 'Cost'
    amount: monthlyBudget
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStart }
    notifications: {
      half: { enabled: true, operator: 'GreaterThan', threshold: 50, contactEmails: [ alertEmail ] }
      all: { enabled: true, operator: 'GreaterThan', threshold: 100, contactEmails: [ alertEmail ] }
    }
  }
}

output agentName string = agent.name
output cosmosEndpoint string = cosmos.properties.documentEndpoint
