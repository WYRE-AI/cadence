targetScope = 'resourceGroup'

@description('Azure region')
param location string = resourceGroup().location
@allowed(['prod', 'staging'])
param env string = 'prod'
param namePrefix string = 'cadence-${env}'
@description('Key Vault name (globally unique). Default appends a deterministic RG-scoped suffix so the globally-unique name is stable across retries and cannot collide.')
param kvName string = 'cadence-${env}-kv-${substring(uniqueString(resourceGroup().id), 0, 6)}'
@description('Cadence image')
param image string = 'ghcr.io/YOUR_ORG/cadence:latest'
@description('Public base URL')
param publicBaseUrl string = 'https://cadence.example.com'
@description('Custom domain to bind to the app ingress (empty = none)')
param customDomain string = ''
@description('Pre-existing managed cert name in the env to bind customDomain to')
param managedCertName string = ''
param entraTenantId string
param entraClientId string

@secure()
param pgPassword string
@secure()
param tokenEncKey string
@secure()
param sessionSecret string
@secure()
param entraClientSecret string
@secure()
param ghcrToken string
@secure()
param resendApiKey string
param emailFrom string = 'cadence@example.com'
@secure()
param mcpServiceToken string = ''
@description('Default owner slug used by the MCP server when no userSlug is supplied (the default host user)')
param mcpDefaultOwnerSlug string = ''
param googleClientId string = ''
@secure()
param googleClientSecret string = ''
param googleRedirectUri string = ''
param zoomAccountId string = ''
param zoomClientId string = ''
@secure()
param zoomClientSecret string = ''

module logs './modules/log-analytics.bicep' = {
  name: 'logs'
  params: { location: location, namePrefix: namePrefix }
}

module kv './modules/keyvault.bicep' = {
  name: 'kv'
  params: { location: location, kvName: kvName, tenantId: subscription().tenantId }
}

module pg './modules/postgres.bicep' = {
  name: 'pg'
  params: { location: location, namePrefix: namePrefix, adminPassword: pgPassword }
}

module redis './modules/redis.bicep' = {
  name: 'redis'
  params: { location: location, namePrefix: namePrefix }
}

module app './modules/app.bicep' = {
  name: 'app'
  params: {
    location: location
    namePrefix: namePrefix
    logCustomerId: logs.outputs.customerId
    logSharedKey: logs.outputs.sharedKey
    image: image
    redisHost: redis.outputs.hostName
    redisKey: redis.outputs.primaryKey
    pgFqdn: pg.outputs.fqdn
    pgDb: pg.outputs.dbName
    pgUser: pg.outputs.adminUser
    pgPassword: pgPassword
    tokenEncKey: tokenEncKey
    sessionSecret: sessionSecret
    entraTenantId: entraTenantId
    entraClientId: entraClientId
    entraClientSecret: entraClientSecret
    publicBaseUrl: publicBaseUrl
    ghcrToken: ghcrToken
    customDomain: customDomain
    managedCertName: managedCertName
    resendApiKey: resendApiKey
    emailFrom: emailFrom
    mcpServiceToken: mcpServiceToken
    mcpDefaultOwnerSlug: mcpDefaultOwnerSlug
    googleClientId: googleClientId
    googleClientSecret: googleClientSecret
    googleRedirectUri: googleRedirectUri
    zoomAccountId: zoomAccountId
    zoomClientId: zoomClientId
    zoomClientSecret: zoomClientSecret
  }
}

// NOTE: the app injects all secrets directly as Container App secretRefs and does NOT
// read from Key Vault at runtime, so no KV role assignment is needed. The previous
// `identity` module granted the app's managed identity "Key Vault Secrets User", but
// that is a role assignment (Microsoft.Authorization/roleAssignments/write) which the
// CI service principal (Contributor) is not permitted to create. Dropping it keeps the
// deploy least-privilege and green. Re-add (and grant the CI SP User Access Administrator)
// only if the app starts sourcing secrets from Key Vault directly.

output appFqdn string = app.outputs.fqdn
output pgFqdn string = pg.outputs.fqdn
