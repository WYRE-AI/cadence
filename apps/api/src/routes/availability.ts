import type { FastifyInstance } from "fastify";
import { z } from "zod";

const query = z.object({
  eventTypeId: z.string().uuid(),
  rangeStart: z.string().datetime(),
  rangeEnd: z.string().datetime(),
});

export async function availabilityRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/availability", async (req, reply) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const slots = await app.deps.getAvailability({ ...parsed.data, now: new Date().toISOString() });
    return { slots };
  });
}
