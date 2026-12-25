import { z } from "zod";

/** Zod RAW SHAPES (plain property maps, NOT z.object(...)) for the five MCP
 *  scheduling tools. The SDK's `registerTool({ inputSchema })` expects a
 *  ZodRawShape, so each export is a bare object of validators.
 *
 *  Field names mirror the service-layer inputs so they map straight through:
 *    - CreateBookingInput (services/booking.ts): eventTypeId, start, end,
 *      inviteeName, inviteeEmail, inviteeTimezone, notes, answers
 *    - AvailabilityRequest (services/availability.ts): eventTypeId, rangeStart,
 *      rangeEnd
 *
 *  `now` is NEVER a client input — the server injects it (`new Date()`) so the
 *  client clock can't bypass minNotice / availability windows. */

/** Event-type resolution contract (`resolveEventTypeId(deps, args)`, implemented
 *  in server.ts): callers identify an event type by EITHER `eventTypeId` (a UUID
 *  passed straight through) XOR the `{ userSlug, eventSlug }` pair (resolved via
 *  `getPublicEventTypeBySlug`). If `eventTypeId` is present it wins; otherwise the
 *  slug pair is resolved and a null result throws `NotFoundError("event type")`. */

export const listEventTypesShape = {
  userSlug: z.string().optional(),
};

export const getAvailabilityShape = {
  eventTypeId: z.string().uuid().optional(),
  userSlug: z.string().optional(),
  eventSlug: z.string().optional(),
  rangeStart: z.string().datetime(),
  rangeEnd: z.string().datetime(),
};

export const createBookingShape = {
  eventTypeId: z.string().uuid().optional(),
  userSlug: z.string().optional(),
  eventSlug: z.string().optional(),
  start: z.string().datetime(),
  end: z.string().datetime(),
  inviteeName: z.string().min(1),
  inviteeEmail: z.string().email(),
  inviteeTimezone: z.string().min(1),
  notes: z.string().optional(),
  answers: z.array(z.object({ questionId: z.string(), answer: z.string() })).optional(),
};

export const rescheduleBookingShape = {
  rescheduleToken: z.string().min(1),
  start: z.string().datetime(),
  end: z.string().datetime(),
};

export const cancelBookingShape = {
  cancelToken: z.string().min(1),
};
