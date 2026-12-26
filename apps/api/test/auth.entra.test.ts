import { describe, it, expect } from "vitest";
import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet } from "jose";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import * as schema from "@cadence/db";
import { findFakeUserForUpdate, findFakeUsers } from "./helpers/fake-user-where.js";
import { makeIdTokenVerifier, buildAuthorizeUrl, microsoftJwksUrl, type EntraClaims, type TokenExchanger } from "../src/auth/entra.js";
import { authRoutes, type AuthDeps } from "../src/routes/auth.js";

const TENANT = "example-tenant-id";
const CLIENT = "cadence-client-id";

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "k1"; jwk.alg = "RS256";
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const issuer = `https://login.microsoftonline.com/${TENANT}/v2.0`;
  const verify = makeIdTokenVerifier({ tenantId: TENANT, clientId: CLIENT, jwks });
  const sign = (claims: Record<string, unknown>) =>
    new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(issuer).setAudience(CLIENT).setExpirationTime("5m").sign(privateKey);
  return { verify, sign };
}

describe("makeIdTokenVerifier", () => {
  it("accepts a token from the configured tenant and returns oid + email + name", async () => {
    const { verify, sign } = await setup();
    const token = await sign({ oid: "user-oid-1", tid: TENANT, preferred_username: "a@example.com", name: "Alice" });
    const claims = await verify(token);
    expect(claims).toEqual({
      oid: "user-oid-1",
      email: "a@example.com",
      name: "Alice",
      emailClaimPresent: false,
    });
  });

  it("keeps preferred_username as the contact email when both claims are present", async () => {
    const { verify, sign } = await setup();
    const token = await sign({
      oid: "user-oid-2",
      tid: TENANT,
      preferred_username: "upn@example.com",
      email: "mailbox@example.com",
      name: "Alice",
    });
    await expect(verify(token)).resolves.toMatchObject({
      email: "upn@example.com",
      emailClaimPresent: true,
    });
  });

  it("rejects a token from a different tenant", async () => {
    const { verify, sign } = await setup();
    const token = await sign({ oid: "x", tid: "some-other-tenant", preferred_username: "evil@elsewhere.com", name: "E" });
    await expect(verify(token)).rejects.toThrow(/tenant/i);
  });
});

describe("buildAuthorizeUrl", () => {
  it("builds a Microsoft authorize URL with the right params", () => {
    const url = new URL(buildAuthorizeUrl({
      tenantId: "T", clientId: "C", redirectUri: "https://cadence.example.com/v1/auth/callback", state: "xyz",
    }));
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/T/oauth2/v2.0/authorize");
    expect(url.searchParams.get("client_id")).toBe("C");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("https://cadence.example.com/v1/auth/callback");
    expect(url.searchParams.get("state")).toBe("xyz");
    expect(url.searchParams.get("scope")).toContain("Calendars.ReadWrite");
    expect(url.searchParams.get("scope")).toContain("openid");
  });
});

describe("microsoftJwksUrl", () => {
  it("points at the v2.0 discovery keys endpoint (not the 404ing well-known path)", () => {
    // Regression guard: the well-known/jwks.json path 404s and broke first login.
    expect(microsoftJwksUrl("T")).toBe("https://login.microsoftonline.com/T/discovery/v2.0/keys");
  });
});

// ---------------------------------------------------------------------------
// Callback slug generation (containerless: fake drizzle db, real authRoutes)
// ---------------------------------------------------------------------------

type UserRow = {
  id: string;
  entraOid: string | null;
  googleSub: string | null;
  cloudflareSub: string | null;
  email: string;
  name: string;
  slug: string;
  timezone: string;
};

/**
 * Minimal in-memory stand-in for the drizzle Db used by authRoutes. It
 * understands single-`eq()` where clauses and enforces the same unique
 * constraints as the real schema (entra_oid, email, slug) so the route's
 * collision handling is exercised honestly.
 */
function makeFakeDb() {
  const users: UserRow[] = [];
  const calendarAccounts: Array<Record<string, unknown>> = [];
  let seq = 0;

  const FIELDS: Record<string, keyof UserRow> = {
    id: "id",
    entra_oid: "entraOid",
    google_sub: "googleSub",
    cloudflare_sub: "cloudflareSub",
    email: "email",
    name: "name",
    slug: "slug",
    timezone: "timezone",
  };

  const findUser = (where: unknown): UserRow | undefined => findFakeUsers(users, FIELDS, where)[0];

  function insertUser(vals: Partial<UserRow>, conflictSet?: Partial<UserRow>): UserRow {
    if (vals.entraOid != null) {
      const byOid = users.find((u) => u.entraOid === vals.entraOid);
      if (byOid) {
        if (!conflictSet) throw new Error('duplicate key value violates unique constraint "users_entra_oid_unique"');
        Object.assign(byOid, conflictSet);
        return byOid;
      }
    }
    if (users.some((u) => u.slug === vals.slug)) {
      throw new Error('duplicate key value violates unique constraint "users_slug_unique"');
    }
    if (users.some((u) => u.email === vals.email)) {
      throw new Error('duplicate key value violates unique constraint "users_email_unique"');
    }
    const row: UserRow = {
      id: `user-${++seq}`,
      timezone: "UTC",
      entraOid: null,
      googleSub: null,
      cloudflareSub: null,
      email: "",
      name: "",
      slug: "",
      ...vals,
    };
    users.push(row);
    return row;
  }

  function upsertCalendarAccount(vals: Record<string, unknown>, conflictSet?: Record<string, unknown>): Record<string, unknown> {
    const hit = calendarAccounts.find((a) => a.userId === vals.userId && a.provider === vals.provider);
    if (hit) {
      if (!conflictSet) throw new Error("duplicate key value violates unique constraint");
      Object.assign(hit, conflictSet);
      return hit;
    }
    calendarAccounts.push(vals);
    return vals;
  }

  const db = {
    query: {
      users: {
        findFirst: async ({ where }: { where: unknown }) => findUser(where),
        findMany: async ({ where }: { where: unknown }) => findFakeUsers(users, FIELDS, where),
      },
    },
    insert(table: unknown) {
      return {
        values(vals: Record<string, unknown>) {
          const run = (conflictSet?: Record<string, unknown>) =>
            table === schema.users
              ? insertUser(vals as Partial<UserRow>, conflictSet as Partial<UserRow> | undefined)
              : upsertCalendarAccount(vals, conflictSet);
          return {
            returning: async () => [run()],
            onConflictDoUpdate(opts: { target: unknown; set: Record<string, unknown> }) {
              return {
                returning: async () => [run(opts.set)],
                then(onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
                  return Promise.resolve().then(() => run(opts.set)).then(onFulfilled, onRejected);
                },
              };
            },
          };
        },
      };
    },
    update(_table: unknown) {
      return {
        set(vals: Partial<UserRow>) {
          return {
            where: (where: unknown) => {
              const run = async () => {
                const row = findFakeUserForUpdate(users, FIELDS, where);
                if (row) Object.assign(row, vals);
                return row ? [{ id: row.id }] : [];
              };
              return {
                returning: run,
                then: (ok?: (v: unknown) => unknown, err?: (e: unknown) => unknown) =>
                  run().then(ok, err),
              };
            },
          };
        },
      };
    },
  };

  return { db: db as unknown as AuthDeps["db"], users, calendarAccounts };
}

async function makeAuthApp(db: AuthDeps["db"]) {
  const current: EntraClaims = { oid: "", email: "", name: "", emailClaimPresent: false };
  const app = Fastify({ logger: false });
  await app.register(cookie, { secret: "s".repeat(48) });
  const exchange: TokenExchanger = async () => ({ idToken: "idt", accessToken: "at", refreshToken: "rt", expiresIn: 3600 });
  await authRoutes(app, {
    webBaseUrl: "http://localhost:5173",
    sessionSecret: "s".repeat(48),
    tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
    secureCookies: false,
    db,
    entra: {
      tenantId: TENANT,
      clientId: CLIENT,
      redirectUri: "http://localhost:3000/v1/auth/callback",
      exchange,
      verifyIdToken: async () => ({ ...current }),
    },
  });
  const login = (claims: EntraClaims) => {
    Object.assign(current, claims);
    return app.inject({
      method: "GET",
      url: "/v1/auth/callback?code=c&state=st",
      cookies: { cadence_oauth_state: "st" },
    });
  };
  return { app, login };
}

describe("auth callback slug generation", () => {
  it("first login creates the user with the email local part as slug", async () => {
    const fake = makeFakeDb();
    const { app, login } = await makeAuthApp(fake.db);
    const res = await login({ oid: "oid-dana", email: "dana@example.com", name: "Dana" });
    expect(res.statusCode).toBe(302);
    expect(fake.users).toHaveLength(1);
    expect(fake.users[0]).toMatchObject({ entraOid: "oid-dana", email: "dana@example.com", slug: "dana" });
    await app.close();
  });

  it("appends -2, -3, ... when the slug is taken by a different entraOid", async () => {
    const fake = makeFakeDb();
    // Existing user holds the "dana" slug under a different email so the unique
    // email constraint does not fire — only the slug collision path is under test.
    fake.users.push({
      id: "user-0",
      entraOid: "oid-existing",
      googleSub: null,
      cloudflareSub: null,
      email: "existing@example.com",
      name: "Dana W",
      slug: "dana",
      timezone: "UTC",
    });
    const { app, login } = await makeAuthApp(fake.db);

    const second = await login({ oid: "oid-2", email: "dana@example.com", name: "Dana E" });
    expect(second.statusCode).toBe(302);
    expect(fake.users.find((u) => u.entraOid === "oid-2")?.slug).toBe("dana-2");

    const third = await login({ oid: "oid-3", email: "dana@corp.example", name: "Dana C" });
    expect(third.statusCode).toBe(302);
    expect(fake.users.find((u) => u.entraOid === "oid-3")?.slug).toBe("dana-3");
    await app.close();
  });

  it("keeps the existing slug on re-login while updating email and name", async () => {
    const fake = makeFakeDb();
    const { app, login } = await makeAuthApp(fake.db);
    await login({ oid: "oid-dana", email: "dana@example.com", name: "Dana" });
    const again = await login({ oid: "oid-dana", email: "dana.w@example.com", name: "Dana W" });
    expect(again.statusCode).toBe(302);
    expect(fake.users).toHaveLength(1);
    expect(fake.users[0]).toMatchObject({ email: "dana.w@example.com", name: "Dana W", slug: "dana" });
    await app.close();
  });

  it("falls back to the 'user' base when the email local part sanitizes to empty", async () => {
    const fake = makeFakeDb();
    const { app, login } = await makeAuthApp(fake.db);
    const res = await login({ oid: "oid-cjk", email: "纯汉字@x.com", name: "汉" });
    expect(res.statusCode).toBe(302);
    expect(fake.users[0]?.slug).toBe("user");
    await app.close();
  });

  it("does not link onto an existing Google-only account even when the ID token has an email claim", async () => {
    const fake = makeFakeDb();
    fake.users.push({
      id: "user-0",
      entraOid: null,
      googleSub: "g-existing",
      cloudflareSub: null,
      email: "host@example.com",
      name: "Host",
      slug: "host",
      timezone: "UTC",
    });
    const { app, login } = await makeAuthApp(fake.db);
    const res = await login({
      oid: "oid-new",
      email: "host@example.com",
      name: "Host",
      emailClaimPresent: true,
    });
    expect(res.statusCode).toBe(400);
    expect(fake.users).toHaveLength(1);
    expect(fake.users[0]?.entraOid).toBeNull();
    expect(fake.users[0]?.googleSub).toBe("g-existing");
    await app.close();
  });

  it("does not pair fresh calendar tokens with a stale email after a contact collision", async () => {
    const fake = makeFakeDb();
    const { app, login } = await makeAuthApp(fake.db);
    const first = await login({ oid: "oid-bob", email: "bob@example.com", name: "Bob", emailClaimPresent: true });
    expect(first.statusCode).toBe(302);
    const tokensBefore = fake.calendarAccounts[0]?.tokensEncrypted;
    fake.users.push({
      id: "user-other",
      entraOid: "oid-other",
      googleSub: null,
      cloudflareSub: null,
      email: "taken@example.com",
      name: "Other",
      slug: "taken",
      timezone: "UTC",
    });

    const again = await login({ oid: "oid-bob", email: "taken@example.com", name: "Bob", emailClaimPresent: true });
    expect(again.statusCode).toBe(302);
    expect(fake.users.find((u) => u.entraOid === "oid-bob")?.email).toBe("bob@example.com");
    expect(fake.calendarAccounts).toHaveLength(1);
    expect(fake.calendarAccounts[0]).toMatchObject({
      userId: fake.users.find((u) => u.entraOid === "oid-bob")?.id,
      externalId: "bob@example.com",
      tokensEncrypted: tokensBefore,
    });
    await app.close();
  });

  it("does not link onto an existing Cloudflare-only account by email", async () => {
    const fake = makeFakeDb();
    fake.users.push({
      id: "user-0",
      entraOid: null,
      googleSub: null,
      cloudflareSub: "cf-existing",
      email: "cf-host@example.com",
      name: "CF Host",
      slug: "cf-host",
      timezone: "UTC",
    });
    const { app, login } = await makeAuthApp(fake.db);
    const res = await login({
      oid: "oid-cf",
      email: "cf-host@example.com",
      name: "CF Host",
      emailClaimPresent: true,
    });
    expect(res.statusCode).toBe(400);
    expect(fake.users).toHaveLength(1);
    expect(fake.users[0]?.entraOid).toBeNull();
    expect(fake.users[0]?.cloudflareSub).toBe("cf-existing");
    await app.close();
  });
});
