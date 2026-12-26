import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import * as adminSvc from "../services/admin.js";
import * as pollsSvc from "../services/polls.js";
import * as routingSvc from "../services/routing.js";
import { eventTypeInput, availabilityInput } from "../schemas/admin.js";
import { createPollInput, finalizeInput } from "../schemas/polls.js";
import { routingFormInput } from "../schemas/routing.js";
import { NotFoundError, SlotTakenError, type CreateBookingInput, type BookingResult } from "../services/booking.js";
import { NoYesVotesError, PollClosedError } from "../services/polls.js";
import { setBookingOutcome, InvalidStateError, NotPastError } from "../services/outcomes.js";
import type { BookingOutcome } from "@cadence/shared";
import { readSession } from "../auth/session.js";
import { SESSION_COOKIE } from "./auth.js";
import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";

export interface AdminDeps {
  db: import("../db.js").Db;
  sessionSecret: string;
  /** The real booking flow (same wiring as app.deps.createBooking) — injected into
   *  finalizePoll so a finalized poll inherits double-book protection, calendar
   *  writes and notifications. */
  createBooking: (input: CreateBookingInput) => Promise<BookingResult>;
  /** Used to unwind a booking if the poll closes while finalize is still returning. */
  cancelBooking?: (cancelToken: string) => Promise<void>;
}

const idParams = z.object({ id: z.string().uuid() });
// The zod enum's members mirror the shared BookingOutcome union; the type alias
// below makes the dependency explicit and breaks the build if they ever diverge.
const BOOKING_OUTCOMES = ["completed", "no_show"] as const satisfies readonly BookingOutcome[];
const outcomeInput = z.object({ outcome: z.enum(BOOKING_OUTCOMES) });

function isSlugTaken(err: unknown): boolean {
  return err instanceof Error && /event_types_owner_slug_uq|routing_forms_owner_slug_uq|duplicate key/i.test(err.message);
}

export async function adminRoutes(app: FastifyInstance, deps: AdminDeps): Promise<void> {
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

  app.get("/v1/admin/event-types", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    return { eventTypes: await adminSvc.listEventTypes(deps.db, userId) };
  });

  // Staff listing for the hosts picker — every user is attachable as a host.
  app.get("/v1/admin/users", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    return { users: await adminSvc.listUsers(deps.db) };
  });

  app.post("/v1/admin/event-types", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const parsed = eventTypeInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      const created = await adminSvc.createEventType(deps.db, userId, parsed.data);
      return reply.code(201).send(created);
    } catch (err) {
      if (err instanceof adminSvc.UnknownHostSlugsError) return reply.code(400).send({ error: "unknown_host_slugs", slugs: err.slugs });
      if (isSlugTaken(err)) return reply.code(409).send({ error: "slug_taken" });
      throw err;
    }
  });

  app.put("/v1/admin/event-types/:id", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const parsed = eventTypeInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      return await adminSvc.updateEventType(deps.db, userId, (req.params as { id: string }).id, parsed.data);
    } catch (err) {
      if (err instanceof adminSvc.UnknownHostSlugsError) return reply.code(400).send({ error: "unknown_host_slugs", slugs: err.slugs });
      if (err instanceof Error && /not found/i.test(err.message)) return reply.code(404).send({ error: "not_found" });
      if (isSlugTaken(err)) return reply.code(409).send({ error: "slug_taken" });
      throw err;
    }
  });

  app.get("/v1/admin/availability", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    return { availability: await adminSvc.getAvailability(deps.db, userId) };
  });

  app.put("/v1/admin/availability", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const parsed = availabilityInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    await adminSvc.upsertAvailability(deps.db, userId, parsed.data);
    return reply.code(204).send();
  });

  app.post("/v1/admin/polls", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const parsed = createPollInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      return reply.code(201).send(await pollsSvc.createPoll(deps.db, userId, parsed.data));
    } catch (err) {
      if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
      throw err;
    }
  });

  app.get("/v1/admin/polls", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    return { polls: await pollsSvc.listPolls(deps.db, userId) };
  });

  app.get("/v1/admin/polls/:id", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "not_found" });
    const poll = await pollsSvc.getPollAdmin(deps.db, userId, params.data.id);
    if (!poll) return reply.code(404).send({ error: "not_found" });
    return poll;
  });

  app.post("/v1/admin/polls/:id/finalize", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "not_found" });
    const parsed = finalizeInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      return await pollsSvc.finalizePoll(
        deps.db, deps.createBooking, userId, params.data.id, parsed.data.optionId, new Date().toISOString(),
        deps.cancelBooking,
      );
    } catch (err) {
      if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
      if (err instanceof NoYesVotesError) return reply.code(400).send({ error: "no_yes_votes" });
      if (err instanceof SlotTakenError) return reply.code(409).send({ error: "slot_taken" });
      if (err instanceof PollClosedError) return reply.code(409).send({ error: "poll_closed" });
      throw err;
    }
  });

  app.post("/v1/admin/polls/:id/cancel", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "not_found" });
    try {
      return await pollsSvc.cancelPoll(deps.db, userId, params.data.id);
    } catch (err) {
      if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
      if (err instanceof PollClosedError) return reply.code(409).send({ error: "poll_closed" });
      throw err;
    }
  });

  // --- Booking outcomes (mark a past confirmed booking completed/no_show) ---
  app.patch("/v1/admin/bookings/:id/outcome", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "not_found" });
    const parsed = outcomeInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      await setBookingOutcome(deps.db, userId, params.data.id, parsed.data.outcome, new Date());
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
      if (err instanceof InvalidStateError) return reply.code(400).send({ error: "invalid_state" });
      if (err instanceof NotPastError) return reply.code(400).send({ error: "not_past" });
      throw err;
    }
  });

  app.get("/v1/admin/routing-forms", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    return { routingForms: await routingSvc.listRoutingForms(deps.db, userId) };
  });

  app.post("/v1/admin/routing-forms", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const parsed = routingFormInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      return reply.code(201).send(await routingSvc.createRoutingForm(deps.db, userId, parsed.data));
    } catch (err) {
      if (isSlugTaken(err)) return reply.code(409).send({ error: "slug_taken" });
      throw err;
    }
  });

  app.get("/v1/admin/routing-forms/:id", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "not_found" });
    const form = await routingSvc.getRoutingForm(deps.db, userId, params.data.id);
    if (!form) return reply.code(404).send({ error: "not_found" });
    return form;
  });

  app.put("/v1/admin/routing-forms/:id", async (req, reply) => {
    const userId = await requireUser(req, reply); if (!userId) return;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send({ error: "not_found" });
    const parsed = routingFormInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      return await routingSvc.updateRoutingForm(deps.db, userId, params.data.id, parsed.data);
    } catch (err) {
      if (err instanceof Error && /not found/i.test(err.message)) return reply.code(404).send({ error: "not_found" });
      if (isSlugTaken(err)) return reply.code(409).send({ error: "slug_taken" });
      throw err;
    }
  });
}
