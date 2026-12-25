import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import { getAnalytics } from "../services/analytics.js";
import { listPastBookings } from "../services/outcomes.js";
import { analyticsQuery } from "../schemas/analytics.js";
import { readSession } from "../auth/session.js";
import { SESSION_COOKIE } from "./auth.js";

export interface AnalyticsDeps {
  db: import("../db.js").Db;
  sessionSecret: string;
}

/**
 * Owner-scoped analytics endpoint. Mounted as its own plugin (rather than inside
 * the admin plugin) so it never collides with concurrent admin.ts edits; it
 * re-derives the session because `requireUser` is private to the admin plugin.
 */
export async function analyticsRoutes(app: FastifyInstance, deps: AnalyticsDeps): Promise<void> {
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

  app.get("/v1/admin/analytics", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const parsed = analyticsQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return getAnalytics(deps.db, userId, parsed.data);
  });

  // Past confirmed bookings the host can mark completed/no-show (drives the
  // mark-outcome list on the analytics page).
  app.get("/v1/admin/bookings/past", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    return { bookings: await listPastBookings(deps.db, userId, new Date()) };
  });
}
