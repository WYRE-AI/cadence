# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0/).

## [Unreleased]

### Added

- **Multi-provider staff authentication.** Any combination of Microsoft Entra ID,
  Google Workspace OIDC, and Cloudflare Access can be enabled via env vars.
  `GET /v1/auth/providers` advertises configured providers to the SPA login screen.
  Google Workspace login uses Authorization Code + PKCE (`S256`), signed state/nonce
  cookies, JWKS-verified ID tokens, and fail-closed `email_verified` checks.
  `GOOGLE_AUTH_ALLOWED_DOMAINS` is required when Workspace login is enabled and
  requires matching `hd` and email domain (consumer accounts without `hd` are rejected). Cloudflare
  Access verifies `Cf-Access-Jwt-Assertion` (or `CF_Authorization`) against the team
  JWKS and never trusts the plain email header. Entra ID behavior is unchanged.
  Google Calendar connect (`GOOGLE_CLIENT_*`) remains separate from Workspace login
  (`GOOGLE_AUTH_*`).
- **Configurable branding (DB + Admin UI).** Migration `0016` adds a single-row
  `branding_settings` table. Resolved branding merges non-null DB overrides over
  `BRAND_*` env defaults (with strict http(s) URL and `#RRGGBB` color validation).
  `GET /v1/branding` (public), `PUT`/`DELETE /v1/admin/branding` (authenticated).
  SPA fetches branding on boot, applies `--cadence-*` CSS variables, and exposes an
  Admin → Branding panel with live preview. Transactional emails use the resolved
  brand (HTML-escaped).

### Security

- Google Workspace OIDC fails closed without a domain allowlist; consumer accounts
  lacking `hd` are rejected. Cloudflare Access logout no longer cancels the Access
  logout redirect. Auth JWKS verifiers are reused (no per-request remote JWKS).
  Hex colors are validated before CSS/email interpolation; Google ID tokens pin
  RS256; OAuth state/nonce use timing-safe compares; mutating `/v1/admin/*` routes
  reject cross-origin `Origin`/`Referer`.
- Account matching is by provider subject only. Google, Cloudflare, and Entra
  sign-in never auto-link onto an existing host row by email. Email lookup is
  case-insensitive so mixed-case collisions fail closed. Email branding is
  re-read from the database before send so other replicas pick up admin changes.
  Email CTA/accent text falls back when contrast is low. Branding refresh
  failures no longer skip reminder schedule or cancel. `ENTRA_AUTH_ENABLED=false`
  disables Entra staff login while keeping Graph refresh credentials. After
  logout (including legacy sessions with no `authProvider`), Cloudflare
  `/v1/auth/me` auto-exchange is skipped until the next explicit sign-in.
  Entra contact and Graph destinations keep `preferred_username` ahead of the
  mutable `email` claim. Known-subject sign-in survives a legacy case-variant
  email collision. Reminder and workflow queue work starts before branding
  refresh, queue rejections are handled immediately, and a hung branding read
  times out instead of stalling booking or worker acknowledgements. Concurrent
  first-time sign-in recovers by provider subject after an insert conflict.
  A refused Entra contact change no longer retargets the Microsoft 365 calendar.
  Poll finalize cancels a booking that committed after the poll was closed.
  Branding reads used for mail cancel in Postgres, and open pages reload branding
  when they regain focus, clearing a previous logo, favicon, and website link
  when those values reset to empty.
  Poll unwind cancels only a booking that finalize created, and never a reused
  booking or one another poll already attached. Calendar deletion failures
  no longer leave a booking confirmed with live reminders. API startup applies
  env branding and bounds the database read. Confirmation mail is sent before
  the post-booking branding refresh. When an Entra contact email collides,
  sign-in keeps the stored profile and does not replace the Microsoft 365
  connection with fresh tokens aimed at that stale address.

### Changed

- **Open-source / white-label cleanup.** Externalized brand name, logo, and support
  email via `BRAND_*` / `VITE_BRAND_*` env vars (generic Cadence defaults). Renamed
  legacy brand CSS tokens to `--cadence-*`. Removed the org-specific event-type seed
  migration (`0016`). Dropped internal `docs/superpowers/` planning artifacts.
  Added Apache-2.0 `LICENSE`, self-host `docker-compose.yml`, root `.env.example`,
  and a public self-hoster README. Compose binds Postgres/Redis to loopback only;
  brand logo/website URLs accept http(s) only. Staff auth is no longer Entra-only.


### Added

- **Conferencing seam — Zoom + Google Meet as first-class meeting locations**
  (expansion spec Phase 3). Location types are now the five-value enum `phone` /
  `in-person` / `teams` / `google_meet` / `zoom` (validated; previously any string).
  The hardcoded `location.type === "teams"` gate in booking became a
  location→conferencing dispatch: `teams` and `google_meet` ask each host's calendar
  provider for its native online meeting (Graph mints Teams, Google mints Meet — the
  best available conferencing from the host's calendar, never an error); `zoom` goes
  through a new `MeetingLinkProvider` seam (`@cadence/shared`), implemented by a
  Zoom Server-to-Server OAuth provider (account-level token, cached in-memory to
  ~60s before expiry; meetings created via `POST /v2/users/{host email}/meetings`,
  join-before-host on, waiting room off). One Zoom meeting is minted per BOOKING
  (not per host), threaded into every host's calendar event (location + body) and
  persisted to the booking's `meetingUrl`. Best-effort like host-calendar writes:
  a Zoom outage — or Zoom simply not configured — never fails a booking; it just
  confirms without a link. Config: `ZOOM_ACCOUNT_ID` / `ZOOM_CLIENT_ID` /
  `ZOOM_CLIENT_SECRET` (env + Bicep + deploy workflow; the provider wires only when
  all three are set). The event-type editor gains Google Meet and Zoom options
  (Zoom shows a "(not configured)" hint via a new `zoomConfigured` flag on
  `GET /v1/admin/calendars`).

- **Event-type hosts are a first-class API/UI concept** (expansion spec Phase 2).
  `eventTypeInput` gains optional `hostSlugs` — extra hosts to attach in addition to
  the owner, accepted only for ROUND_ROBIN/COLLECTIVE policies (validated). Create and
  update reconcile `event_type_hosts` to {owner} ∪ hosts (unknown slugs → 400
  `unknown_host_slugs` listing which; the owner is never removable; omitting the field
  on update leaves hosts untouched so older clients can't strip them). Admin list/get
  responses expose each event type's `hostSlugs`, a new `GET /v1/admin/users` lists
  staff (id, slug, displayName) for the picker, and the event-type editor shows a
  Hosts checkbox list (owner locked on) for round-robin/collective events — so a
  second host can finally be attached to a round-robin event without SQL.
- Analytics: **page-view conversion** (the v2 deferral from Plan 16). The booking page
  fires a fire-and-forget view beacon (`POST /v1/event-types/:id/views` — public but
  validated: only active event types record, 404 otherwise, so the endpoint can't be
  used to probe ids or inflate a retired page). Views land in a new `page_views` table
  (migration 0015), and the analytics dashboard gains a "View conversion" stat
  (bookings created / page views, owner-scoped, null when no views in range).

### Fixed

- **Availability no longer fails outright when one host's calendar is broken.**
  Per-host availability was built with a fail-fast `Promise.all`, so a single host
  whose provider resolution or free/busy fetch threw (e.g. a round-robin host with no
  calendar account yet) 500'd the whole request and hid every other host's slots.
  Host availability is now best-effort per host — a failing host is excluded (and
  logged) while the healthy hosts' slots still return, and all hosts failing degrades
  to an empty slot set instead of an error. Mirrors the existing best-effort
  convention for host-calendar writes in booking.
- **A policy flip away from ROUND_ROBIN/COLLECTIVE now always resets hosts to
  owner-only** — even when `hostSlugs` is omitted from the update. Previously a raw
  API update that changed the policy without sending `hostSlugs` left the old extra
  host rows in place, making a ONE_ON_ONE's first host (i.e. who gets booked)
  nondeterministic.

### Security

- **Unhandled route errors no longer leak internal messages to anonymous callers.**
  The unauthenticated availability route (and any other route without its own catch)
  let unexpected exceptions reach Fastify's default handler, which serializes the
  internal error message (e.g. "no calendar account for host <uuid>") into the
  response. A global error handler now logs the real error and returns a generic
  `{ "error": "internal_error" }` 500. Intentional error responses and
  Fastify-classified client errors (rate-limit 429s, malformed-JSON 400s) keep their
  existing shapes.

- **Rescheduling a poll-created booking no longer drops the extra attendees.** The
  poll yes-voters added to the winning calendar event were lost on reschedule because
  they were never persisted — only sent to the calendar provider at create time. They
  are now stored on the booking (`additional_attendees`, migration 0014) and carried
  onto the replacement booking and its calendar event, closing the known limitation
  recorded when group polls shipped.

- `pnpm-workspace.yaml`: the `allowBuilds` entry for `msgpackr-extract` held a literal
  placeholder ("set this to true or false") instead of a boolean. Now explicitly `false`
  (msgpackr's pure-JS fallback — what production has effectively run all along).
- **Group events can no longer be overbooked.** Availability never counted existing
  confirmed bookings against a GROUP event's capacity, so every slot always showed —
  and accepted — a full set of seats (unbounded overbooking, since group bookings are
  non-exclusive and the `booking_hosts` EXCLUDE backstop only guards exclusive
  policies). Availability now feeds per-slot booked counts to the engine (slots carry
  a `remaining` seat count and full slots disappear), and `createBooking` re-counts
  seats inside the transaction under a per-slot advisory lock, so two racing bookings
  for the last seat resolve to exactly one winner.
- **Booking creation is idempotent.** A double-submit or network retry of the same
  (event type, slot, invitee) now returns the original confirmed booking instead of
  duplicating it — or, once the original had made the slot unavailable, 409ing a
  harmless retry. Backed by a partial unique index (`bookings_idem_uq`, migration
  0013) on confirmed bookings, so a cancelled slot can still be legitimately re-booked.
- **Confirmation emails + calendar invites no longer lost on a host-calendar hiccup.** A failed
  host calendar write (e.g. a Microsoft Graph 503) used to throw *after* the booking row was
  committed and *before* the invitee notification, which 500'd the request and silently dropped
  the confirmation email and its `.ics` invite. The host calendar write is now best-effort:
  the booking commits, the invitee always gets the confirmation email + `.ics`, and only the
  successful `externalRefs` are persisted (a calendar outage degrades to "no host calendar
  event" rather than "no booking").
- **Reschedule now works for invitees.** The "Reschedule" link opened a dead-end stub
  ("cancel and re-book"). It now opens a real reschedule screen — current time shown, the
  month calendar/time picker to choose a new slot, one-click confirm — backed by a new
  `GET /v1/bookings/:token` lookup (allowlisted view; never leaks tokens or invitee PII;
  404 for unknown/cancelled).
- Graph events are now addressed by mailbox (`ExternalRef.externalId`) so live cancel/reschedule
  work against Microsoft Graph (previously addressed by internal user id).
- Delegated Graph tokens are refreshed and re-persisted when near expiry, so calendar access
  outlives the ~1h access-token lifetime.
- Reschedule is now atomic: the replacement booking is created before the original is cancelled,
  so a failed re-book never loses the invitee's slot.

### Changed

- **Transactional emails redesigned with branded HTML templates.** The plain text-block emails
  (confirmation, reminder, reschedule, cancel; host new-booking and cancel) are now a proper
  branded template — logo header, a cyan-ruled What/When/Who/Where details table, a yellow
  primary "Reschedule" CTA (dark label) beside a cyan "Cancel" link, and a footer — built with
  email-safe table layout + inline styles only (Arial/Helvetica fallback, no web fonts).
  User-supplied fields stay HTML-escaped on every interpolation; the `.ics` attachments,
  plain-text bodies, and reschedule/cancel links are unchanged.
- **Authentication switched from Auth0 to Microsoft Entra ID** (single-tenant Entra-gated),
  using a backend-for-frontend flow: the API runs the OAuth code exchange, stores the
  encrypted delegated Graph token, and issues a signed session cookie. Admin routes are
  now session-gated. `users.auth0_sub` renamed to `users.entra_oid`.

### Added

- Booking page: the date picker **auto-advances to the first month with openings**. A host who
  is fully booked in the current month no longer shows an empty (looks-broken) calendar — the
  picker scans forward (a few months) to the first month that has availability and selects its
  first open day. Manual month navigation turns the auto-advance off; if nothing is open within
  the scan window it settles back on the current month with the per-month empty state.

- Weekly availability: **copy a day's hours to other days**. Each enabled weekday has a
  "Copy to…" control that opens a popover of the other six days (default unchecked); Apply
  copies that day's start/end onto the checked days (enabling them, overwriting any existing
  window) in a single change. The source day and unchecked days are left untouched, and the
  popover closes on outside-click or Escape.

- Event-type **slug auto-fills from the title** in the editor (`Intro Call` → `intro-call`),
  Calendly-style: it mirrors the title until you hand-edit the slug, then stops. Editing an
  existing event type never auto-changes its slug — that slug is a live public booking URL.

- CalDAV calendar provider: a host can connect an iCloud / Fastmail / generic CalDAV calendar via **app password** (no OAuth) for free/busy and event writes; no online-meeting links. The app password is stored only in the AES-256-GCM envelope (alongside the other connected-calendar credentials) — never logged or returned. Resolves behind the same primary-calendar + provider-aware-delete machinery as the Google provider. No migration.

- Google Calendar provider: a host can connect a Google calendar (alongside Microsoft 365) for free/busy and event writes, including Google Meet links, from a new "Calendars" admin page. Login stays Microsoft Entra; Google is a separate authenticated connect flow that stores an encrypted token. Each host has a primary calendar (the one availability/bookings resolve against), and event deletes are now provider-aware so they hit the calendar an event was created on. Built code-complete behind contract tests and ships **fail-closed** (the connect flow is inert until Google OAuth credentials are configured). Migration 0012.

- Analytics dashboard (`/admin/analytics`): owner-scoped booking analytics computed in SQL
  (count + `date_trunc` + group-by) — volume over time, by event type, by host (from
  `booking_hosts`, so collective/round-robin bookings count once per host), cancellation rate
  and poll→booking conversion — rendered as stat cards and inline CSS bars (no chart
  dependency). **No-show tracking**: a host can mark a past confirmed booking `completed` or
  `no_show` (`PATCH /v1/admin/bookings/:id/outcome`, past-only, owner-scoped) from a
  mark-outcome list on the dashboard, and the no-show rate (`no_show / (completed + no_show)`)
  is surfaced as a stat. Migration `0011` records the outcome-status convention and adds
  analytics indexes.
- Routing forms: a public conditional intake form (`/route/:user/:form`) asks a visitor a
  few questions and routes them to the right event type — or an external URL or a "not a
  fit" message — based on ordered first-match rules. Evaluation is **server-side**: the
  rules are never sent to the client, only the resolved destination, and an event-type
  destination is re-validated (belongs to the form owner and is active) before routing, so
  a deleted/deactivated/foreign event type falls through to the fallback. Built and managed
  in a new admin editor (question builder + rule builder). Migration `0010`.
- MCP server: agents can drive Cadence over the Model Context Protocol — five tools
  (`list_event_types`, `get_availability`, `create_booking`, `reschedule_booking`,
  `cancel_booking`) wrapping the existing service layer. Mounted in-process at `POST /mcp`
  as a stateless streamable-HTTP endpoint (a fresh server per request, so it works across
  replicas), authenticated by an `MCP_SERVICE_TOKEN` bearer with a constant-time check.
  The route **fails closed** — it isn't registered unless the token is configured — and the
  server injects `now` so a client clock can't bypass minimum-notice/availability windows.
  Agent-native differentiator over Calendly: agents booking time natively. No
  database migration; two new env vars (`MCP_SERVICE_TOKEN`, `MCP_DEFAULT_OWNER_SLUG`).
- Workflows: per-event-type custom email sequences — timed emails relative to the booking
  start (before or after), to the invitee or the host, with token-templated subject/body
  (`{{inviteeName}}`, `{{eventTitle}}`, `{{startTime}}`, `{{meetingUrl}}`, …; values
  HTML-escaped, no HTML authoring). Steps ride the existing reminders queue, so cancel
  removes queued sends and reschedule regenerates them against the current definition;
  deleting a step disarms any already-queued sends. Up to 10 steps per event type, edited
  in the event-type editor with before/after + minutes/hours/days controls.
- Group polls (Doodle-style): hosts propose 2–20 candidate slots for an event type, invitees
  vote yes/no/maybe on a public page (`/poll/:id`, named voters, one revisable ballot per
  email), and the host finalizes the winning slot from a tally view — converting it into a
  real booking through the normal flow (double-book protection inherited). All yes-voters
  on the winning option land on the calendar event as required attendees, so Outlook
  delivers their invites natively. Candidate slots are **not** held while voting; finalize
  re-validates and returns 409 if the slot was taken. Known limitation: rescheduling a
  poll-created booking drops the extra attendees from the new calendar event.
- Event-type polish: the editor exposes scheduling limits (buffers, minimum notice, slot
  increment) plus a new **max bookings per day** cap enforced in availability (day boundary
  = the first host's schedule timezone); human-friendly booking URLs
  `{host}/{user}/{event-slug}` backed by a new `users.slug` (generated at first login,
  backfilled by migration 0007 from email local-parts) and per-owner event-slug uniqueness
  (duplicate slugs return 409 `slug_taken`); and an optional https-only **post-booking
  redirect URL** per event type.
- Custom intake questions: admins define per-event-type questions (short text, long text,
  dropdown; optional/required) in the event-type editor, invitees answer them when booking,
  and answers are stored on the booking (snapshotting the question label), injected into
  the calendar event body, and shown in the host's new-booking email. Answers carry
  forward on reschedule. New public endpoint `GET /v1/event-types/:id` serves event-type
  metadata (title, duration, questions — no internal fields) to the booking page.
- Microsoft Teams meeting links: event types flagged as Teams meetings get an online
  meeting created with the Graph calendar event (`isOnlineMeeting` +
  `teamsForBusiness`), and the join URL is stored on the booking and included in
  confirmation/reschedule emails. Uses the existing `Calendars.ReadWrite` scope — no
  new permissions or deploy secrets. Non-Teams event types are unaffected.
- Notifications & reminders: transactional emails (confirmation, reschedule, cancel) to
  both invitee and host with `.ics` calendar attachments, via Resend; per-event-type
  configurable reminder offsets delivered by an in-process BullMQ worker that re-validates
  booking state (idempotent, survives reschedule/cancel). HTML email bodies escape
  user-supplied data.
- Staff admin: session-gated API endpoints (event-type create/update/list, availability
  get/upsert) and authenticated `/admin/*` SPA routes — dashboard, event-type editor, and
  availability editor (weekly hours grid + days-off overrides). Microsoft sign-in via the BFF.
- Monorepo scaffold: pnpm workspaces, strict TypeScript (NodeNext), Vitest, TS project references.
- `@cadence/shared` — domain types and zod schemas for the availability model.
- `@cadence/core` — the availability engine:
  - Interval algebra (`merge`, `subtract`, `intersect`).
  - Working-hours expansion: weekly schedules + date overrides → UTC windows, DST-correct.
  - Slot slicing: stepped, min-notice-aware bookable slots.
  - `computeSlots` supporting all four booking policies — 1:1, round-robin (fair host
    assignment), collective (intersection of all hosts), and group (per-slot capacity).
- `@cadence/db` — Drizzle schema for Postgres: users, calendar accounts, event types,
  availability schedules, bookings, booking answers, round-robin state.
- `CalendarProvider` port + `@cadence/provider-graph` (Microsoft Graph) implementation.
- `@cadence/api` Fastify service: availability + booking endpoints (create/reschedule/cancel),
  Auth0-protected admin route, AES-256-GCM token encryption.
- `booking_hosts` table with a Postgres `EXCLUDE USING gist` no-overlap constraint — the hard
  double-booking backstop. Redis slot holds + engine re-validation in front of it.
- `@cadence/web` — public branded React (Vite) booking SPA: timezone-aware slot
  picker, booking form, confirmation with reschedule/cancel links, and a cancel flow.
  Consumes the availability + booking API; tested with React Testing Library against a
  fake API client.
- Deployment: production Dockerfile (API serves the SPA same-origin), idempotent migration
  runner, Azure Bicep (Container Apps + PostgreSQL + Redis + Key Vault + Log Analytics),
  CI + manual-dispatch deploy workflows, and a full DEPLOY.md runbook (Entra registration,
  OIDC federation, Cloudflare DNS).

[Unreleased]: https://github.com/WYRE-AI/cadence/commits/main
