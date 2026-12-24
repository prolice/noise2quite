// Lets the API read the past flights, and leave requests for the agent. In its own file because the database, made by
// tracks.bicep, is in another resource group. Used by main.bicep.

@description('Name of the Cosmos DB account.')
param accountName string

@description('Managed identity that reads the flights.')
param principalId string

resource cosmos 'Microsoft.DocumentDB/databaseAccounts@2024-05-15' existing = {
  name: accountName

  // Built-in "Cosmos DB Data Reader": it cannot change anything.
  resource apiReads 'sqlRoleAssignments' = {
    name: guid(cosmos.id, principalId, '00000000-0000-0000-0000-000000000001')
    properties: {
      principalId: principalId
      roleDefinitionId: '${cosmos.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000001'
      scope: cosmos.id
    }
  }

  // It writes in the container of the requests only (built-in "Cosmos DB Data Contributor").
  resource apiAsks 'sqlRoleAssignments' = {
    name: guid(cosmos.id, principalId, 'requests')
    properties: {
      principalId: principalId
      roleDefinitionId: '${cosmos.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002'
      scope: '${cosmos.id}/dbs/noise2quite/colls/requests'
    }
  }
}
