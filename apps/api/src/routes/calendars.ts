import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import * as schema from "@cadence/db";
import * as calendarsSvc from "../services/calendars.js";
import { buildGoogleAuthorizeUrl } from "../auth/google.js";
import { readSession } from "../auth/session.js";
import { SESSION_COOKIE } from "./auth.js";

/** The OAuth-state cookie for the Google *connect* flow — distinct from the
 *  Entra login state cookie so a connect can't be confused with a sign-in. */
const GOOGLE_STATE_COOKIE = "cadence_google_state";

export interface CalendarsDeps {
  db: import("../db.js").Db;
  sessionSecret: string;
  /** Google OAuth client id; empty string means Google is NOT configured. */
  googleClientId: string;
  googleRedirectUri: string;
  /** Set the `Secure` flag on the state cookie when serving over HTTPS. */
  secureCookies: boolean;
  /** AES key (base64) used to encrypt the CalDAV app-password envelope at rest. */
  tokenEncKey: string;
  /** Whether Zoom S2S OAuth is configured server-side (drives the event-type
   *  editor's "(not configured)" hint). Defaults false — fail-closed. */
  zoomConfigured?: boolean;
  /** Injectable CalDAV validator for tests (no live server); defaults to tsdav. */
  caldavValidate?: calendarsSvc.CalDavValidator;
}

const idParams = z.object({ id: z.string().uuid() });

/**
 * CalDAV connect body. `serverUrl`/`calendarUrl` are URLs; `username`/`appPassword`
 * non-empty. The app password is consumed server-side only and never echoed back.
 */
const caldavBody = z.object({
  serverUrl: z.string().url(),
  username: z.string().min(1),
  appPassword: z.string().min(1),
  calendarUrl: z.string().url().optional(),
});

/**
 * Owner-scoped "Connected calendars" admin API + the Google connect kickoff.
 * Mounted as its own plugin (like analytics.ts) so it never collides with
 * concurrent admin.ts edits; it re-derives the session because `requireUser` is
 * private to each plugin.
 */
export async function calendarsRoutes(app: FastifyInstance, deps: CalendarsDeps): Promise<void> {
  const googleConfigured = deps.googleClientId !== "";
  const zoomConfigured = deps.zoomConfigured ?? false;

  async function requireUser(req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) { reply.code(401).send({ error: "unauthorized" }); return null; }
    try {
      const { userId } = await readSession(token, deps.sessionSecret);
      const user = await deps.db.query.users.findFirst({ where: eq(schema.users.id, userId) });
      if (!user) { reply.code(401).send({ error: "unauthorized" }); return null; }
      return user.id;
    } catch {
      reply.code(401).send({ error: "unauthorized" }); return null;
    }
  }

  app.get("/v1/admin/calendars", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    return { calendars: await calendarsSvc.listCalendars(deps.db, userId), googleConfigured, zoomConfigured };
  });

  app.get("/v1/admin/calendars/google/connect", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    // Fail closed: with no Google client id the connect flow is inert.
    if (!googleConfigured) return reply.code(404).send({ error: "google_not_configured" });
    const state = randomBytes(32).toString("base64url");
    reply.setCookie(GOOGLE_STATE_COOKIE, state, { httpOnly: true, sameSite: "lax", path: "/", secure: deps.secureCookies });
    const url = buildGoogleAuthorizeUrl({ clientId: deps.googleClientId, redirectUri: deps.googleRedirectUri, state });
    return reply.redirect(url);
  });

  app.post("/v1/admin/calendars/caldav", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const body = caldavBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    try {
      const calendar = await calendarsSvc.connectCaldav(
        deps.db, userId, body.data, deps.tokenEncKey, deps.caldavValidate,
      );
      // Returns the summary only — never the app password / envelope.
      return reply.code(201).send({ calendar });
    } catch (err) {
      if (err instanceof calendarsSvc.CalDavConnectError) {
        return reply.code(400).send({ error: "caldav_connect_failed" });
      }
      throw err;
    }
  });

  app.delete("/v1/admin/calendars/:id", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "not_found" });
    const removed = await calendarsSvc.disconnectCalendar(deps.db, userId, params.data.id);
    if (!removed) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });

  app.patch("/v1/admin/calendars/:id/primary", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "not_found" });
    const ok = await calendarsSvc.setPrimary(deps.db, userId, params.data.id);
    if (!ok) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });
}

export { GOOGLE_STATE_COOKIE };
