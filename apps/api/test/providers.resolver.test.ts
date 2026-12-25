import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ExternalRef } from "@cadence/shared";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { encryptToken } from "../src/crypto.js";
import { makeProviderResolver } from "../src/providers.js";

const KEY = Buffer.alloc(32, 5).toString("base64");
const GOOGLE = { clientId: "gid", clientSecret: "gsecret" };

let tdb: TestDb;
let db: Db;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

/** Insert a user and return its id. */
async function makeUser(slug: string): Promise<string> {
  const [u] = await tdb.sql<{ id: string }[]>`
    INSERT INTO users (entra_oid, email, name, slug)
    VALUES (${slug}, ${`${slug}@example.com`}, ${slug}, ${slug}) RETURNING id`;
  return u!.id;
}

/** Insert a calendar account for a user. Token never near expiry → no refresh call. */
async function addAccount(
  userId: string,
  provider: string,
  externalId: string,
  opts: { primary?: boolean; createdAt?: string } = {},
): Promise<void> {
  const env = { accessToken: `tok-${provider}`, refreshToken: "rt", expiresAt: Date.now() + 3600_000 };
  await tdb.sql`
    INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted, is_primary, created_at)
    VALUES (${userId}, ${provider}, ${externalId}, ${encryptToken(JSON.stringify(env), KEY)}, ${opts.primary ?? false},
            ${opts.createdAt ?? new Date().toISOString()})`;
}

describe("makeProviderResolver – primary selection + provider branch", () => {
  it("builds a GraphProvider for an m365 account (existing behavior unchanged)", async () => {
    const userId = await makeUser("res-m365");
    await addAccount(userId, "m365", "res-m365@example.com", { primary: true });
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);
    const { provider, externalId, accessToken } = await resolve(userId);
    expect(provider.name).toBe("m365");
    expect(externalId).toBe("res-m365@example.com");
    expect(accessToken).toBe("tok-m365");
  });

  it("builds a GoogleProvider for a google account", async () => {
    const userId = await makeUser("res-google");
    await addAccount(userId, "google", "res-google@gmail.com", { primary: true });
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);
    const { provider, externalId, accessToken } = await resolve(userId);
    expect(provider.name).toBe("google");
    expect(externalId).toBe("res-google@gmail.com");
    expect(accessToken).toBe("tok-google");
  });

  it("builds a CalDavProvider for a caldav account (decrypts the app-password envelope)", async () => {
    const userId = await makeUser("res-caldav");
    // CalDAV stores an app-password ENVELOPE (not an OAuth token) — the resolver
    // must decrypt it and construct a CalDavProvider without any OAuth refresh.
    const envelope = {
      serverUrl: "https://caldav.fastmail.com",
      username: "res-caldav@fastmail.com",
      appPassword: "app-secret-pw",
      calendarUrl: "https://caldav.fastmail.com/dav/calendars/user/x/abc/",
    };
    await tdb.sql`
      INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted, is_primary)
      VALUES (${userId}, 'caldav', ${envelope.calendarUrl}, ${encryptToken(JSON.stringify(envelope), KEY)}, true)`;
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);
    const { provider, externalId, accessToken } = await resolve(userId);
    expect(provider.name).toBe("caldav");
    expect(externalId).toBe(envelope.calendarUrl);
    // accessToken is unused for CalDAV and must NOT carry the app password.
    expect(accessToken).toBe("");
    expect(accessToken).not.toContain("app-secret-pw");
  });

  it("picks the primary account when a host has more than one provider", async () => {
    const userId = await makeUser("res-multi");
    await addAccount(userId, "m365", "res-multi@example.com", { primary: false });
    await addAccount(userId, "google", "res-multi@gmail.com", { primary: true });
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);
    const { provider } = await resolve(userId);
    // The google account is primary → resolver builds the Google backend.
    expect(provider.name).toBe("google");
  });

  it("falls back deterministically (no primary flagged) to the oldest account", async () => {
    const userId = await makeUser("res-fallback");
    // Explicit created_at: same-millisecond inserts tie on now() and the uuid
    // tiebreak is random — the m365 account must be strictly older to win.
    await addAccount(userId, "m365", "res-fallback@example.com", { primary: false, createdAt: "2026-01-01T00:00:00Z" });
    await addAccount(userId, "google", "res-fallback@gmail.com", { primary: false, createdAt: "2026-01-02T00:00:00Z" });
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);
    const { provider } = await resolve(userId);
    expect(provider.name).toBe("m365");
  });

  it("throws when the host has no calendar account", async () => {
    const userId = await makeUser("res-none");
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);
    await expect(resolve(userId)).rejects.toThrow(/no calendar account/i);
  });
});

describe("makeProviderResolver – resolveForRef (provider-aware routing)", () => {
  it("routes a google ref to the Google backend and an m365 ref to Graph", async () => {
    const userId = await makeUser("ref-routing");
    // Host has BOTH providers; the m365 one is primary (so plain resolve != ref provider).
    await addAccount(userId, "m365", "ref-routing@example.com", { primary: true });
    await addAccount(userId, "google", "ref-routing@gmail.com", { primary: false });
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);

    const googleRef: ExternalRef = {
      hostId: userId, provider: "google", externalId: "ref-routing@gmail.com", eventId: "g-evt-1",
    };
    const m365Ref: ExternalRef = {
      hostId: userId, provider: "m365", externalId: "ref-routing@example.com", eventId: "m-evt-1",
    };

    const g = await resolve.resolveForRef(googleRef);
    expect(g.provider.name).toBe("google");
    expect(g.externalId).toBe("ref-routing@gmail.com");
    expect(g.accessToken).toBe("tok-google");

    const m = await resolve.resolveForRef(m365Ref);
    expect(m.provider.name).toBe("m365");
    expect(m.externalId).toBe("ref-routing@example.com");
    expect(m.accessToken).toBe("tok-m365");

    // Sanity: the PRIMARY (host-keyed) resolve would have built the m365 provider
    // for BOTH — which is exactly the bug resolveForRef fixes.
    const primary = await resolve(userId);
    expect(primary.provider.name).toBe("m365");
  });

  it("routes by provider + externalId across three connected providers", async () => {
    const userId = await makeUser("ref-three");
    await addAccount(userId, "m365", "primary-cal@example.com", { primary: true });
    await addAccount(userId, "google", "cal-a@gmail.com", { primary: false });
    // A caldav account (Plan 18) stored as the real app-password envelope.
    const caldavUrl = "https://caldav.fastmail.com/dav/calendars/user/three/abc/";
    const caldavEnvelope = {
      serverUrl: "https://caldav.fastmail.com", username: "three@fastmail.com",
      appPassword: "app-secret-pw", calendarUrl: caldavUrl,
    };
    await tdb.sql`
      INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted, is_primary)
      VALUES (${userId}, 'caldav', ${caldavUrl},
              ${encryptToken(JSON.stringify(caldavEnvelope), KEY)},
              false)`;
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);

    // A google ref routes to the Google backend (not the primary m365 one)...
    const g = await resolve.resolveForRef({ hostId: userId, provider: "google", externalId: "cal-a@gmail.com", eventId: "evt" });
    expect(g.provider.name).toBe("google");
    expect(g.externalId).toBe("cal-a@gmail.com");
    expect(g.accessToken).toBe("tok-google");

    // ...and a caldav ref routes to the CalDAV backend (decrypts the envelope).
    const c = await resolve.resolveForRef({ hostId: userId, provider: "caldav", externalId: caldavUrl, eventId: "evt" });
    expect(c.provider.name).toBe("caldav");
    expect(c.externalId).toBe(caldavUrl);
    expect(c.accessToken).toBe("");
  });

  it("throws when no account matches the ref's provider", async () => {
    const userId = await makeUser("ref-missing");
    await addAccount(userId, "m365", "ref-missing@example.com", { primary: true });
    const resolve = makeProviderResolver(db, KEY, undefined, GOOGLE);
    const ref: ExternalRef = {
      hostId: userId, provider: "google", externalId: "nope@gmail.com", eventId: "evt",
    };
    await expect(resolve.resolveForRef(ref)).rejects.toThrow(/no google calendar account/i);
  });
});
