import { describe, it, expect } from "vitest";
import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet, type JWTVerifyGetKey } from "jose";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import * as schema from "@cadence/db";
import { findFakeUserForUpdate, findFakeUsers } from "./helpers/fake-user-where.js";
import {
  normalizeCloudflareTeamDomain,
  CloudflareTeamDomainError,
  extractCloudflareJwt,
  makeCloudflareAccessVerifier,
  cloudflareLogoutUrl,
} from "../src/auth/cloudflare.js";
import { loadConfig } from "../src/config.js";
import { authRoutes, type AuthDeps } from "../src/routes/auth.js";
import { signSession } from "../src/auth/session.js";

const TEAM = "https://acme.cloudflareaccess.com";
const AUD = "policy-aud-tag";

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "cf1";
  jwk.alg = "RS256";
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const verify = makeCloudflareAccessVerifier({
    teamDomain: TEAM,
    aud: AUD,
    jwks,
  });
  const sign = (claims: Record<string, unknown>, extra?: {
    iss?: string;
    aud?: string | string[];
    exp?: string;
    alg?: "RS256" | "HS256";
    key?: CryptoKey;
  }) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: extra?.alg ?? "RS256", kid: "cf1" })
      .setIssuer(extra?.iss ?? TEAM)
      .setAudience(extra?.aud ?? AUD)
      .setIssuedAt()
      .setExpirationTime(extra?.exp ?? "5m")
      .sign(extra?.key ?? privateKey);
  return { verify, sign, jwks, privateKey };
}

describe("normalizeCloudflareTeamDomain", () => {
  it("accepts bare host and https URL", () => {
    expect(normalizeCloudflareTeamDomain("acme.cloudflareaccess.com")).toBe(TEAM);
    expect(normalizeCloudflareTeamDomain("https://acme.cloudflareaccess.com")).toBe(TEAM);
    expect(normalizeCloudflareTeamDomain("https://acme.cloudflareaccess.com/")).toBe(TEAM);
  });

  it("rejects path, query, http, credentials, and IP literals", () => {
    expect(() => normalizeCloudflareTeamDomain("https://acme.cloudflareaccess.com/cdn-cgi")).toThrow(CloudflareTeamDomainError);
    expect(() => normalizeCloudflareTeamDomain("https://acme.cloudflareaccess.com?x=1")).toThrow(CloudflareTeamDomainError);
    expect(() => normalizeCloudflareTeamDomain("http://acme.cloudflareaccess.com")).toThrow(CloudflareTeamDomainError);
    expect(() => normalizeCloudflareTeamDomain("https://user:pass@acme.cloudflareaccess.com")).toThrow(CloudflareTeamDomainError);
    expect(() => normalizeCloudflareTeamDomain("https://127.0.0.1")).toThrow(CloudflareTeamDomainError);
    expect(() => normalizeCloudflareTeamDomain("")).toThrow(CloudflareTeamDomainError);
  });

  it("loadConfig rejects invalid CF_ACCESS_TEAM_DOMAIN", () => {
    expect(() =>
      loadConfig({
        CF_ACCESS_TEAM_DOMAIN: "https://evil.example/path",
        CF_ACCESS_AUD: "aud",
      }),
    ).toThrow(/path|CF_ACCESS_TEAM_DOMAIN/i);
  });
});

describe("extractCloudflareJwt", () => {
  it("prefers Cf-Access-Jwt-Assertion header over cookie", () => {
    expect(
      extractCloudflareJwt(
        { "cf-access-jwt-assertion": "header-jwt" },
        { CF_Authorization: "cookie-jwt" },
      ),
    ).toBe("header-jwt");
  });

  it("falls back to CF_Authorization cookie", () => {
    expect(extractCloudflareJwt({}, { CF_Authorization: "cookie-jwt" })).toBe("cookie-jwt");
  });

  it("returns null when neither is present", () => {
    expect(extractCloudflareJwt({}, {})).toBeNull();
  });
});

describe("makeCloudflareAccessVerifier", () => {
  it("accepts a valid RS256 Access JWT", async () => {
    const { verify, sign } = await setup();
    const token = await sign({ sub: "cf-sub", email: "a@acme.com", name: "Alice" });
    await expect(verify(token)).resolves.toMatchObject({
      sub: "cf-sub",
      email: "a@acme.com",
      name: "Alice",
    });
  });

  it("rejects a bad signature", async () => {
    const { verify } = await setup();
    const other = await generateKeyPair("RS256");
    const token = await new SignJWT({ sub: "x", email: "a@acme.com" })
      .setProtectedHeader({ alg: "RS256", kid: "cf1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(other.privateKey);
    await expect(verify(token)).rejects.toThrow();
  });

  it("rejects wrong aud", async () => {
    const { verify, sign } = await setup();
    const token = await sign({ sub: "x", email: "a@acme.com" }, { aud: "wrong-aud" });
    await expect(verify(token)).rejects.toThrow();
  });

  it("rejects wrong iss", async () => {
    const { verify, sign } = await setup();
    const token = await sign({ sub: "x", email: "a@acme.com" }, { iss: "https://other.cloudflareaccess.com" });
    await expect(verify(token)).rejects.toThrow();
  });

  it("rejects expired JWT", async () => {
    const { verify, privateKey } = await setup();
    const token = await new SignJWT({ sub: "x", email: "a@acme.com" })
      .setProtectedHeader({ alg: "RS256", kid: "cf1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(privateKey);
    await expect(verify(token)).rejects.toThrow();
  });

  it("rejects missing email", async () => {
    const { verify, sign } = await setup();
    const token = await sign({ sub: "x" });
    await expect(verify(token)).rejects.toThrow(/email/i);
  });

  it("enforces CF_ACCESS_ALLOWED_DOMAINS", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "cf1";
    jwk.alg = "RS256";
    const jwks = createLocalJWKSet({ keys: [jwk] });
    const verify = makeCloudflareAccessVerifier({
      teamDomain: TEAM,
      aud: AUD,
      allowedDomains: ["acme.com"],
      jwks,
    });
    const bad = await new SignJWT({ sub: "x", email: "person@gmail.com" })
      .setProtectedHeader({ alg: "RS256", kid: "cf1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(privateKey);
    await expect(verify(bad)).rejects.toThrow(/CF_ACCESS_ALLOWED_DOMAINS|domain/i);
  });
});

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

function makeFakeDb() {
  const users: UserRow[] = [];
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
  const db = {
    query: {
      users: {
        findFirst: async ({ where }: { where: unknown }) => findFakeUsers(users, FIELDS, where)[0],
        findMany: async ({ where }: { where: unknown }) => findFakeUsers(users, FIELDS, where),
      },
    },
    insert(table: unknown) {
      return {
        values(vals: Record<string, unknown>) {
          return {
            returning: async () => {
              if (table !== schema.users) return [{}];
              const row: UserRow = {
                id: `user-${++seq}`,
                timezone: "UTC",
                entraOid: null,
                googleSub: null,
                cloudflareSub: null,
                email: "",
                name: "",
                slug: "",
                ...(vals as Partial<UserRow>),
              };
              users.push(row);
              return [row];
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
  return { db: db as unknown as AuthDeps["db"], users };
}

describe("cloudflare auth routes", () => {
  it("rejects login when JWT is missing (never trusts email header alone)", async () => {
    const { jwks } = await setup();
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      cloudflare: { teamDomain: TEAM, aud: AUD, allowedDomains: [], jwks, autoExchange: false },
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/cloudflare/login",
      headers: { "cf-access-authenticated-user-email": "spoofed@acme.com" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: "missing_access_jwt" });
    expect(fake.users).toHaveLength(0);
    await app.close();
  });

  it("exchanges a valid Access JWT for a Cadence session", async () => {
    const { sign, jwks } = await setup();
    const token = await sign({ sub: "cf-1", email: "host@acme.com", name: "Host" });
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      cloudflare: { teamDomain: TEAM, aud: AUD, allowedDomains: ["acme.com"], jwks },
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/cloudflare/login",
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("http://localhost:5173/admin");
    expect(fake.users[0]).toMatchObject({ cloudflareSub: "cf-1", email: "host@acme.com" });
    expect(res.cookies.some((c) => c.name === "cadence_session")).toBe(true);
    await app.close();
  });

  it("logout returns Cloudflare Access logout URL when session was via Access", async () => {
    const { sign, jwks } = await setup();
    const token = await sign({ sub: "cf-2", email: "b@acme.com", name: "B" });
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      cloudflare: { teamDomain: TEAM, aud: AUD, allowedDomains: [], jwks },
    });
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/cloudflare",
      headers: { "cf-access-jwt-assertion": token },
    });
    const session = login.cookies.find((c) => c.name === "cadence_session")!;
    const logout = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      cookies: { cadence_session: session.value },
    });
    expect(logout.statusCode).toBe(200);
    expect(logout.json()).toMatchObject({ logoutUrl: cloudflareLogoutUrl(TEAM) });
    await app.close();
  });

  it("reuses one JWKS verifier for /v1/auth/me auto-exchange across requests", async () => {
    const { sign, jwks } = await setup();
    const token = await sign({ sub: "cf-me", email: "me@acme.com", name: "Me" });
    let jwksCalls = 0;
    const counting: JWTVerifyGetKey = async (protectedHeader, jwt) => {
      jwksCalls += 1;
      return jwks(protectedHeader, jwt);
    };
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      cloudflare: { teamDomain: TEAM, aud: AUD, allowedDomains: ["acme.com"], jwks: counting },
    });
    const first = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(second.statusCode).toBe(200);
    expect(jwksCalls).toBe(2);
    expect(fake.users).toHaveLength(1);
    await app.close();
  });

  it("does not auto-exchange an Access JWT on /me when autoExchange is false", async () => {
    const { sign, jwks } = await setup();
    const token = await sign({ sub: "cf-mixed", email: "mixed@acme.com", name: "Mixed" });
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      entra: {
        tenantId: "t",
        clientId: "c",
        redirectUri: "http://localhost:3000/v1/auth/callback",
        exchange: async () => {
          throw new Error("unused");
        },
        verifyIdToken: async () => {
          throw new Error("unused");
        },
      },
      cloudflare: { teamDomain: TEAM, aud: AUD, allowedDomains: ["acme.com"], jwks, autoExchange: false },
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(res.statusCode).toBe(401);
    expect(fake.users).toHaveLength(0);
    await app.close();
  });

  it("skips /me Access auto-exchange after a non-Cloudflare logout until explicit login", async () => {
    const { sign, jwks } = await setup();
    const token = await sign({ sub: "cf-after-logout", email: "after@acme.com", name: "After" });
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      entra: {
        tenantId: "t",
        clientId: "c",
        redirectUri: "http://localhost:3000/v1/auth/callback",
        exchange: async () => {
          throw new Error("unused");
        },
        verifyIdToken: async () => {
          throw new Error("unused");
        },
      },
      cloudflare: { teamDomain: TEAM, aud: AUD, allowedDomains: ["acme.com"], jwks },
    });
    const entraSession = await signSession({ userId: "user-entra", authProvider: "entra" }, "s".repeat(48));
    const logout = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      cookies: { cadence_session: entraSession },
    });
    expect(logout.statusCode).toBe(204);
    const skip = logout.cookies.find((c) => c.name === "cadence_no_auto_cf");
    expect(skip?.value).toBe("1");

    const me = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: { "cf-access-jwt-assertion": token },
      cookies: { cadence_no_auto_cf: "1" },
    });
    expect(me.statusCode).toBe(401);
    expect(fake.users).toHaveLength(0);

    const login = await app.inject({
      method: "GET",
      url: "/v1/auth/cloudflare/login",
      headers: { "cf-access-jwt-assertion": token },
      cookies: { cadence_no_auto_cf: "1" },
    });
    expect(login.statusCode).toBe(302);
    const cleared = login.cookies.find((c) => c.name === "cadence_no_auto_cf");
    expect(cleared).toBeDefined();
    expect(cleared!.value === "" || Number(cleared!.maxAge) === 0).toBe(true);
    await app.close();
  });

  it("sets cadence_no_auto_cf on logout of a legacy session with no authProvider", async () => {
    const { sign, jwks } = await setup();
    const token = await sign({ sub: "cf-legacy", email: "legacy@acme.com", name: "Legacy" });
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      cloudflare: { teamDomain: TEAM, aud: AUD, allowedDomains: ["acme.com"], jwks },
    });
    const legacySession = await signSession({ userId: "user-legacy" }, "s".repeat(48));
    const logout = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      cookies: { cadence_session: legacySession },
    });
    expect(logout.statusCode).toBe(204);
    const skip = logout.cookies.find((c) => c.name === "cadence_no_auto_cf");
    expect(skip).toBeDefined();
    expect(skip?.value).toBe("1");

    const me = await app.inject({
      method: "GET",
      url: "/v1/auth/me",
      headers: { "cf-access-jwt-assertion": token },
      cookies: { cadence_no_auto_cf: "1" },
    });
    expect(me.statusCode).toBe(401);
    expect(fake.users).toHaveLength(0);
    await app.close();
  });

  it("does not link a Cloudflare login onto an existing Entra host by email", async () => {
    const { sign, jwks } = await setup();
    const token = await sign({ sub: "cf-takeover", email: "entra-host@acme.com", name: "Host" });
    const fake = makeFakeDb();
    fake.users.push({
      id: "user-entra",
      entraOid: "oid-host",
      googleSub: null,
      cloudflareSub: null,
      email: "entra-host@acme.com",
      name: "Host",
      slug: "entra-host",
      timezone: "UTC",
    });
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      cloudflare: { teamDomain: TEAM, aud: AUD, allowedDomains: ["acme.com"], jwks },
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/cloudflare/login",
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(res.statusCode).toBe(401);
    expect(fake.users).toHaveLength(1);
    expect(fake.users[0]).toMatchObject({ entraOid: "oid-host", cloudflareSub: null });
    expect(res.cookies.some((c) => c.name === "cadence_session")).toBe(false);
    await app.close();
  });
});
