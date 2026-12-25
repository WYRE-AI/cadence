@description('Azure region')
param location string
@description('Key Vault name (globally unique)')
param kvName string
@description('Tenant id for RBAC')
param tenantId string

resource kv 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: kvName
  location: location
  properties: {
    sku: { family: 'A', name: 'standard' }
    tenantId: tenantId
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
  }
}

output id string = kv.id
output name string = kv.name
output uri string = kv.properties.vaultUri
