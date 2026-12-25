@description('Azure region')
param location string
@description('Resource name prefix')
param namePrefix string

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${namePrefix}-logs'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

output customerId string = workspace.properties.customerId
output id string = workspace.id
output sharedKey string = workspace.listKeys().primarySharedKey
