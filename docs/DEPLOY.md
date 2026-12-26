# Cadence Deployment Runbook (Azure Container Apps)

Generic single-tenant deploy targeting Azure Container Apps. Replace example
hostnames, image registries, and GitHub repo names with your own.

## 0. Prerequisites
```bash
az login
az group create -n cadence-prod -l eastus
```

## 1. Register the Cadence app in Entra (Microsoft sign-in + Graph)
```bash
TENANT_ID=$(az account show --query tenantId -o tsv)
# Replace with your public hostname:
REDIRECT="https://cadence.example.com/v1/auth/callback"

APP_ID=$(az ad app create \
  --display-name "Cadence Scheduling" \
  --sign-in-audience AzureADMyOrg \
  --web-redirect-uris "$REDIRECT" \
  --query appId -o tsv)
echo "ENTRA_CLIENT_ID=$APP_ID"

# Delegated Microsoft Graph scopes (Graph app id = 00000003-0000-0000-c000-000000000000):
#   Calendars.ReadWrite, offline_access, openid, profile, email
az ad app permission add --id "$APP_ID" --api 00000003-0000-0000-c000-000000000000 \
  --api-permissions \
    1ec239c2-d7c9-4623-a91a-a9775856bb36=Scope \
    7427e0e9-2fba-42fe-b0c0-848c9e6a8182=Scope \
    37f7f235-527c-4136-accd-4a02d197296e=Scope \
    14dad69e-099b-42c9-810b-d002981feec1=Scope \
    64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0=Scope

az ad app permission admin-consent --id "$APP_ID"

# Client secret (value shown once — capture it as ENTRA_CLIENT_SECRET):
az ad app credential reset --id "$APP_ID" --display-name cadence-prod --query password -o tsv
```

Scope GUIDs: `Calendars.ReadWrite=1ec239c2-d7c9-4623-a91a-a9775856bb36`, `offline_access=7427e0e9-2fba-42fe-b0c0-848c9e6a8182`, `openid=37f7f235-527c-4136-accd-4a02d197296e`, `profile=14dad69e-099b-42c9-810b-d002981feec1`, `email=64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0`. Verify any drift with:
`az ad sp show --id 00000003-0000-0000-c000-000000000000 --query "oauth2PermissionScopes[].{v:value,id:id}" -o table`

> **Auth:** Staff admin login supports Entra ID (`ENTRA_*`), Google Workspace
> (`GOOGLE_AUTH_*`), and/or Cloudflare Access (`CF_ACCESS_*`) — enable any
> combination. When Google Workspace login is enabled, `GOOGLE_AUTH_ALLOWED_DOMAINS`
> is **required** (the API refuses to boot without a non-empty allowlist; consumer
> accounts without a matching `hd` are rejected). Entra remains single-tenant
> (`AzureADMyOrg`). There is no local username/password login.
> Keep `ENTRA_*` configured if existing Microsoft 365 calendar connections must
> continue to refresh, even when staff sign in with Google or Cloudflare Access.
> Set `ENTRA_AUTH_ENABLED=false` to disable Entra staff login without removing
> those Graph credentials.

## 2. Generate secrets
```bash
TOKEN_ENC_KEY=$(openssl rand -base64 32)
SESSION_SECRET=$(openssl rand -hex 32)
PG_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=')
MCP_SERVICE_TOKEN=$(openssl rand -hex 32)   # bearer for the MCP server route
# GHCR_TOKEN = a GitHub PAT with read:packages
```

## 3. Azure OIDC federation for GitHub Actions
```bash
# Replace YOUR_ORG/YOUR_REPO with your GitHub repository:
GITHUB_REPO="YOUR_ORG/YOUR_REPO"

SP_APP_ID=$(az ad app create --display-name "cadence-github-actions" --query appId -o tsv)
az ad sp create --id "$SP_APP_ID"
SUB_ID=$(az account show --query id -o tsv)
az role assignment create --assignee "$SP_APP_ID" --role Contributor \
  --scope "/subscriptions/$SUB_ID/resourceGroups/cadence-prod"
az ad app federated-credential create --id "$SP_APP_ID" --parameters "{
  \"name\": \"cadence-prod\",
  \"issuer\": \"https://token.actions.githubusercontent.com\",
  \"subject\": \"repo:${GITHUB_REPO}:environment:production\",
  \"audiences\": [\"api://AzureADTokenExchange\"]
}"
```

## 4. Set GitHub environment secrets (production)
```bash
gh secret set AZURE_CLIENT_ID --body "$SP_APP_ID" --env production
gh secret set AZURE_TENANT_ID --body "$TENANT_ID" --env production
gh secret set AZURE_SUBSCRIPTION_ID --body "$SUB_ID" --env production
gh secret set AZURE_RESOURCE_GROUP --body "cadence-prod" --env production
gh secret set ENTRA_TENANT_ID --body "$TENANT_ID" --env production
gh secret set ENTRA_CLIENT_ID --body "$APP_ID" --env production
gh secret set ENTRA_CLIENT_SECRET --body "<secret from step 1>" --env production
gh secret set PG_PASSWORD --body "$PG_PASSWORD" --env production
gh secret set TOKEN_ENC_KEY --body "$TOKEN_ENC_KEY" --env production
gh secret set SESSION_SECRET --body "$SESSION_SECRET" --env production
gh secret set GHCR_TOKEN --body "$GHCR_TOKEN" --env production
gh secret set MCP_SERVICE_TOKEN --body "$MCP_SERVICE_TOKEN" --env production
# Default owner slug for the MCP server — a non-secret repo variable:
gh variable set MCP_DEFAULT_OWNER_SLUG --body "alice" --env production
```

Also update `azure/cadence.parameters.json` with your `publicBaseUrl`,
`customDomain`, container image, and `emailFrom` before deploying.

## 5. First deploy
```bash
gh workflow run "Deploy to Azure Container Apps" -f environment=production
gh run watch
az containerapp show -g cadence-prod -n cadence-prod-app --query properties.configuration.ingress.fqdn -o tsv
```

## 6. Custom domain + DNS
```bash
PUBLIC_HOST=cadence.example.com   # your hostname
az containerapp hostname add -g cadence-prod -n cadence-prod-app --hostname "$PUBLIC_HOST"
az containerapp hostname bind -g cadence-prod -n cadence-prod-app --hostname "$PUBLIC_HOST" --environment cadence-prod-env

# Point your DNS CNAME for $PUBLIC_HOST at the Container App FQDN from step 5.
```

## 7. Verify
- `https://cadence.example.com/health` → `{"status":"ok"}`
- `https://cadence.example.com/v1/auth/login` → Microsoft sign-in → returns to the app with a session
- Create an event type + availability in `/admin`, then book it via `/<eventTypeId>`

## Notifications (Resend)

Cadence sends transactional emails (booking confirmations, reschedules, cancellations) with `.ics` calendar attachments via [Resend](https://resend.com), and delivers configurable pre-event reminders via an in-process BullMQ worker backed by Redis.

### Setup

1. Create a Resend account and verify **your** sender domain.
2. Copy the Resend API key and add it as a GitHub environment secret:
   ```bash
   gh secret set RESEND_API_KEY --env production --body "<resend api key>"
   ```
3. Set `emailFrom` in `azure/cadence.parameters.json` (default example: `cadence@example.com`).
4. Reminder jobs run in-process via BullMQ on the existing Redis instance.

## MCP server

Cadence exposes a remote, streamable-HTTP MCP server at `POST /mcp`. It is guarded by a bearer token and **fails closed** when `MCP_SERVICE_TOKEN` is unset.

| Variable | Type | Purpose |
| --- | --- | --- |
| `MCP_SERVICE_TOKEN` | secret | Bearer token MCP clients must present. Empty = MCP route disabled. |
| `MCP_DEFAULT_OWNER_SLUG` | variable | Default host `users.slug` when a tool call omits `userSlug`. |

Endpoint (after deploy): `https://cadence.example.com/mcp` with
`Authorization: Bearer <MCP_SERVICE_TOKEN>`.

## Operational notes
- Migrations run on container start (idempotent via the `_migrations` ledger).
- Redis uses `rediss://` (TLS, port 6380) on Azure Cache for Redis.
- Postgres needs the `BTREE_GIST` extension (set in Bicep) for the no-overlap booking constraint.
- Rotate the Graph client secret with `az ad app credential reset`, then update `ENTRA_CLIENT_SECRET` and redeploy.

## Connecting Google Calendar

The Google Calendar provider ships **fail-closed** until credentials exist:

1. Create a Google Cloud project and enable the **Google Calendar API**.
2. Configure the OAuth consent screen and a **Web application** OAuth client with redirect
   `https://cadence.example.com/v1/auth/google/callback`.
3. Set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / optionally `GOOGLE_REDIRECT_URI`, then redeploy.
4. Hosts connect at **Admin → Calendars → Connect Google Calendar**.

## Connecting Zoom

Zoom ships **fail-open, best-effort**: `zoom` location bookings succeed without a
meeting link until Server-to-Server OAuth credentials (`ZOOM_ACCOUNT_ID`,
`ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`) are set. Required scope:
`meeting:write:meeting:admin`.
