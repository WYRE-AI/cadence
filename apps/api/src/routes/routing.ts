import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { evaluateInput } from "../schemas/routing.js";

const slugParams = z.object({ userSlug: z.string().min(1), formSlug: z.string().min(1) });

export async function routingRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/routing-forms/by-slug/:userSlug/:formSlug", async (req, reply) => {
    const parsed = slugParams.safeParse(req.params);
    if (!parsed.success) return reply.code(404).send({ error: "not_found" });
    const form = await app.deps.getPublicRoutingForm(parsed.data.userSlug, parsed.data.formSlug);
    if (!form) return reply.code(404).send({ error: "not_found" });
    return form;
  });

  app.post("/v1/routing-forms/by-slug/:userSlug/:formSlug/evaluate", async (req, reply) => {
    const parsedParams = slugParams.safeParse(req.params);
    if (!parsedParams.success) return reply.code(404).send({ error: "not_found" });
    const parsed = evaluateInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const result = await app.deps.evaluateRoutingForm(
      parsedParams.data.userSlug,
      parsedParams.data.formSlug,
      parsed.data.answers,
    );
    if (!result) return reply.code(404).send({ error: "not_found" });
    return result;
  });
}
