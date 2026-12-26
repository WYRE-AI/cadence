import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { AuthProviderId, AuthProvidersResponse } from "@cadence/shared";
import { buildAuthorizeUrl, type EntraClaims, type TokenExchanger } from "../auth/entra.js";
import type { GoogleTokenExchanger } from "../auth/google.js";
import {
  buildGoogleWorkspaceAuthorizeUrl,
  makeGoogleWorkspaceIdTokenVerifier,
  makeGoogleWorkspaceJwks,
  makeGoogleWorkspaceTokenExchanger,
  oauthTimingSafeEqual,
  pkceChallengeS256,
  randomOAuthValue,
  type GoogleWorkspaceTokenExchanger,
  type GoogleWorkspaceClaims,
} from "../auth/google-workspace.js";
import {
  cloudflareLogoutUrl,
  extractCloudflareJwt,
  makeCloudflareAccessVerifier,
  type CloudflareAccessClaims,
} from "../auth/cloudflare.js";
import { signSession, readSession } from "../auth/session.js";
import { encryptToken } from "../crypto.js";
import { upsertGoogleAccount } from "../services/calendars.js";
import { provisionUser, provisionUserAccount } from "../services/users.js";
import type { JWTVerifyGetKey } from "jose";

/**
 * Google connect-flow callback dependencies. Present only when Google Calendar
 * is configured (fail-closed: the callback route isn't registered otherwise).
 * The connect *kickoff* lives in routes/calendars.ts; this is the redirect target.
 * Distinct from Google Workspace staff login (`googleWorkspace` below).
 */
export interface GoogleCallbackDeps {
  exchange: GoogleTokenExchanger;
  /** injectable fetch for the calendarList lookup (tests pass a fake) */
  fetchImpl?: typeof fetch;
}

export interface EntraAuthDeps {
  tenantId: string;
  clientId: string;
  redirectUri: string;
  exchange: TokenExchanger;
  verifyIdToken: (idToken: string) => Promise<EntraClaims>;
}

export interface GoogleWorkspaceAuthDeps {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  allowedDomains: string[];
  /** injectable for tests */
  exchange?: GoogleWorkspaceTokenExchanger;
  verifyIdTokenFactory?: (
    nonce: string,
  ) => (idToken: string) => Promise<GoogleWorkspaceClaims>;
  jwks?: JWTVerifyGetKey;
  fetchImpl?: typeof fetch;
}

export interface CloudflareAuthDeps {
  teamDomain: string; // normalized https://host
  aud: string;
  allowedDomains: string[];
  jwks?: JWTVerifyGetKey;
  /** Auto-exchange Access JWT → Cadence session on /me when no session yet. */
  autoExchange?: boolean;
}

export interface AuthDeps {
  webBaseUrl: string;
  sessionSecret: string;
  tokenEncKey: string;
  secureCookies: boolean;
  db: import("../db.js").Db;
  entra?: EntraAuthDeps;
  googleWorkspace?: GoogleWorkspaceAuthDeps;
  cloudflare?: CloudflareAuthDeps;
  /** Wired only when GOOGLE_CLIENT_ID is set — gates the google *calendar* callback. */
  google?: GoogleCallbackDeps;
  defaultProvider?: AuthProviderId;
}

const SESSION_COOKIE = "cadence_session";
const NO_AUTO_CF_COOKIE = "cadence_no_auto_cf";
const STATE_COOKIE = "cadence_oauth_state";
const GOOGLE_STATE_COOKIE = "cadence_google_state";
const GW_STATE_COOKIE = "cadence_gw_oauth_state";
const GW_NONCE_COOKIE = "cadence_gw_oauth_nonce";
const GW_VERIFIER_COOKIE = "cadence_gw_oauth_verifier";

/**
 * The calendar id to read/write for a freshly-connected Google account. Prefer
 * the user's primary calendar from `calendarList`; fall back to the well-known
 * `"primary"` alias if the lookup is unavailable (keeps the connect resilient).
 */
async function resolveGoogleCalendarId(accessToken: string, doFetch: typeof fetch): Promise<string> {
  try {
    const res = await doFetch("https://www.googleapis.com/calendar/v3/users/me/calendarList", {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return "primary";
    const json = (await res.json()) as { items?: Array<{ id: string; primary?: boolean }> };
    const primary = json.items?.find((c) => c.primary);
    return primary?.id ?? "primary";
  } catch {
    return "primary";
  }
}

function cookieOpts(secure: boolean) {
  return { httpOnly: true as const, sameSite: "lax" as const, path: "/", secure };
}

function enabledProviders(deps: AuthDeps): AuthProviderId[] {
  const out: AuthProviderId[] = [];
  if (deps.entra) out.push("entra");
  if (deps.googleWorkspace) out.push("google");
  if (deps.cloudflare) out.push("cloudflare");
  return out;
}

async function mintSession(
  reply: FastifyReply,
  deps: AuthDeps,
  userId: string,
  authProvider: AuthProviderId,
): Promise<void> {
  const session = await signSession({ userId, authProvider }, deps.sessionSecret);
  reply.setCookie(SESSION_COOKIE, session, cookieOpts(deps.secureCookies));
  reply.clearCookie(NO_AUTO_CF_COOKIE, { path: "/" });
}

export async function authRoutes(app: FastifyInstance, deps: AuthDeps): Promise<void> {
  const providers = enabledProviders(deps);

  // Process-lifetime Cloudflare Access verifier (shared JWKS cache).
  const cloudflareVerify = deps.cloudflare
    ? makeCloudflareAccessVerifier({
        teamDomain: deps.cloudflare.teamDomain,
        aud: deps.cloudflare.aud,
        allowedDomains: deps.cloudflare.allowedDomains,
        jwks: deps.cloudflare.jwks,
      })
    : null;

  app.get("/v1/auth/providers", async (_req, reply) => {
    const body: AuthProvidersResponse = {
      providers,
      ...(deps.defaultProvider && providers.includes(deps.defaultProvider)
        ? { defaultProvider: deps.defaultProvider }
        : providers[0]
          ? { defaultProvider: providers[0] }
          : {}),
    };
    return reply.send(body);
  });

  // ── Microsoft Entra ID ──────────────────────────────────────────────────
  if (deps.entra) {
    const entra = deps.entra;

    app.get("/v1/auth/login", async (req, reply) => {
      const state = randomBytes(32).toString("base64url");
      reply.setCookie(STATE_COOKIE, state, cookieOpts(deps.secureCookies));
      const url = buildAuthorizeUrl({
        tenantId: entra.tenantId,
        clientId: entra.clientId,
        redirectUri: entra.redirectUri,
        state,
      });
      return reply.redirect(url);
    });

    app.get("/v1/auth/callback", async (req, reply) => {
      const { code, state } = req.query as { code?: string; state?: string };
      const expected = req.cookies[STATE_COOKIE];
      if (!code || !oauthTimingSafeEqual(state, expected)) {
        return reply.code(400).send({ error: "invalid_state" });
      }
      try {
        const tokens = await entra.exchange(code);
        const claims = await entra.verifyIdToken(tokens.idToken);

        const provisioned = await provisionUserAccount(deps.db, {
          provider: "entra",
          subject: claims.oid,
          email: claims.email,
          name: claims.name,
          emailVerified: true,
          // Entra `email` is not proof of mailbox ownership (Microsoft: do not
          // use it for authorization). Match existing hosts by oid only.
          allowEmailLink: false,
        });
        const userId = provisioned.id;
        // Pair these tokens with the mailbox this login presented. If the profile
        // email could not be updated, the stored address is stale — do not write
        // the fresh grant against it, and do not retarget Graph at a colliding address.
        const mailbox = claims.email.trim().toLowerCase();
        if (provisioned.email === mailbox) {
          const expiresAt = Date.now() + tokens.expiresIn * 1000;
          const enc = encryptToken(
            JSON.stringify({
              refreshToken: tokens.refreshToken,
              accessToken: tokens.accessToken,
              expiresAt,
            }),
            deps.tokenEncKey,
          );
          await deps.db
            .insert(schema.calendarAccounts)
            .values({ userId, provider: "m365", externalId: mailbox, tokensEncrypted: enc })
            .onConflictDoUpdate({
              target: [schema.calendarAccounts.userId, schema.calendarAccounts.provider],
              set: { tokensEncrypted: enc, externalId: mailbox },
            });
        }

        await mintSession(reply, deps, userId, "entra");
        reply.clearCookie(STATE_COOKIE, { path: "/" });
        return reply.redirect(`${deps.webBaseUrl.replace(/\/$/, "")}/admin`);
      } catch (err) {
        console.error("auth callback failed", err);
        return reply.code(400).send({ error: "auth_failed" });
      }
    });
  } else {
    // Keep /v1/auth/login discoverable when Entra is off — point callers at providers.
    app.get("/v1/auth/login", async (_req, reply) => {
      if (deps.googleWorkspace) {
        return reply.redirect("/v1/auth/google-workspace/login");
      }
      if (deps.cloudflare) {
        return reply.redirect("/v1/auth/cloudflare/login");
      }
      return reply.code(503).send({ error: "no_auth_provider" });
    });
  }

  // ── Google Workspace OIDC ───────────────────────────────────────────────
  if (deps.googleWorkspace) {
    const gw = deps.googleWorkspace;
    const exchange =
      gw.exchange ??
      makeGoogleWorkspaceTokenExchanger({
        clientId: gw.clientId,
        clientSecret: gw.clientSecret,
        redirectUri: gw.redirectUri,
        fetchImpl: gw.fetchImpl,
      });
    // Reuse one JWKS set for the process lifetime (cache + cooldown live here).
    const gwJwks = gw.jwks ?? makeGoogleWorkspaceJwks();

    app.get("/v1/auth/google-workspace/login", async (_req, reply) => {
      const state = randomOAuthValue();
      const nonce = randomOAuthValue();
      const verifier = randomOAuthValue();
      const challenge = pkceChallengeS256(verifier);
      reply.setCookie(GW_STATE_COOKIE, state, cookieOpts(deps.secureCookies));
      reply.setCookie(GW_NONCE_COOKIE, nonce, cookieOpts(deps.secureCookies));
      reply.setCookie(GW_VERIFIER_COOKIE, verifier, cookieOpts(deps.secureCookies));
      const hd = gw.allowedDomains.length === 1 ? gw.allowedDomains[0] : undefined;
      const url = buildGoogleWorkspaceAuthorizeUrl({
        clientId: gw.clientId,
        redirectUri: gw.redirectUri,
        state,
        nonce,
        codeChallenge: challenge,
        hd,
      });
      return reply.redirect(url);
    });

    app.get("/v1/auth/google-workspace/callback", async (req, reply) => {
      const { code, state } = req.query as { code?: string; state?: string };
      const expectedState = req.cookies[GW_STATE_COOKIE];
      const nonce = req.cookies[GW_NONCE_COOKIE];
      const verifier = req.cookies[GW_VERIFIER_COOKIE];
      if (!code || !oauthTimingSafeEqual(state, expectedState) || !nonce || !verifier) {
        return reply.code(400).send({ error: "invalid_state" });
      }
      try {
        const tokens = await exchange(code, verifier);
        const verify =
          gw.verifyIdTokenFactory?.(nonce) ??
          makeGoogleWorkspaceIdTokenVerifier({
            clientId: gw.clientId,
            nonce,
            allowedDomains: gw.allowedDomains,
            jwks: gwJwks,
          });
        const claims = await verify(tokens.idToken);

        const userId = await provisionUser(deps.db, {
          provider: "google",
          subject: claims.sub,
          email: claims.email,
          name: claims.name,
          emailVerified: true, // verifier requires email_verified === true
          // Workspace hd + allowlist makes Google authoritative for this mailbox.
          // provisionUser still refuses to attach Google onto a row that already
          // has Entra or Cloudflare identity.
          allowEmailLink: typeof claims.hd === "string" && claims.hd.length > 0,
        });

        await mintSession(reply, deps, userId, "google");
        reply.clearCookie(GW_STATE_COOKIE, { path: "/" });
        reply.clearCookie(GW_NONCE_COOKIE, { path: "/" });
        reply.clearCookie(GW_VERIFIER_COOKIE, { path: "/" });
        return reply.redirect(`${deps.webBaseUrl.replace(/\/$/, "")}/admin`);
      } catch (err) {
        console.error("google workspace auth callback failed", err);
        reply.clearCookie(GW_STATE_COOKIE, { path: "/" });
        reply.clearCookie(GW_NONCE_COOKIE, { path: "/" });
        reply.clearCookie(GW_VERIFIER_COOKIE, { path: "/" });
        return reply.code(400).send({ error: "auth_failed" });
      }
    });
  }

  // ── Cloudflare Access ───────────────────────────────────────────────────
  if (deps.cloudflare && cloudflareVerify) {
    const cf = deps.cloudflare;
    const verify = cloudflareVerify;

    async function exchangeCloudflare(
      req: FastifyRequest,
      reply: FastifyReply,
    ): Promise<{ userId: string } | { error: string; status: number }> {
      const token = extractCloudflareJwt(
        req.headers as Record<string, string | string[] | undefined>,
        req.cookies as Record<string, string | undefined>,
      );
      if (!token) return { error: "missing_access_jwt", status: 401 };
      try {
        const claims: CloudflareAccessClaims = await verify(token);
        const userId = await provisionUser(deps.db, {
          provider: "cloudflare",
          subject: claims.sub,
          email: claims.email,
          name: claims.name,
          emailVerified: true, // Access JWT is the verified identity
          // Access JWT email is verified; provisionUser still refuses to attach
          // Cloudflare onto a row that already has Entra or Google identity.
          allowEmailLink: true,
        });
        await mintSession(reply, deps, userId, "cloudflare");
        return { userId };
      } catch (err) {
        console.error("cloudflare access auth failed", err);
        return { error: "auth_failed", status: 401 };
      }
    }

    app.get("/v1/auth/cloudflare/login", async (req, reply) => {
      const result = await exchangeCloudflare(req, reply);
      if ("error" in result) return reply.code(result.status).send({ error: result.error });
      return reply.redirect(`${deps.webBaseUrl.replace(/\/$/, "")}/admin`);
    });

    app.post("/v1/auth/cloudflare", async (req, reply) => {
      const result = await exchangeCloudflare(req, reply);
      if ("error" in result) return reply.code(result.status).send({ error: result.error });
      return reply.send({ ok: true, userId: result.userId });
    });
  }

  app.post("/v1/auth/logout", async (req, reply) => {
    let authProvider: AuthProviderId | undefined;
    const token = req.cookies[SESSION_COOKIE];
    if (token) {
      try {
        const session = await readSession(token, deps.sessionSecret);
        authProvider = session.authProvider;
      } catch {
        /* ignore */
      }
    }
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    if (authProvider === "cloudflare" && deps.cloudflare) {
      return reply.send({
        ok: true,
        logoutUrl: cloudflareLogoutUrl(deps.cloudflare.teamDomain),
      });
    }
    // Mixed-provider: Access JWT may still be present after logout. Legacy
    // sessions have no authProvider. Skip /me auto-exchange until explicit login.
    if (deps.cloudflare && authProvider !== "cloudflare") {
      reply.setCookie(NO_AUTO_CF_COOKIE, "1", cookieOpts(deps.secureCookies));
    }
    return reply.code(204).send();
  });

  app.get("/v1/auth/me", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) {
      // Optional seamless Access exchange: behind Cloudflare Access with no
      // Cadence session yet, mint one from the verified JWT.
      const skipAutoCf = req.cookies[NO_AUTO_CF_COOKIE] === "1";
      if (!skipAutoCf && deps.cloudflare?.autoExchange !== false && deps.cloudflare && cloudflareVerify) {
        const cfJwt = extractCloudflareJwt(
          req.headers as Record<string, string | string[] | undefined>,
          req.cookies as Record<string, string | undefined>,
        );
        if (cfJwt) {
          try {
            const claims = await cloudflareVerify(cfJwt);
            const userId = await provisionUser(deps.db, {
              provider: "cloudflare",
              subject: claims.sub,
              email: claims.email,
              name: claims.name,
              emailVerified: true,
              // Access JWT email is verified; provisionUser still refuses to attach
              // Cloudflare onto a row that already has Entra or Google identity.
              allowEmailLink: true,
            });
            await mintSession(reply, deps, userId, "cloudflare");
            const user = await deps.db.query.users.findFirst({ where: eq(schema.users.id, userId) });
            if (!user) return reply.code(401).send({ error: "unauthorized" });
            return {
              id: user.id,
              email: user.email,
              name: user.name,
              slug: user.slug,
              authProvider: "cloudflare" as const,
            };
          } catch {
            /* fall through to 401 */
          }
        }
      }
      return reply.code(401).send({ error: "unauthorized" });
    }
    try {
      const session = await readSession(token, deps.sessionSecret);
      const user = await deps.db.query.users.findFirst({ where: eq(schema.users.id, session.userId) });
      if (!user) return reply.code(401).send({ error: "unauthorized" });
      return {
        id: user.id,
        email: user.email,
        name: user.name,
        slug: user.slug,
        ...(session.authProvider ? { authProvider: session.authProvider } : {}),
      };
    } catch {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  // Google *calendar connect* callback. Fail-closed: only registered when Google
  // Calendar OAuth is configured. Login stays on IdP routes above — this attaches
  // a calendar to the signed-in host, so it requires BOTH a valid OAuth state AND
  // a live session.
  if (deps.google) {
    const google = deps.google;
    const doFetch = google.fetchImpl ?? fetch;
    app.get("/v1/auth/google/callback", async (req, reply) => {
      const { code, state } = req.query as { code?: string; state?: string };
      const expected = req.cookies[GOOGLE_STATE_COOKIE];
      if (!code || !oauthTimingSafeEqual(state, expected)) {
        return reply.code(400).send({ error: "invalid_state" });
      }
      const sessionToken = req.cookies[SESSION_COOKIE];
      if (!sessionToken) return reply.code(401).send({ error: "unauthorized" });
      try {
        const { userId } = await readSession(sessionToken, deps.sessionSecret);
        const user = await deps.db.query.users.findFirst({ where: eq(schema.users.id, userId) });
        if (!user) return reply.code(401).send({ error: "unauthorized" });

        const tokens = await google.exchange(code);
        const calendarId = await resolveGoogleCalendarId(tokens.accessToken, doFetch);
        const expiresAt = Date.now() + tokens.expiresIn * 1000;
        const enc = encryptToken(
          JSON.stringify({
            refreshToken: tokens.refreshToken ?? "",
            accessToken: tokens.accessToken,
            expiresAt,
          }),
          deps.tokenEncKey,
        );
        await upsertGoogleAccount(deps.db, user.id, { externalId: calendarId, tokensEncrypted: enc });

        reply.clearCookie(GOOGLE_STATE_COOKIE, { path: "/" });
        return reply.redirect(`${deps.webBaseUrl.replace(/\/$/, "")}/admin/calendars`);
      } catch (err) {
        console.error("google connect callback failed", err);
        reply.clearCookie(GOOGLE_STATE_COOKIE, { path: "/" });
        return reply.code(400).send({ error: "connect_failed" });
      }
    });
  }
}

export { SESSION_COOKIE };
