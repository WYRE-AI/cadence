@description('Azure region')
param location string
@description('Resource name prefix')
param namePrefix string
@description('Log Analytics customer id')
param logCustomerId string
@secure()
@description('Log Analytics shared key')
param logSharedKey string
@description('Cadence container image')
param image string
@description('Redis hostname')
param redisHost string
@description('Postgres FQDN')
param pgFqdn string
@description('Postgres db name')
param pgDb string
@description('Postgres admin user')
param pgUser string
@secure()
param pgPassword string
@secure()
param redisKey string
@secure()
param tokenEncKey string
@secure()
param sessionSecret string
@description('Entra tenant id')
param entraTenantId string
@description('Entra client id')
param entraClientId string
@secure()
param entraClientSecret string
@description('Public base URL, e.g. https://cadence.example.com')
param publicBaseUrl string
@secure()
@description('GHCR pull token')
param ghcrToken string
@description('Custom domain to bind (e.g. cadence.example.com). Empty = no custom domain.')
param customDomain string = ''
@description('Name of the pre-existing managed certificate in the env to bind the custom domain to (e.g. mc-cadence-prod-example). Required when customDomain is set.')
param managedCertName string = ''
@secure()
@description('Resend API key for transactional email')
param resendApiKey string
@description('From address for outbound emails')
param emailFrom string = 'cadence@example.com'
@secure()
@description('Bearer token guarding the MCP server route. Empty = MCP route fails closed (not registered).')
param mcpServiceToken string = ''
@description('Default owner slug used by the MCP server when no userSlug is supplied (the default host user)')
param mcpDefaultOwnerSlug string = ''
@description('Google OAuth client id. Empty = the Google calendar connect flow stays inert (fail-closed).')
param googleClientId string = ''
@secure()
@description('Google OAuth client secret.')
param googleClientSecret string = ''
@description('Google OAuth redirect URI (defaults to <publicBaseUrl>/v1/auth/google/callback when empty).')
param googleRedirectUri string = ''
@description('Zoom Server-to-Server OAuth account id. Empty = zoom-location bookings confirm without a meeting link (best-effort).')
param zoomAccountId string = ''
@description('Zoom Server-to-Server OAuth client id.')
param zoomClientId string = ''
@secure()
@description('Zoom Server-to-Server OAuth client secret.')
param zoomClientSecret string = ''

resource env 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${namePrefix}-env'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: { customerId: logCustomerId, sharedKey: logSharedKey }
    }
  }
}

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${namePrefix}-app'
  location: location
  identity: { type: 'SystemAssigned' }
  properties: {
    managedEnvironmentId: env.id
    configuration: {
      ingress: union(
        { external: true, targetPort: 3000, transport: 'auto' },
        empty(customDomain) ? {} : {
          customDomains: [
            {
              name: customDomain
              bindingType: 'SniEnabled'
              certificateId: resourceId('Microsoft.App/managedEnvironments/managedCertificates', '${namePrefix}-env', managedCertName)
            }
          ]
        }
      )
      registries: [
        { server: 'ghcr.io', username: 'YOUR_GHCR_USERNAME', passwordSecretRef: 'ghcr-token' }
      ]
      // Container Apps rejects a secret with an empty value, so the resend-api-key
      // secret is only declared when a key is actually provided (concat-append).
      secrets: concat(
        [
          { name: 'ghcr-token', value: ghcrToken }
          { name: 'database-url', value: 'postgres://${pgUser}:${pgPassword}@${pgFqdn}:5432/${pgDb}?sslmode=require' }
          { name: 'redis-url', value: 'rediss://:${redisKey}@${redisHost}:6380' }
          { name: 'token-enc-key', value: tokenEncKey }
          { name: 'session-secret', value: sessionSecret }
          { name: 'entra-client-secret', value: entraClientSecret }
        ],
        empty(resendApiKey) ? [] : [ { name: 'resend-api-key', value: resendApiKey } ],
        empty(mcpServiceToken) ? [] : [ { name: 'mcp-service-token', value: mcpServiceToken } ],
        empty(googleClientSecret) ? [] : [ { name: 'google-client-secret', value: googleClientSecret } ],
        empty(zoomClientSecret) ? [] : [ { name: 'zoom-client-secret', value: zoomClientSecret } ]
      )
    }
    template: {
      containers: [
        {
          name: 'cadence'
          image: image
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: concat([
            { name: 'PORT', value: '3000' }
            { name: 'NODE_ENV', value: 'production' }
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            { name: 'REDIS_URL', secretRef: 'redis-url' }
            { name: 'TOKEN_ENC_KEY', secretRef: 'token-enc-key' }
            { name: 'SESSION_SECRET', secretRef: 'session-secret' }
            { name: 'ENTRA_TENANT_ID', value: entraTenantId }
            { name: 'ENTRA_CLIENT_ID', value: entraClientId }
            { name: 'ENTRA_CLIENT_SECRET', secretRef: 'entra-client-secret' }
            { name: 'ENTRA_REDIRECT_URI', value: '${publicBaseUrl}/v1/auth/callback' }
            { name: 'PUBLIC_BASE_URL', value: publicBaseUrl }
            { name: 'WEB_BASE_URL', value: publicBaseUrl }
            { name: 'WEB_DIST', value: '/app/apps/web/dist' }
            { name: 'EMAIL_FROM', value: emailFrom }
            { name: 'MCP_DEFAULT_OWNER_SLUG', value: mcpDefaultOwnerSlug }
            { name: 'GOOGLE_CLIENT_ID', value: googleClientId }
            { name: 'GOOGLE_REDIRECT_URI', value: empty(googleRedirectUri) ? '${publicBaseUrl}/v1/auth/google/callback' : googleRedirectUri }
            { name: 'ZOOM_ACCOUNT_ID', value: zoomAccountId }
            { name: 'ZOOM_CLIENT_ID', value: zoomClientId }
          ], concat(
            empty(resendApiKey) ? [] : [ { name: 'RESEND_API_KEY', secretRef: 'resend-api-key' } ],
            empty(mcpServiceToken) ? [] : [ { name: 'MCP_SERVICE_TOKEN', secretRef: 'mcp-service-token' } ],
            empty(googleClientSecret) ? [] : [ { name: 'GOOGLE_CLIENT_SECRET', secretRef: 'google-client-secret' } ],
            empty(zoomClientSecret) ? [] : [ { name: 'ZOOM_CLIENT_SECRET', secretRef: 'zoom-client-secret' } ]
          ))
        }
      ]
      scale: { minReplicas: 1, maxReplicas: 3 }
    }
  }
}

output fqdn string = app.properties.configuration.ingress.fqdn
output principalId string = app.identity.principalId
