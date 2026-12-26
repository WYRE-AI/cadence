import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/auth/session.js";
import { makeGoogleTokenExchanger, type GoogleTokenExchanger } from "../src/auth/google.js";
import { decryptToken } from "../src/crypto.js";

const ENC_KEY = Buffer.alloc(32, 7).toString("base64");
const SECRET = "s".repeat(48);
const REDIRECT = "https://cadence.example.com/v1/auth/google/callback";

let tdb: TestDb; let db: Db; let userId: string; let otherId: string;

/** A fake `fetch` returning a canned calendarList (primary calendar = the host's gmail). */
function fakeCalendarListFetch(primaryId: string): typeof fetch {
  return (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ items: [{ id: "secondary@group.calendar.google.com" }, { id: primaryId, primary: true }] }),
  } as Response)) as unknown as typeof fetch;
}

/** A fake CalDAV validator: succeeds, returning a single discovered calendar URL. */
const FAKE_CALDAV_URL = "https://caldav.fastmail.com/dav/calendars/user/h/abc/";
const okCaldavValidate = async () => [FAKE_CALDAV_URL];
/** A failing CalDAV validator (bad creds / unreachable server). */
const badCaldavValidate = async () => { throw new Error("401 Unauthorized"); };

/** App with the Google connect flow configured (client id set + a fake exchanger/fetch). */
function configuredApp(exchange: GoogleTokenExchanger, fetchImpl?: typeof fetch, caldavValidate = okCaldavValidate) {
  return buildApp({
    config: loadConfig({}),
    calendarsDeps: { db, sessionSecret: SECRET, googleClientId: "gid", googleRedirectUri: REDIRECT, secureCookies: false, tokenEncKey: ENC_KEY, caldavValidate },
    authDeps: {
      webBaseUrl: "http://localhost:5173", sessionSecret: SECRET, tokenEncKey: ENC_KEY, secureCookies: false, db,
      entra: {
        tenantId: "t", clientId: "c", redirectUri: "http://localhost:3000/v1/auth/callback",
        exchange: async () => { throw new Error("unused"); },
        verifyIdToken: async () => { throw new Error("unused"); },
      },
      google: { exchange, fetchImpl },
    },
  });
}

/** App with Google NOT configured (empty client id) — connect must fail closed. */
function unconfiguredApp() {
  return buildApp({
    config: loadConfig({}),
    calendarsDeps: { db, sessionSecret: SECRET, googleClientId: "", googleRedirectUri: "", secureCookies: false, tokenEncKey: ENC_KEY },
  });
}

async function cookie(id = userId): Promise<string> {
  return `cadence_session=${await signSession({ userId: id }, SECRET)}`;
}

// Genuinely containerless: the no-cookie path returns 401 in requireUser BEFORE
// any DB query, so a lazily-constructed Db (postgres-js connects lazily) is never
// touched. Runs locally without Docker, unlike the container-backed suite below.
describe("calendars admin routes (unauthenticated, containerless)", () => {
  function appNoDb() {
    const lazyDb = makeDb("postgres://unused:unused@127.0.0.1:1/unused").db;
    return buildApp({
      config: loadConfig({}),
      calendarsDeps: { db: lazyDb, sessionSecret: SECRET, googleClientId: "gid", googleRedirectUri: REDIRECT, secureCookies: false, tokenEncKey: ENC_KEY },
    });
  }

  it("401 without a session on connect — never touches Google or the DB", async () => {
    const a = await appNoDb();
    const res = await a.inject({ method: "GET", url: "/v1/admin/calendars/google/connect" });
    expect(res.statusCode).toBe(401);
    await a.close();
  });

  it("401 without a session on list", async () => {
    const a = await appNoDb();
    const res = await a.inject({ method: "GET", url: "/v1/admin/calendars" });
    expect(res.statusCode).toBe(401);
    await a.close();
  });

  it("401 without a session on the CalDAV connect POST — never touches the DB or a server", async () => {
    const a = await appNoDb();
    const res = await a.inject({
      method: "POST", url: "/v1/admin/calendars/caldav",
      payload: { serverUrl: "https://caldav.fastmail.com", username: "u@x.com", appPassword: "pw" },
    });
    expect(res.statusCode).toBe(401);
    await a.close();
  });
});

describe("calendars admin routes", () => {
  beforeAll(async () => {
    tdb = await startTestDb(); db = makeDb(tdb.url).db;
    const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('cal-1','h@example.com','H','cal-h') RETURNING id`;
    userId = u!.id;
    const [o] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('cal-2','o@example.com','O','cal-o') RETURNING id`;
    otherId = o!.id;
  }, 120_000);
  afterAll(async () => { await tdb?.stop(); });

  it("GET /v1/admin/calendars lists calendars (no tokens) with a googleConfigured flag", async () => {
    const a = await configuredApp(async () => { throw new Error("unused"); });
    const res = await a.inject({ method: "GET", url: "/v1/admin/calendars", headers: { cookie: await cookie() } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.googleConfigured).toBe(true);
    expect(Array.isArray(body.calendars)).toBe(true);
    await a.close();
  });

  it("connect 302s to the Google authorize URL and sets a state cookie", async () => {
    const a = await configuredApp(async () => { throw new Error("unused"); });
    const res = await a.inject({ method: "GET", url: "/v1/admin/calendars/google/connect", headers: { cookie: await cookie() } });
    expect(res.statusCode).toBe(302);
    const loc = new URL(res.headers.location as string);
    expect(loc.origin + loc.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(loc.searchParams.get("client_id")).toBe("gid");
    expect(loc.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(loc.searchParams.get("access_type")).toBe("offline");
    const state = loc.searchParams.get("state");
    const stateCookie = res.cookies.find((c) => c.name === "cadence_google_state")!;
    expect(stateCookie.value).toBe(state);
    await a.close();
  });

  it("fails closed (404) when GOOGLE_CLIENT_ID is unset", async () => {
    const a = await unconfiguredApp();
    const res = await a.inject({ method: "GET", url: "/v1/admin/calendars/google/connect", headers: { cookie: await cookie() } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "google_not_configured" });
    // The list endpoint reports Google as not configured too.
    const list = await a.inject({ method: "GET", url: "/v1/admin/calendars", headers: { cookie: await cookie() } });
    expect(list.json().googleConfigured).toBe(false);
    await a.close();
  });

  it("callback exchanges the code, upserts an ENCRYPTED google account, sets it primary, redirects", async () => {
    const exchange = makeGoogleTokenExchanger({
      clientId: "gid", clientSecret: "gsecret", redirectUri: REDIRECT,
      fetchImpl: (async () => ({ ok: true, status: 200, json: async () => ({ access_token: "at-x", refresh_token: "rt-x", expires_in: 3600 }) } as Response)) as unknown as typeof fetch,
    });
    const a = await configuredApp(exchange, fakeCalendarListFetch("h@gmail.com"));

    // Kick off connect to obtain a valid state cookie.
    const connect = await a.inject({ method: "GET", url: "/v1/admin/calendars/google/connect", headers: { cookie: await cookie() } });
    const state = connect.cookies.find((c) => c.name === "cadence_google_state")!.value;

    const cb = await a.inject({
      method: "GET",
      url: `/v1/auth/google/callback?code=abc&state=${state}`,
      cookies: { cadence_google_state: state, cadence_session: (await cookie()).split("=")[1] },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("http://localhost:5173/admin/calendars");

    const rows = await tdb.sql<{ external_id: string; tokens_encrypted: string; is_primary: boolean }[]>`
      SELECT external_id, tokens_encrypted, is_primary FROM calendar_accounts WHERE user_id = ${userId} AND provider = 'google'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.external_id).toBe("h@gmail.com");
    expect(rows[0]!.is_primary).toBe(true); // first calendar → primary
    // Tokens are stored ENCRYPTED — the column must not contain the raw token.
    expect(rows[0]!.tokens_encrypted).not.toContain("rt-x");
    const env = JSON.parse(decryptToken(rows[0]!.tokens_encrypted, ENC_KEY)) as { refreshToken: string; accessToken: string };
    expect(env.refreshToken).toBe("rt-x");
    expect(env.accessToken).toBe("at-x");

    // The list endpoint never leaks the encrypted tokens.
    const list = await a.inject({ method: "GET", url: "/v1/admin/calendars", headers: { cookie: await cookie() } });
    const google = list.json().calendars.find((c: { provider: string }) => c.provider === "google");
    expect(google).toMatchObject({ provider: "google", externalId: "h@gmail.com", isPrimary: true });
    expect(JSON.stringify(list.json())).not.toContain("tokens");
    await a.close();
  });

  it("callback 400s on a bad/missing state", async () => {
    const a = await configuredApp(async () => { throw new Error("should not exchange"); });
    const res = await a.inject({
      method: "GET", url: "/v1/auth/google/callback?code=abc&state=wrong",
      cookies: { cadence_google_state: "right", cadence_session: (await cookie()).split("=")[1] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_state" });
    await a.close();
  });

  it("disconnect is owner-scoped (404 for another user's calendar)", async () => {
    // Seed a calendar owned by `otherId`.
    const [acct] = await tdb.sql<{ id: string }[]>`
      INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted, is_primary)
      VALUES (${otherId}, 'google', 'o@gmail.com', 'enc', true) RETURNING id`;
    const a = await configuredApp(async () => { throw new Error("unused"); });

    // First user cannot delete the other user's calendar.
    const forbidden = await a.inject({ method: "DELETE", url: `/v1/admin/calendars/${acct!.id}`, headers: { cookie: await cookie(userId) } });
    expect(forbidden.statusCode).toBe(404);

    // The owner can.
    const ok = await a.inject({ method: "DELETE", url: `/v1/admin/calendars/${acct!.id}`, headers: { cookie: await cookie(otherId) } });
    expect(ok.statusCode).toBe(204);
    await a.close();
  });

  it("set-primary is owner-scoped (404 for another user's calendar) and switches the flag", async () => {
    const [a1] = await tdb.sql<{ id: string }[]>`
      INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted, is_primary)
      VALUES (${otherId}, 'm365', 'o@example.com', 'enc', true) RETURNING id`;
    const [a2] = await tdb.sql<{ id: string }[]>`
      INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted, is_primary)
      VALUES (${otherId}, 'caldav', 'o-caldav', 'enc', false) RETURNING id`;
    const a = await configuredApp(async () => { throw new Error("unused"); });

    // A different user cannot set the owner's calendar primary.
    const forbidden = await a.inject({ method: "PATCH", url: `/v1/admin/calendars/${a2!.id}/primary`, headers: { cookie: await cookie(userId) } });
    expect(forbidden.statusCode).toBe(404);

    // The owner can — and it clears the previous primary in the same tx.
    const ok = await a.inject({ method: "PATCH", url: `/v1/admin/calendars/${a2!.id}/primary`, headers: { cookie: await cookie(otherId) } });
    expect(ok.statusCode).toBe(204);
    const rows = await tdb.sql<{ id: string; is_primary: boolean }[]>`
      SELECT id, is_primary FROM calendar_accounts WHERE user_id = ${otherId} ORDER BY external_id`;
    const byId = new Map(rows.map((r) => [r.id, r.is_primary]));
    expect(byId.get(a2!.id)).toBe(true);
    expect(byId.get(a1!.id)).toBe(false);
    await a.close();
  });

  it("CalDAV connect validates, upserts an ENCRYPTED caldav account, sets primary, and never leaks the app password", async () => {
    // Fresh host so this is the FIRST calendar → becomes primary.
    const [u] = await tdb.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('cal-cd','cd@example.com','CD','cal-cd') RETURNING id`;
    const cdId = u!.id;
    const a = await configuredApp(async () => { throw new Error("unused"); });

    const res = await a.inject({
      method: "POST", url: "/v1/admin/calendars/caldav",
      headers: { cookie: await cookie(cdId) },
      payload: { serverUrl: "https://caldav.fastmail.com", username: "cd@fastmail.com", appPassword: "super-secret-app-pw" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    // The 201 body carries a summary only — NEVER the app password / envelope.
    expect(body.calendar).toMatchObject({ provider: "caldav", externalId: FAKE_CALDAV_URL, isPrimary: true });
    expect(JSON.stringify(body)).not.toContain("super-secret-app-pw");
    expect(JSON.stringify(body)).not.toContain("appPassword");

    const rows = await tdb.sql<{ external_id: string; tokens_encrypted: string; is_primary: boolean }[]>`
      SELECT external_id, tokens_encrypted, is_primary FROM calendar_accounts WHERE user_id = ${cdId} AND provider = 'caldav'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.external_id).toBe(FAKE_CALDAV_URL);
    expect(rows[0]!.is_primary).toBe(true); // first calendar → primary
    // The app password is stored ENCRYPTED — the column must not contain the raw secret.
    expect(rows[0]!.tokens_encrypted).not.toContain("super-secret-app-pw");
    const env = JSON.parse(decryptToken(rows[0]!.tokens_encrypted, ENC_KEY)) as { appPassword: string; calendarUrl: string; username: string };
    expect(env.appPassword).toBe("super-secret-app-pw");
    expect(env.calendarUrl).toBe(FAKE_CALDAV_URL);

    // The list endpoint exposes the caldav account WITHOUT the password or tokens.
    const list = await a.inject({ method: "GET", url: "/v1/admin/calendars", headers: { cookie: await cookie(cdId) } });
    const caldav = list.json().calendars.find((c: { provider: string }) => c.provider === "caldav");
    expect(caldav).toMatchObject({ provider: "caldav", externalId: FAKE_CALDAV_URL, isPrimary: true });
    const listStr = JSON.stringify(list.json());
    expect(listStr).not.toContain("super-secret-app-pw");
    expect(listStr).not.toContain("tokens");
    expect(listStr).not.toContain("appPassword");
    await a.close();
  });

  it("CalDAV connect honors an explicitly provided calendarUrl", async () => {
    const [u] = await tdb.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('cal-cd2','cd2@example.com','CD2','cal-cd2') RETURNING id`;
    const cdId = u!.id;
    const a = await configuredApp(async () => { throw new Error("unused"); });
    const chosen = "https://caldav.fastmail.com/dav/calendars/user/cd2/chosen/";
    const res = await a.inject({
      method: "POST", url: "/v1/admin/calendars/caldav",
      headers: { cookie: await cookie(cdId) },
      payload: { serverUrl: "https://caldav.fastmail.com", username: "cd2@fastmail.com", appPassword: "pw2", calendarUrl: chosen },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().calendar.externalId).toBe(chosen);
    await a.close();
  });

  it("CalDAV connect 400s on bad credentials (validator throws) and writes nothing", async () => {
    const [u] = await tdb.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('cal-cd3','cd3@example.com','CD3','cal-cd3') RETURNING id`;
    const cdId = u!.id;
    const a = await configuredApp(async () => { throw new Error("unused"); }, undefined, badCaldavValidate);
    const res = await a.inject({
      method: "POST", url: "/v1/admin/calendars/caldav",
      headers: { cookie: await cookie(cdId) },
      payload: { serverUrl: "https://caldav.fastmail.com", username: "cd3@fastmail.com", appPassword: "wrong" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "caldav_connect_failed" });
    // The error body never carries the supplied password.
    expect(JSON.stringify(res.json())).not.toContain("wrong");
    const rows = await tdb.sql`SELECT 1 FROM calendar_accounts WHERE user_id = ${cdId}`;
    expect(rows).toHaveLength(0);
    await a.close();
  });

  it("CalDAV connect 400s on an invalid body (bad serverUrl)", async () => {
    const a = await configuredApp(async () => { throw new Error("unused"); });
    const res = await a.inject({
      method: "POST", url: "/v1/admin/calendars/caldav",
      headers: { cookie: await cookie(userId) },
      payload: { serverUrl: "not-a-url", username: "u", appPassword: "pw" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_body" });
    await a.close();
  });
});
