@description('Azure region')
param location string
@description('Resource name prefix')
param namePrefix string
@description('Postgres admin username')
param adminUser string = 'cadence'
@secure()
@description('Postgres admin password')
param adminPassword string
@description('Database name')
param dbName string = 'cadence'
@description('Globally-unique server name suffix (server names are DNS labels and a deleted name is reserved for days; a deterministic RG-scoped suffix avoids collisions on retries).')
param nameSuffix string = substring(uniqueString(resourceGroup().id), 0, 6)

resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: '${namePrefix}-pg-${nameSuffix}'
  location: location
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: adminUser
    administratorLoginPassword: adminPassword
    storage: { storageSizeGB: 32 }
    backup: { backupRetentionDays: 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
  }
}

// btree_gist is required by the booking_hosts EXCLUDE constraint.
resource extensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'azure.extensions'
  properties: { value: 'BTREE_GIST', source: 'user-override' }
}

resource db 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: pg
  name: dbName
}

resource allowAzure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: pg
  name: 'AllowAllAzureServices'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
}

output fqdn string = pg.properties.fullyQualifiedDomainName
output dbName string = dbName
output adminUser string = adminUser
