// Monthly budget for one subscription, with an automatic stop of its web apps.
//
// Azure budgets only send alerts. Here the 100 % alert calls a Logic App that
// stops every App Service and Function App of the subscription. Static Web
// Apps, storage and Cosmos DB are left alone. Azure knows the costs 8 to 24 h
// late, so the stop is never immediate.
//
//   az deployment sub create --subscription <id> --location westeurope \
//     --template-file main.bicep --parameters amount=2 email=<address>
targetScope = 'subscription'

@description('Monthly budget, in the billing currency of the subscription.')
param amount string

@description('Address that receives the alerts at 80 % and 100 %.')
param email string

param location string = 'westeurope'

@description('First day of the month in which the budget starts.')
param startDate string = '2026-12-01T00:00:00Z'

var websiteContributor = 'de139f84-1756-47ae-9be6-808fbbe84772'

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-budget-stop'
  location: location
}

module stop 'stop.bicep' = {
  scope: rg
  name: 'budget-stop'
  params: {
    location: location
  }
}

// The Logic App may stop (and restart) web apps of this subscription, nothing else.
resource stopRights 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(subscription().id, 'budget-stop', websiteContributor)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', websiteContributor)
    principalId: stop.outputs.principalId
    principalType: 'ServicePrincipal'
  }
}

resource budget 'Microsoft.Consumption/budgets@2023-05-01' = {
  name: 'plafond-stop'
  properties: {
    category: 'Cost'
    amount: json(amount)
    timeGrain: 'Monthly'
    timePeriod: {
      startDate: startDate
    }
    notifications: {
      alerte80: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 80
        thresholdType: 'Actual'
        contactEmails: [email]
      }
      stop100: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Actual'
        contactEmails: [email]
        contactGroups: [stop.outputs.actionGroupId]
      }
    }
  }
}
