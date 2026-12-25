# Cadence

Self-hostable open-source scheduling — a Calendly-style platform you run yourself.

Book **1:1**, **round-robin**, **collective**, and **group** meetings with **Microsoft 365**, **Google Calendar**, or **CalDAV**. Generate **Teams**, **Zoom**, or **Google Meet** links. Expose scheduling to agents via a built-in **MCP server**.

## Staff authentication

Staff admin login supports any combination of:

| Provider | Env vars | Notes |
| --- | --- | --- |
| **Microsoft Entra ID** | `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `ENTRA_REDIRECT_URI` | Single-tenant (`AzureADMyOrg`). Also connects M365 calendar at sign-in. |
| **Google Workspace** | `GOOGLE_AUTH_CLIENT_ID`, `GOOGLE_AUTH_CLIENT_SECRET`, **`GOOGLE_AUTH_ALLOWED_DOMAINS`** (required), optional `GOOGLE_AUTH_REDIRECT_URI` | OIDC + PKCE. Completely separate from Google **Calendar** connect (`GOOGLE_CLIENT_*`). Allowlist is fail-closed. |
| **Cloudflare Access** | `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, optional `CF_ACCESS_ALLOWED_DOMAINS` | Verifies the Access JWT (`Cf-Access-Jwt-Assertion` / `CF_Authorization`). Never trusts the plain email header. |

`GET /v1/auth/providers` returns which providers are enabled so the login screen only shows configured options. There is no local username/password. Invitees booking via a public link never need an account.

Account matching is by provider subject first. A new subject is linked onto an existing host only when the IdP is authoritative for the current mailbox: Google Workspace (`email_verified` + matching `hd`) or Cloudflare Access (verified Access JWT email). Entra matches existing hosts by `oid` only and does not link by email (`email` / `preferred_username` are not proof of mailbox ownership). Keep `ENTRA_*` set if Microsoft 365 calendar connections must keep refreshing after staff sign-in moves to another provider. Set `ENTRA_AUTH_ENABLED=false` to turn off Entra staff login while leaving those Graph credentials in place.

### Entra ID setup

1. Create an app registration in your Entra tenant (web platform, redirect to `{PUBLIC_BASE_URL}/v1/auth/callback`).
2. Grant delegated Graph scopes: `Calendars.ReadWrite`, `offline_access`, `openid`, `profile`, `email`.
3. Set the `ENTRA_*` env vars (see `.env.example` and [`docs/DEPLOY.md`](docs/DEPLOY.md)).

### Google Workspace setup

1. Create an OAuth client (Web) in Google Cloud Console with redirect `{PUBLIC_BASE_URL}/v1/auth/google-workspace/callback`.
2. Enable the Google People API / OIDC scopes (`openid`, `profile`, `email`).
3. Set `GOOGLE_AUTH_CLIENT_ID` / `GOOGLE_AUTH_CLIENT_SECRET` **and** `GOOGLE_AUTH_ALLOWED_DOMAINS=acme.com` (required; matching `hd` **and** email domain; rejects consumer `@gmail.com` and accounts without `hd`). The API refuses to boot if Workspace login is enabled without an allowlist.

### Cloudflare Access setup

1. Put Cadence behind a Cloudflare Access application.
2. Copy the team domain (e.g. `acme.cloudflareaccess.com`) and the application Audience (`aud`) tag.
3. Set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`. Users hitting `/v1/auth/cloudflare/login` (or `/v1/auth/me` with auto-exchange) get a Cadence session after JWT verification.

## Configurable branding

Env defaults (`BRAND_*` / `VITE_BRAND_*`) apply at boot. Admins can override them in **Admin → Branding** (stored in `branding_settings`, layered over env). Public booking pages, login, admin chrome, and transactional emails all use the resolved branding. Logo/website URLs must be `http(s)`; colors must be `#RRGGBB`.

`GET /v1/branding` (public) returns the resolved object. `PUT` / `DELETE /v1/admin/branding` update or reset overrides (authenticated).

## Features

- Availability engine (weekly hours + date overrides, buffers, min-notice, daily caps)
- Calendar providers: Microsoft Graph (M365), Google Calendar, CalDAV
- Public booking SPA + staff admin console
- Email notifications + reminders (Resend) with `.ics` attachments
- Conferencing: Teams, Zoom, Google Meet
- Group polls, routing forms, workflow email sequences
- Analytics (volume, outcomes, page-view conversion)
- MCP server at `POST /mcp` (bearer-token gated)

## Quick start (Docker Compose)

```bash
cp .env.example .env
# Fill TOKEN_ENC_KEY, SESSION_SECRET, and at least one auth provider
openssl rand -base64 32   # → TOKEN_ENC_KEY
openssl rand -hex 32      # → SESSION_SECRET

docker compose up --build
# App: http://localhost:3000
```

Compose brings up PostgreSQL, Redis, and the Cadence app (built from `Dockerfile`). Migrations run on container start. Postgres (`5432`) and Redis (`6379`) are bound to **loopback only** (`127.0.0.1`) so they are not reachable from other hosts; the app listens on `0.0.0.0:3000` for local access.

For a local-dev (non-Docker) workflow, run Postgres + Redis yourself, copy `.env.example`, then:

```bash
pnpm install
pnpm migrate
pnpm --filter @cadence/api dev   # or your preferred API start
pnpm --filter @cadence/web dev
```

## Environment variables

See [`.env.example`](.env.example) for the full list. Highlights:

| Variable | Purpose | Default |
| --- | --- | --- |
| `DATABASE_URL` / `REDIS_URL` | Postgres + Redis | compose values |
| `TOKEN_ENC_KEY` / `SESSION_SECRET` | Token encryption + session signing | *(required)* |
| `PUBLIC_BASE_URL` / `WEB_BASE_URL` | Absolute links + OAuth | `http://localhost:3000` |
| `ENTRA_*` / `GOOGLE_AUTH_*` / `CF_ACCESS_*` | Staff sign-in providers | *(at least one)* |
| `BRAND_*` | Product chrome + email defaults | `Cadence` |
| `VITE_BRAND_*` | SPA fallback until `/v1/branding` loads | Cadence defaults |
| `EMAIL_FROM` | Sender address | `cadence@example.com` |
| `RESEND_API_KEY` | Transactional email | optional |
| `GOOGLE_*` / `ZOOM_*` | Calendar / meeting links | optional |
| `MCP_SERVICE_TOKEN` | Enable `/mcp` | empty = disabled |

## Monorepo layout

```
apps/
  api/      Fastify API + MCP + static SPA serving
  web/      Vite + React booking SPA + admin
packages/
  shared/   Domain types + zod schemas
  core/     Availability engine (pure, deterministic)
  db/       Drizzle schema + SQL migrations
  emails/   Transactional email + ICS renderers
  provider-graph / provider-google / provider-caldav
```

## Local development & testing

```bash
pnpm install
pnpm -r build
pnpm typecheck
pnpm test
pnpm lint          # eslint (optional; CI runs build/typecheck/test)
```

All instants crossing module boundaries are ISO-8601 UTC (Luxon). Working hours live in the host's timezone; slots render in the invitee's timezone.

## Azure deploy

Optional Bicep + GitHub Actions CD for Azure Container Apps lives under `azure/` and `.github/workflows/deploy.yml`. Follow [`docs/DEPLOY.md`](docs/DEPLOY.md) and replace example hostnames/registry names with your own.

## License

Apache License 2.0 — © WYRE AI Solutions, Inc. See [`LICENSE`](LICENSE).
