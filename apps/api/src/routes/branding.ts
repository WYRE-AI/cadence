import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import { brandingOverridesInput } from "@cadence/shared";
import { readSession } from "../auth/session.js";
import { SESSION_COOKIE } from "./auth.js";
import type { BrandingService } from "../services/branding.js";
import { configureEmailBrand } from "@cadence/emails";

export interface BrandingDeps {
  db: import("../db.js").Db;
  sessionSecret: string;
  branding: BrandingService;
}

function applyEmailBrand(resolved: Awaited<ReturnType<BrandingService["getResolved"]>>): void {
  configureEmailBrand({
    name: resolved.brandName,
    logoUrl: resolved.logoUrl,
    websiteUrl: resolved.websiteUrl,
    footerLabel: resolved.footerText || resolved.brandName,
    primaryColor: resolved.primaryColor,
    accentColor: resolved.accentColor,
  });
}

export async function brandingRoutes(app: FastifyInstance, deps: BrandingDeps): Promise<void> {
  async function requireUser(req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) {
      reply.code(401).send({ error: "unauthorized" });
      return null;
    }
    try {
      const { userId } = await readSession(token, deps.sessionSecret);
      const user = await deps.db.query.users.findFirst({ where: eq(schema.users.id, userId) });
      if (!user) {
        reply.code(401).send({ error: "unauthorized" });
        return null;
      }
      return user.id;
    } catch {
      reply.code(401).send({ error: "unauthorized" });
      return null;
    }
  }

  /** Public resolved branding (safe fields only). */
  app.get("/v1/branding", async (_req, reply) => {
    const branding = await deps.branding.getResolved();
    return reply.send(branding);
  });

  /** Admin: save branding overrides. */
  app.put("/v1/admin/branding", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const parsed = brandingOverridesInput.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "validation_failed", details: parsed.error.flatten() });
    }
    const branding = await deps.branding.updateOverrides(parsed.data, userId);
    applyEmailBrand(branding);
    return reply.send(branding);
  });

  /** Admin: reset DB overrides back to env defaults. */
  app.delete("/v1/admin/branding", async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const branding = await deps.branding.resetOverrides(userId);
    applyEmailBrand(branding);
    return reply.send(branding);
  });
}
