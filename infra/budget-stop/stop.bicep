// Logic App that stops every App Service and Function App of the subscription,
// and the action group through which a budget calls it.
param location string

var arm = {
  type: 'ManagedServiceIdentity'
  #disable-next-line no-hardcoded-env-urls
  audience: 'https://management.azure.com/'
}

resource workflow 'Microsoft.Logic/workflows@2019-05-01' = {
  name: 'budget-stop'
  location: location
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    state: 'Enabled'
    definition: {
      '$schema': 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#'
      contentVersion: '1.0.0.0'
      triggers: {
        manual: {
          type: 'Request'
          kind: 'Http'
          inputs: {
            schema: {}
          }
        }
      }
      actions: {
        Lister_les_applis: {
          type: 'Http'
          runAfter: {}
          inputs: {
            method: 'GET'
            #disable-next-line no-hardcoded-env-urls
            uri: 'https://management.azure.com/subscriptions/${subscription().subscriptionId}/providers/Microsoft.Web/sites?api-version=2023-12-01'
            authentication: arm
          }
        }
        Stopper_chaque_appli: {
          type: 'Foreach'
          runAfter: {
            Lister_les_applis: ['Succeeded']
          }
          foreach: '@body(\'Lister_les_applis\')?[\'value\']'
          actions: {
            Stopper: {
              type: 'Http'
              inputs: {
                method: 'POST'
                #disable-next-line no-hardcoded-env-urls
                uri: 'https://management.azure.com@{items(\'Stopper_chaque_appli\')?[\'id\']}/stop?api-version=2023-12-01'
                authentication: arm
              }
            }
          }
        }
      }
    }
  }
}

resource actionGroup 'Microsoft.Insights/actionGroups@2023-01-01' = {
  name: 'ag-budget-stop'
  location: 'Global'
  properties: {
    groupShortName: 'budgetstop'
    enabled: true
    logicAppReceivers: [
      {
        name: 'stop-apps'
        resourceId: workflow.id
        callbackUrl: listCallbackUrl('${workflow.id}/triggers/manual', '2019-05-01').value
        useCommonAlertSchema: false
      }
    ]
  }
}

output principalId string = workflow.identity.principalId
output actionGroupId string = actionGroup.id
