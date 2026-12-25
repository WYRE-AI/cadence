import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import { buildAuthorizeUrl, type EntraClaims, type TokenExchanger } from "../auth/entra.js";
import type { GoogleTokenExchanger } from "../auth/google.js";
import { signSession, readSession } from "../auth/session.js";
import { encryptToken } from "../crypto.js";
import { upsertGoogleAccount } from "../services/calendars.js";

/**
 * Google connect-flow callback dependencies. Present only when Google is
 * configured (fail-closed: the callback route isn't registered otherwise). The
 * connect *kickoff* lives in routes/calendars.ts; this is the redirect target.
 */
export interface GoogleCallbackDeps {
  exchange: GoogleTokenExchanger;
  /** injectable fetch for the calendarList lookup (tests pass a fake) */
  fetchImpl?: typeof fetch;
}

export interface AuthDeps {
  tenantId: string;
  clientId: string;
  redirectUri: string;
  webBaseUrl: string;
  sessionSecret: string;
  tokenEncKey: string;
  secureCookies: boolean;
  exchange: TokenExchanger;
  verifyIdToken: (idToken: string) => Promise<EntraClaims>;
  db: import("../db.js").Db;
  /** Wired only when GOOGLE_CLIENT_ID is set — gates the google callback route. */
  google?: GoogleCallbackDeps;
}

const SESSION_COOKIE = "cadence_session";
const STATE_COOKIE = "cadence_oauth_state";
const GOOGLE_STATE_COOKIE = "cadence_google_state";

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

/** Lowercased, [a-z0-9-]-only slug base from the email local part; "user" if nothing survives. */
function slugBase(email: string): string {
  return email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "") || "user";
}

/** First free slug among `base`, `base-2`, `base-3`, ... */
async function availableSlug(db: AuthDeps["db"], email: string): Promise<string> {
  const base = slugBase(email);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const clash = await db.query.users.findFirst({ where: eq(schema.users.slug, candidate) });
    if (!clash) return candidate;
  }
}

export async function authRoutes(app: FastifyInstance, deps: AuthDeps): Promise<void> {
  app.get("/v1/auth/login", async (req, reply) => {
    const state = randomBytes(32).toString("base64url");
    reply.setCookie(STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", path: "/", secure: deps.secureCookies });
    const url = buildAuthorizeUrl({ tenantId: deps.tenantId, clientId: deps.clientId, redirectUri: deps.redirectUri, state });
    return reply.redirect(url);
  });

  app.get("/v1/auth/callback", async (req, reply) => {
    const { code, state } = req.query as { code?: string; state?: string };
    const expected = req.cookies[STATE_COOKIE];
    if (!code || !state || !expected || state !== expected) {
      return reply.code(400).send({ error: "invalid_state" });
    }
    try {
      const tokens = await deps.exchange(code);
      const claims = await deps.verifyIdToken(tokens.idToken);

      const existing = await deps.db.query.users.findFirst({ where: eq(schema.users.entraOid, claims.oid) });
      let userId: string;
      if (existing) {
        // Returning user: refresh email/name, never touch the slug (it's a public URL).
        await deps.db.update(schema.users)
          .set({ email: claims.email, name: claims.name })
          .where(eq(schema.users.id, existing.id));
        userId = existing.id;
      } else {
        const [created] = await deps.db.insert(schema.users)
          .values({ entraOid: claims.oid, email: claims.email, name: claims.name, slug: await availableSlug(deps.db, claims.email) })
          .returning({ id: schema.users.id });
        userId = created!.id;
      }

      const expiresAt = Date.now() + tokens.expiresIn * 1000;
      const enc = encryptToken(JSON.stringify({ refreshToken: tokens.refreshToken, accessToken: tokens.accessToken, expiresAt }), deps.tokenEncKey);
      await deps.db.insert(schema.calendarAccounts)
        .values({ userId, provider: "m365", externalId: claims.email, tokensEncrypted: enc })
        .onConflictDoUpdate({
          target: [schema.calendarAccounts.userId, schema.calendarAccounts.provider],
          set: { tokensEncrypted: enc, externalId: claims.email },
        });

      const session = await signSession({ userId }, deps.sessionSecret);
      reply.setCookie(SESSION_COOKIE, session, { httpOnly: true, sameSite: "lax", path: "/", secure: deps.secureCookies });
      reply.clearCookie(STATE_COOKIE, { path: "/" });
      // Land authenticated staff on the admin dashboard, not the public root
      // (which is the sign-in landing — redirecting there post-login looks like a no-op).
      return reply.redirect(`${deps.webBaseUrl.replace(/\/$/, "")}/admin`);
    } catch (err) {
      console.error("auth callback failed", err);
      return reply.code(400).send({ error: "auth_failed" });
    }
  });

  app.post("/v1/auth/logout", async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/v1/auth/me", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return reply.code(401).send({ error: "unauthorized" });
    try {
      const { userId } = await readSession(token, deps.sessionSecret);
      const user = await deps.db.query.users.findFirst({ where: eq(schema.users.id, userId) });
      if (!user) return reply.code(401).send({ error: "unauthorized" });
      return { id: user.id, email: user.email, name: user.name, slug: user.slug };
    } catch {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  // Google *connect* callback. Fail-closed: only registered when Google is
  // configured. Login stays Entra — this attaches a calendar to the signed-in
  // host, so it requires BOTH a valid OAuth state AND a live session.
  if (deps.google) {
    const google = deps.google;
    const doFetch = google.fetchImpl ?? fetch;
    app.get("/v1/auth/google/callback", async (req, reply) => {
      const { code, state } = req.query as { code?: string; state?: string };
      const expected = req.cookies[GOOGLE_STATE_COOKIE];
      if (!code || !state || !expected || state !== expected) {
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
          JSON.stringify({ refreshToken: tokens.refreshToken ?? "", accessToken: tokens.accessToken, expiresAt }),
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
