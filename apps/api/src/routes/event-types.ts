import type { FastifyInstance } from "fastify";
import { z } from "zod";

const params = z.object({ id: z.string().uuid() });
const slugParams = z.object({ userSlug: z.string().min(1), eventSlug: z.string().min(1) });

export async function eventTypeRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/event-types/:id", async (req, reply) => {
    const parsed = params.safeParse(req.params);
    if (!parsed.success) return reply.code(404).send({ error: "not_found" });
    const et = await app.deps.getPublicEventType(parsed.data.id);
    if (!et) return reply.code(404).send({ error: "not_found" });
    return et;
  });

  app.get("/v1/event-types/by-slug/:userSlug/:eventSlug", async (req, reply) => {
    const parsed = slugParams.safeParse(req.params);
    if (!parsed.success) return reply.code(404).send({ error: "not_found" });
    const et = await app.deps.getPublicEventTypeBySlug(parsed.data.userSlug, parsed.data.eventSlug);
    if (!et) return reply.code(404).send({ error: "not_found" });
    return et;
  });

  // Page-view beacon for conversion analytics. Public but validated: only an
  // active event type records a view (404 otherwise, like the GETs above).
  app.post("/v1/event-types/:id/views", async (req, reply) => {
    const parsed = params.safeParse(req.params);
    if (!parsed.success) return reply.code(404).send({ error: "not_found" });
    const recorded = await app.deps.recordPageView(parsed.data.id);
    if (!recorded) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });
}
