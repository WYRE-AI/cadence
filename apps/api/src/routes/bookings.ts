import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { InvalidAnswersError, NotFoundError, SlotTakenError, publicBookingResult } from "../services/booking.js";

const createBody = z.object({
  eventTypeId: z.string().uuid(),
  start: z.string().datetime(),
  end: z.string().datetime(),
  inviteeName: z.string().min(1),
  inviteeEmail: z.string().email(),
  inviteeTimezone: z.string().min(1),
  notes: z.string().optional(),
  answers: z.array(z.object({ questionId: z.string().min(1), answer: z.string() })).optional(),
});
const rescheduleBody = z.object({ start: z.string().datetime(), end: z.string().datetime() });

export async function bookingRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/bookings", async (req, reply) => {
    const parsed = createBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      const result = await app.deps.createBooking({ ...parsed.data, now: new Date().toISOString() });
      return reply.code(201).send(publicBookingResult(result));
    } catch (err) {
      if (err instanceof SlotTakenError) return reply.code(409).send({ error: "slot_taken" });
      if (err instanceof InvalidAnswersError) return reply.code(400).send({ error: "invalid_answers", issues: err.issues });
      throw err;
    }
  });

  app.get("/v1/bookings/:token", async (req, reply) => {
    const { token } = req.params as { token: string };
    const booking = await app.deps.getBookingByToken(token);
    if (!booking) return reply.code(404).send({ error: "not_found" });
    return reply.send(booking);
  });

  app.post("/v1/bookings/:token/reschedule", async (req, reply) => {
    const parsed = rescheduleBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { token } = req.params as { token: string };
    try {
      const result = await app.deps.rescheduleBooking(token, { ...parsed.data, now: new Date().toISOString() });
      return reply.send(publicBookingResult(result));
    } catch (err) {
      if (err instanceof SlotTakenError) return reply.code(409).send({ error: "slot_taken" });
      if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
      throw err;
    }
  });

  app.post("/v1/bookings/:token/cancel", async (req, reply) => {
    const { token } = req.params as { token: string };
    try {
      await app.deps.cancelBooking(token);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
      throw err;
    }
  });
}
