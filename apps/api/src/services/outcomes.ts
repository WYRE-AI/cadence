import { and, eq, lt, desc } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { BookingOutcome } from "@cadence/shared";
import type { Db } from "../db.js";
import { NotFoundError } from "./booking.js";

/** The booking is not in a state that can be transitioned to an outcome
 *  (only a `confirmed` booking can be marked completed/no_show). */
export class InvalidStateError extends Error {
  constructor() { super("booking is not in a markable state"); this.name = "InvalidStateError"; }
}

/** The booking has not happened yet — outcomes can only be recorded for past bookings. */
export class NotPastError extends Error {
  constructor() { super("booking has not occurred yet"); this.name = "NotPastError"; }
}

/** A past confirmed booking a host can mark completed / no-show. */
export interface PastBooking {
  id: string;
  eventTypeTitle: string;
  inviteeName: string;
  startUtc: string;
}

/**
 * Record the outcome of a past booking. Owner-scoped: the booking must belong to
 * one of `userId`'s event types (else NotFoundError). Only a `confirmed` booking
 * whose `startUtc` is strictly before `now` may be marked — otherwise InvalidStateError
 * (wrong status) or NotPastError (still upcoming). Sets `status = outcome`.
 */
export async function setBookingOutcome(
  db: Db,
  userId: string,
  bookingId: string,
  outcome: BookingOutcome,
  now: Date,
): Promise<void> {
  const [row] = await db
    .select({ id: schema.bookings.id, status: schema.bookings.status, startUtc: schema.bookings.startUtc })
    .from(schema.bookings)
    .innerJoin(schema.eventTypes, eq(schema.bookings.eventTypeId, schema.eventTypes.id))
    .where(and(eq(schema.bookings.id, bookingId), eq(schema.eventTypes.ownerId, userId)));

  if (!row) throw new NotFoundError();
  if (row.status !== "confirmed") throw new InvalidStateError();
  if (row.startUtc.getTime() >= now.getTime()) throw new NotPastError();

  await db.update(schema.bookings).set({ status: outcome }).where(eq(schema.bookings.id, bookingId));
}

/**
 * List a host's past confirmed bookings (owner-scoped via event_types.owner_id),
 * most recent first, for the mark-outcome list. Only `confirmed` bookings whose
 * `startUtc` is before `now` are returned — already-marked or cancelled ones drop
 * out. Capped at 50 rows.
 */
export async function listPastBookings(
  db: Db,
  userId: string,
  now: Date,
): Promise<PastBooking[]> {
  const rows = await db
    .select({
      id: schema.bookings.id,
      eventTypeTitle: schema.eventTypes.title,
      inviteeName: schema.bookings.inviteeName,
      startUtc: schema.bookings.startUtc,
    })
    .from(schema.bookings)
    .innerJoin(schema.eventTypes, eq(schema.bookings.eventTypeId, schema.eventTypes.id))
    .where(and(
      eq(schema.eventTypes.ownerId, userId),
      eq(schema.bookings.status, "confirmed"),
      lt(schema.bookings.startUtc, now),
    ))
    .orderBy(desc(schema.bookings.startUtc))
    .limit(50);

  return rows.map((r) => ({
    id: r.id,
    eventTypeTitle: r.eventTypeTitle,
    inviteeName: r.inviteeName,
    startUtc: r.startUtc.toISOString(),
  }));
}
