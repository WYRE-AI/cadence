import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet, type JWTVerifyGetKey } from "jose";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import * as schema from "@cadence/db";
import { findFakeUserForUpdate, findFakeUsers } from "./helpers/fake-user-where.js";
import {
  buildGoogleWorkspaceAuthorizeUrl,
  makeGoogleWorkspaceIdTokenVerifier,
  pkceChallengeS256,
  parseDomainAllowlist,
  oauthTimingSafeEqual,
} from "../src/auth/google-workspace.js";
import { authRoutes, type AuthDeps } from "../src/routes/auth.js";

const CLIENT = "google-auth-client";

async function setupVerifier(opts?: { allowedDomains?: string[]; nonce?: string }) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "gk1";
  jwk.alg = "RS256";
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const nonce = opts?.nonce ?? "nonce-abc";
  const verify = makeGoogleWorkspaceIdTokenVerifier({
    clientId: CLIENT,
    nonce,
    allowedDomains: opts?.allowedDomains ?? ["acme.com"],
    jwks,
  });
  const sign = (claims: Record<string, unknown>, extra?: { iss?: string; aud?: string; exp?: string }) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "gk1" })
      .setIssuer(extra?.iss ?? "https://accounts.google.com")
      .setAudience(extra?.aud ?? CLIENT)
      .setExpirationTime(extra?.exp ?? "5m")
      .sign(privateKey);
  return { verify, sign, nonce, jwks };
}

describe("oauthTimingSafeEqual", () => {
  it("accepts equal strings and rejects mismatches without throwing on length", () => {
    expect(oauthTimingSafeEqual("abc", "abc")).toBe(true);
    expect(oauthTimingSafeEqual("abc", "abd")).toBe(false);
    expect(oauthTimingSafeEqual("short", "much-longer-value")).toBe(false);
    expect(oauthTimingSafeEqual(undefined, "abc")).toBe(false);
    expect(oauthTimingSafeEqual("abc", undefined)).toBe(false);
  });
});

describe("parseDomainAllowlist", () => {
  it("splits, trims, and lowercases", () => {
    expect(parseDomainAllowlist("Acme.COM, subsidiary.com ,")).toEqual(["acme.com", "subsidiary.com"]);
  });
});

describe("buildGoogleWorkspaceAuthorizeUrl", () => {
  it("includes PKCE S256, state, nonce, and optional hd", () => {
    const verifier = "v".repeat(43);
    const url = new URL(
      buildGoogleWorkspaceAuthorizeUrl({
        clientId: CLIENT,
        redirectUri: "https://app.example.com/v1/auth/google-workspace/callback",
        state: "st",
        nonce: "nn",
        codeChallenge: pkceChallengeS256(verifier),
        hd: "acme.com",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(pkceChallengeS256(verifier));
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("nonce")).toBe("nn");
    expect(url.searchParams.get("hd")).toBe("acme.com");
    expect(url.searchParams.get("scope")).toContain("openid");
  });
});

describe("makeGoogleWorkspaceIdTokenVerifier", () => {
  it("throws when the domain allowlist is empty (fail closed)", async () => {
    const { publicKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "gk1";
    const jwks = createLocalJWKSet({ keys: [jwk] });
    expect(() =>
      makeGoogleWorkspaceIdTokenVerifier({
        clientId: CLIENT,
        nonce: "n",
        allowedDomains: [],
        jwks,
      }),
    ).toThrow(/GOOGLE_AUTH_ALLOWED_DOMAINS/);
  });

  it("accepts a verified Workspace token", async () => {
    const { verify, sign } = await setupVerifier({ allowedDomains: ["acme.com"] });
    const token = await sign({
      sub: "g-sub-1",
      email: "a@acme.com",
      email_verified: true,
      name: "Alice",
      hd: "acme.com",
      nonce: "nonce-abc",
    });
    await expect(verify(token)).resolves.toMatchObject({
      sub: "g-sub-1",
      email: "a@acme.com",
      name: "Alice",
      hd: "acme.com",
    });
  });

  it("rejects email_verified=false", async () => {
    const { verify, sign } = await setupVerifier();
    const token = await sign({
      sub: "g1",
      email: "a@acme.com",
      email_verified: false,
      nonce: "nonce-abc",
    });
    await expect(verify(token)).rejects.toThrow(/email_verified/i);
  });

  it("rejects missing email_verified", async () => {
    const { verify, sign } = await setupVerifier();
    const token = await sign({
      sub: "g1",
      email: "a@acme.com",
      nonce: "nonce-abc",
    });
    await expect(verify(token)).rejects.toThrow(/email_verified/i);
  });

  it("rejects wrong nonce", async () => {
    const { verify, sign } = await setupVerifier({ nonce: "expected" });
    const token = await sign({
      sub: "g1",
      email: "a@acme.com",
      email_verified: true,
      nonce: "wrong",
    });
    await expect(verify(token)).rejects.toThrow(/nonce/i);
  });

  it("rejects a nonce with a different length (timing-safe compare)", async () => {
    const { verify, sign } = await setupVerifier({ nonce: "expected-nonce" });
    const token = await sign({
      sub: "g1",
      email: "a@acme.com",
      email_verified: true,
      hd: "acme.com",
      nonce: "short",
    });
    await expect(verify(token)).rejects.toThrow(/nonce/i);
  });

  it("rejects HS256 tokens (algorithms pinned to RS256)", async () => {
    const { verify } = await setupVerifier({ allowedDomains: ["acme.com"] });
    const hs = new TextEncoder().encode("not-the-rsa-key-but-long-enough!!");
    const token = await new SignJWT({
      sub: "g1",
      email: "a@acme.com",
      email_verified: true,
      hd: "acme.com",
      nonce: "nonce-abc",
    })
      .setProtectedHeader({ alg: "HS256", kid: "gk1" })
      .setIssuer("https://accounts.google.com")
      .setAudience(CLIENT)
      .setExpirationTime("5m")
      .sign(hs);
    await expect(verify(token)).rejects.toThrow();
  });

  it("rejects consumer accounts that lack hd", async () => {
    const { verify, sign } = await setupVerifier({ allowedDomains: ["acme.com"] });
    const token = await sign({
      sub: "g1",
      email: "person@gmail.com",
      email_verified: true,
      nonce: "nonce-abc",
    });
    await expect(verify(token)).rejects.toThrow(/hd/i);
  });

  it("rejects @gmail.com when GOOGLE_AUTH_ALLOWED_DOMAINS is set", async () => {
    const { verify, sign } = await setupVerifier({ allowedDomains: ["acme.com"] });
    const token = await sign({
      sub: "g1",
      email: "person@gmail.com",
      email_verified: true,
      hd: "gmail.com",
      nonce: "nonce-abc",
    });
    await expect(verify(token)).rejects.toThrow(/GOOGLE_AUTH_ALLOWED_DOMAINS|hd/i);
  });

  it("rejects when hd matches but email domain does not", async () => {
    const { verify, sign } = await setupVerifier({ allowedDomains: ["acme.com"] });
    const token = await sign({
      sub: "g1",
      email: "person@evil.com",
      email_verified: true,
      hd: "acme.com",
      nonce: "nonce-abc",
    });
    await expect(verify(token)).rejects.toThrow(/email domain/i);
  });

  it("rejects when email domain matches but hd is missing", async () => {
    const { verify, sign } = await setupVerifier({ allowedDomains: ["acme.com"] });
    const token = await sign({
      sub: "g1",
      email: "person@acme.com",
      email_verified: true,
      nonce: "nonce-abc",
    });
    await expect(verify(token)).rejects.toThrow(/hd/i);
  });

  it("rejects wrong audience", async () => {
    const { verify, sign } = await setupVerifier();
    const token = await sign(
      { sub: "g1", email: "a@acme.com", email_verified: true, nonce: "nonce-abc" },
      { aud: "other-client" },
    );
    await expect(verify(token)).rejects.toThrow();
  });

  it("rejects wrong issuer", async () => {
    const { verify, sign } = await setupVerifier();
    const token = await sign(
      { sub: "g1", email: "a@acme.com", email_verified: true, nonce: "nonce-abc" },
      { iss: "https://evil.example.com" },
    );
    await expect(verify(token)).rejects.toThrow(/issuer/i);
  });
});

// ---------------------------------------------------------------------------
// Route: state/nonce/PKCE cookies + provisioning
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

describe("google workspace auth routes", () => {
  it("login sets state/nonce/verifier cookies and redirects with PKCE", async () => {
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      googleWorkspace: {
        clientId: CLIENT,
        clientSecret: "secret",
        redirectUri: "http://localhost:3000/v1/auth/google-workspace/callback",
        allowedDomains: ["acme.com"],
      },
    });
    const res = await app.inject({ method: "GET", url: "/v1/auth/google-workspace/login" });
    expect(res.statusCode).toBe(302);
    const loc = new URL(res.headers.location!);
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
    expect(loc.searchParams.get("hd")).toBe("acme.com");
    expect(res.cookies.some((c) => c.name === "cadence_gw_oauth_state")).toBe(true);
    expect(res.cookies.some((c) => c.name === "cadence_gw_oauth_nonce")).toBe(true);
    expect(res.cookies.some((c) => c.name === "cadence_gw_oauth_verifier")).toBe(true);
    await app.close();
  });

  it("callback rejects mismatched state", async () => {
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      googleWorkspace: {
        clientId: CLIENT,
        clientSecret: "secret",
        redirectUri: "http://localhost:3000/v1/auth/google-workspace/callback",
        allowedDomains: ["acme.com"],
        exchange: async () => ({ idToken: "x", accessToken: "a", expiresIn: 3600 }),
      },
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/google-workspace/callback?code=c&state=wrong",
      cookies: {
        cadence_gw_oauth_state: "expected",
        cadence_gw_oauth_nonce: "n",
        cadence_gw_oauth_verifier: "v",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "invalid_state" });
    await app.close();
  });

  it("callback provisions a user and sets session when claims verify", async () => {
    const { sign, jwks } = await setupVerifier({ allowedDomains: ["acme.com"] });
    const idToken = await sign({
      sub: "gw-1",
      email: "dana@acme.com",
      email_verified: true,
      name: "Dana",
      hd: "acme.com",
      nonce: "nonce-abc",
    });
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      googleWorkspace: {
        clientId: CLIENT,
        clientSecret: "secret",
        redirectUri: "http://localhost:3000/v1/auth/google-workspace/callback",
        allowedDomains: ["acme.com"],
        jwks,
        exchange: async () => ({ idToken, accessToken: "at", expiresIn: 3600 }),
      },
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/google-workspace/callback?code=c&state=st",
      cookies: {
        cadence_gw_oauth_state: "st",
        cadence_gw_oauth_nonce: "nonce-abc",
        cadence_gw_oauth_verifier: "verifier",
      },
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("http://localhost:5173/admin");
    expect(fake.users).toHaveLength(1);
    expect(fake.users[0]).toMatchObject({ googleSub: "gw-1", email: "dana@acme.com", slug: "dana" });
    expect(res.cookies.some((c) => c.name === "cadence_session")).toBe(true);
    await app.close();
  });

  it("does not link a Google login onto an existing Entra host by email", async () => {
    const { sign, jwks } = await setupVerifier({ allowedDomains: ["acme.com"] });
    const idToken = await sign({
      sub: "gw-takeover",
      email: "entra-host@acme.com",
      email_verified: true,
      name: "Host",
      hd: "acme.com",
      nonce: "nonce-abc",
    });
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
      googleWorkspace: {
        clientId: CLIENT,
        clientSecret: "secret",
        redirectUri: "http://localhost:3000/v1/auth/google-workspace/callback",
        allowedDomains: ["acme.com"],
        jwks,
        exchange: async () => ({ idToken, accessToken: "at", expiresIn: 3600 }),
      },
    });
    const res = await app.inject({
      method: "GET",
      url: "/v1/auth/google-workspace/callback?code=c&state=st",
      cookies: {
        cadence_gw_oauth_state: "st",
        cadence_gw_oauth_nonce: "nonce-abc",
        cadence_gw_oauth_verifier: "verifier",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(fake.users).toHaveLength(1);
    expect(fake.users[0]).toMatchObject({ entraOid: "oid-host", googleSub: null });
    expect(res.cookies.some((c) => c.name === "cadence_session")).toBe(false);
    await app.close();
  });

  it("GET /v1/auth/providers lists google when configured", async () => {
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      googleWorkspace: {
        clientId: CLIENT,
        clientSecret: "secret",
        redirectUri: "http://localhost:3000/v1/auth/google-workspace/callback",
        allowedDomains: ["acme.com"],
      },
    });
    const res = await app.inject({ method: "GET", url: "/v1/auth/providers" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ providers: ["google"], defaultProvider: "google" });
    await app.close();
  });

  it("callback reuses the shared JWKS across requests", async () => {
    const { sign, jwks } = await setupVerifier({ allowedDomains: ["acme.com"] });
    let jwksCalls = 0;
    const counting: JWTVerifyGetKey = async (protectedHeader, token) => {
      jwksCalls += 1;
      return jwks(protectedHeader, token);
    };
    const idToken = await sign({
      sub: "gw-jwks",
      email: "jwks@acme.com",
      email_verified: true,
      name: "Jwks",
      hd: "acme.com",
      nonce: "nonce-abc",
    });
    const fake = makeFakeDb();
    const app = Fastify({ logger: false });
    await app.register(cookie, { secret: "s".repeat(48) });
    await authRoutes(app, {
      webBaseUrl: "http://localhost:5173",
      sessionSecret: "s".repeat(48),
      tokenEncKey: Buffer.alloc(32, 1).toString("base64"),
      secureCookies: false,
      db: fake.db,
      googleWorkspace: {
        clientId: CLIENT,
        clientSecret: "secret",
        redirectUri: "http://localhost:3000/v1/auth/google-workspace/callback",
        allowedDomains: ["acme.com"],
        jwks: counting,
        exchange: async () => ({ idToken, accessToken: "at", expiresIn: 3600 }),
      },
    });
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({
        method: "GET",
        url: "/v1/auth/google-workspace/callback?code=c&state=st",
        cookies: {
          cadence_gw_oauth_state: "st",
          cadence_gw_oauth_nonce: "nonce-abc",
          cadence_gw_oauth_verifier: "verifier",
        },
      });
      expect(res.statusCode).toBe(302);
    }
    expect(jwksCalls).toBe(2);
    await app.close();
  });
});

describe("JWKS instance reuse (source invariant)", () => {
  it("creates Cloudflare and Google JWKS once at registration, not per request", () => {
    const src = readFileSync(new URL("../src/routes/auth.ts", import.meta.url), "utf8");
    expect(src).toMatch(/const cloudflareVerify = deps\.cloudflare/);
    expect(src).toMatch(/const gwJwks = gw\.jwks \?\? makeGoogleWorkspaceJwks\(\)/);
    const meBlock = src.slice(src.indexOf('app.get("/v1/auth/me"'));
    expect(meBlock).not.toMatch(/makeCloudflareAccessVerifier/);
    expect(meBlock).toMatch(/cloudflareVerify/);
    const cb = src.slice(
      src.indexOf('app.get("/v1/auth/google-workspace/callback"'),
      src.indexOf("// ── Cloudflare Access"),
    );
    expect(cb).toMatch(/jwks: gwJwks/);
    expect(cb).not.toMatch(/createRemoteJWKSet/);
  });
});
