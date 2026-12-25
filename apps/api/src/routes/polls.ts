import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ballotInput } from "../schemas/polls.js";
import { NotFoundError } from "../services/booking.js";
import { InvalidBallotError, PollClosedError } from "../services/polls.js";

const params = z.object({ id: z.string().uuid() });

export async function pollRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/polls/:id", async (req, reply) => {
    const parsed = params.safeParse(req.params);
    if (!parsed.success) return reply.code(404).send({ error: "not_found" });
    const poll = await app.deps.getPublicPoll(parsed.data.id);
    if (!poll) return reply.code(404).send({ error: "not_found" });
    return poll;
  });

  app.post("/v1/polls/:id/votes", async (req, reply) => {
    const parsedParams = params.safeParse(req.params);
    if (!parsedParams.success) return reply.code(404).send({ error: "not_found" });
    const parsed = ballotInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      await app.deps.castBallot(parsedParams.data.id, parsed.data);
      return reply.code(201).send({ ok: true });
    } catch (err) {
      if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
      if (err instanceof PollClosedError) return reply.code(409).send({ error: "poll_closed" });
      if (err instanceof InvalidBallotError) return reply.code(400).send({ error: "invalid_ballot" });
      throw err;
    }
  });
}
