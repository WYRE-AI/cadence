# Cadence

Self-hostable open-source scheduling — a Calendly-style platform you run yourself.

Book **1:1**, **round-robin**, **collective**, and **group** meetings with **Microsoft 365**, **Google Calendar**, or **CalDAV**. Generate **Teams**, **Zoom**, or **Google Meet** links. Expose scheduling to agents via a built-in **MCP server**.

## Important: authentication caveat

Staff admin login currently uses **Microsoft Entra ID only** (`ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `ENTRA_REDIRECT_URI`). The app registration is **single-tenant** (`AzureADMyOrg`): only users in *your* Entra directory can sign in.

There is no local username/password login yet. To self-host you must:

1. Create an app registration in your Entra tenant (web platform, redirect to `{PUBLIC_BASE_URL}/v1/auth/callback`).
2. Grant delegated Graph scopes: `Calendars.ReadWrite`, `offline_access`, `openid`, `profile`, `email`.
3. Set the `ENTRA_*` env vars (see `.env.example` and [`docs/DEPLOY.md`](docs/DEPLOY.md)).

Invitees booking via a public link never need an account.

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
# Fill TOKEN_ENC_KEY, SESSION_SECRET, and ENTRA_* (required for staff login)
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
| `ENTRA_*` | Staff Microsoft sign-in | *(required for admin)* |
| `BRAND_NAME` | Product name in emails | `Cadence` |
| `BRAND_LOGO_URL` | Optional email/logo URL | empty (text wordmark) |
| `BRAND_WEBSITE_URL` | Optional footer link | empty |
| `EMAIL_FROM` | Sender address | `cadence@example.com` |
| `VITE_BRAND_*` | SPA white-label (build/dev) | Cadence defaults |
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
