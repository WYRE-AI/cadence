import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet } from "jose";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { makeIdTokenVerifier, type TokenSet } from "../src/auth/entra.js";
import { decryptToken } from "../src/crypto.js";

const TENANT = "example-tenant"; const CLIENT = "cadence";
let tdb: TestDb; let db: Db;
let signId: (c: Record<string, unknown>) => Promise<string>;
let jwks: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey); jwk.kid = "k1"; jwk.alg = "RS256";
  jwks = createLocalJWKSet({ keys: [jwk] });
  const issuer = `https://login.microsoftonline.com/${TENANT}/v2.0`;
  signId = (c) => new SignJWT(c).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(issuer).setAudience(CLIENT).setExpirationTime("5m").sign(privateKey);
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

async function appWithAuth() {
  const idToken = await signId({ oid: "oid-1", tid: TENANT, preferred_username: "a@example.com", name: "Alice" });
  const exchange = async (): Promise<TokenSet> => ({ idToken, accessToken: "at", refreshToken: "rt", expiresIn: 3600 });
  return buildApp({
    config: loadConfig({ TOKEN_ENC_KEY: Buffer.alloc(32, 1).toString("base64"), SESSION_SECRET: "s".repeat(48) }),
    authDeps: {
      webBaseUrl: "http://localhost:5173", sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"), secureCookies: false, db,
      entra: {
        tenantId: TENANT, clientId: CLIENT, redirectUri: "http://localhost:3000/v1/auth/callback",
        exchange, verifyIdToken: makeIdTokenVerifier({ tenantId: TENANT, clientId: CLIENT, jwks }),
      },
    },
    adminDeps: { db, sessionSecret: "s".repeat(48), createBooking: async () => { throw new Error("unused in this test"); } },
  });
}

describe("auth BFF flow", () => {
  it("login redirects to Microsoft", async () => {
    const app = await appWithAuth();
    const res = await app.inject({ method: "GET", url: "/v1/auth/login" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("login.microsoftonline.com");
    await app.close();
  });

  it("callback exchanges code, upserts user, sets session; /me returns the user", async () => {
    const app = await appWithAuth();
    const login = await app.inject({ method: "GET", url: "/v1/auth/login" });
    const stateCookie = login.cookies.find((c) => c.name === "cadence_oauth_state")!;
    const cb = await app.inject({
      method: "GET",
      url: `/v1/auth/callback?code=abc&state=${stateCookie.value}`,
      cookies: { cadence_oauth_state: stateCookie.value },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("http://localhost:5173/admin");
    const session = cb.cookies.find((c) => c.name === "cadence_session")!;
    expect(session.value).toBeTruthy();

    const me = await app.inject({ method: "GET", url: "/v1/auth/me", cookies: { cadence_session: session.value } });
    expect(me.statusCode).toBe(200);
    // /me carries the user's slug so the admin can build the friendly booking link.
    expect(me.json()).toMatchObject({ email: "a@example.com", name: "Alice", slug: "a" });

    const rows = await tdb.sql`SELECT entra_oid FROM users WHERE entra_oid = 'oid-1'`;
    expect(rows).toHaveLength(1);

    const acct = await tdb.sql<{ tokens_encrypted: string }[]>`SELECT tokens_encrypted FROM calendar_accounts WHERE external_id = 'a@example.com'`;
    const env = JSON.parse(decryptToken(acct[0]!.tokens_encrypted, Buffer.alloc(32, 1).toString("base64"))) as { accessToken: string; refreshToken: string; expiresAt: number };
    expect(env.refreshToken).toBe("rt");
    expect(typeof env.expiresAt).toBe("number");
    expect(env.expiresAt).toBeGreaterThan(Date.now());

    await app.close();
  });

  it("/me returns 401 without a session", async () => {
    const app = await appWithAuth();
    const res = await app.inject({ method: "GET", url: "/v1/auth/me" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("callback returns 400 when token exchange throws (bad code / wrong tenant)", async () => {
    const failingExchange = async (): Promise<never> => { throw new Error("invalid_grant"); };
    const app = await buildApp({
      config: loadConfig({ TOKEN_ENC_KEY: Buffer.alloc(32, 1).toString("base64"), SESSION_SECRET: "s".repeat(48) }),
      authDeps: {
        webBaseUrl: "http://localhost:5173", sessionSecret: "s".repeat(48),
        tokenEncKey: Buffer.alloc(32, 1).toString("base64"), secureCookies: false, db,
        entra: {
          tenantId: TENANT, clientId: CLIENT, redirectUri: "http://localhost:3000/v1/auth/callback",
          exchange: failingExchange,
          verifyIdToken: makeIdTokenVerifier({ tenantId: TENANT, clientId: CLIENT, jwks }),
        },
      },
      adminDeps: { db, sessionSecret: "s".repeat(48), createBooking: async () => { throw new Error("unused in this test"); } },
    });

    const login = await app.inject({ method: "GET", url: "/v1/auth/login" });
    const stateCookie = login.cookies.find((c) => c.name === "cadence_oauth_state")!;
    const cb = await app.inject({
      method: "GET",
      url: `/v1/auth/callback?code=bad-code&state=${stateCookie.value}`,
      cookies: { cadence_oauth_state: stateCookie.value },
    });
    expect(cb.statusCode).toBe(400);
    expect(cb.json()).toMatchObject({ error: "auth_failed" });
    await app.close();
  });

  it("re-login upserts calendar account (no duplicate rows)", async () => {
    const app = await appWithAuth();

    // First login
    const login1 = await app.inject({ method: "GET", url: "/v1/auth/login" });
    const state1 = login1.cookies.find((c) => c.name === "cadence_oauth_state")!;
    await app.inject({ method: "GET", url: `/v1/auth/callback?code=abc&state=${state1.value}`, cookies: { cadence_oauth_state: state1.value } });

    // Second login with same oid
    const login2 = await app.inject({ method: "GET", url: "/v1/auth/login" });
    const state2 = login2.cookies.find((c) => c.name === "cadence_oauth_state")!;
    await app.inject({ method: "GET", url: `/v1/auth/callback?code=abc&state=${state2.value}`, cookies: { cadence_oauth_state: state2.value } });

    // Must be exactly one calendar_accounts row for this user
    const rows = await tdb.sql`
      SELECT ca.id FROM calendar_accounts ca
      JOIN users u ON u.id = ca.user_id
      WHERE u.entra_oid = 'oid-1' AND ca.provider = 'm365'
    `;
    expect(rows).toHaveLength(1);
    await app.close();
  });

  it("admin event-types: 401 without session, 200 with session", async () => {
    const app = await appWithAuth();
    const noauth = await app.inject({ method: "GET", url: "/v1/admin/event-types" });
    expect(noauth.statusCode).toBe(401);

    const login = await app.inject({ method: "GET", url: "/v1/auth/login" });
    const stateCookie = login.cookies.find((c) => c.name === "cadence_oauth_state")!;
    const cb = await app.inject({ method: "GET", url: `/v1/auth/callback?code=abc&state=${stateCookie.value}`, cookies: { cadence_oauth_state: stateCookie.value } });
    const session = cb.cookies.find((c) => c.name === "cadence_session")!;

    const ok = await app.inject({ method: "GET", url: "/v1/admin/event-types", cookies: { cadence_session: session.value } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toHaveProperty("eventTypes");
    await app.close();
  });
});
