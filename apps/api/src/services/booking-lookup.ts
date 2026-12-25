import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { Db } from "../db.js";

/** The reschedule-UI view of a confirmed booking, resolved by its reschedule
 *  token. Allowlist only: never includes tokens, ownerId, invitee PII, or any
 *  internal column — just what the reschedule page needs to load the event
 *  type's availability and show the current time. */
export interface PublicBookingForReschedule {
  eventTypeId: string;
  eventSlug: string;
  userSlug: string;
  title: string;
  durationMinutes: number;
  start: string;
  end: string;
}

/** Find a booking by its reschedule token and return the invitee-facing
 *  reschedule view. Returns `null` when no booking matches the token or the
 *  booking is not `confirmed` (cancelled/rescheduled-away bookings are hidden).
 *  Joins event_types + the owning user to expose their slugs. */
export async function getBookingByToken(
  db: Db,
  rescheduleToken: string,
): Promise<PublicBookingForReschedule | null> {
  const [row] = await db
    .select({
      eventTypeId: schema.bookings.eventTypeId,
      eventSlug: schema.eventTypes.slug,
      userSlug: schema.users.slug,
      title: schema.eventTypes.title,
      durationMinutes: schema.eventTypes.durationMinutes,
      startUtc: schema.bookings.startUtc,
      endUtc: schema.bookings.endUtc,
      status: schema.bookings.status,
    })
    .from(schema.bookings)
    .innerJoin(schema.eventTypes, eq(schema.bookings.eventTypeId, schema.eventTypes.id))
    .innerJoin(schema.users, eq(schema.eventTypes.ownerId, schema.users.id))
    .where(eq(schema.bookings.rescheduleToken, rescheduleToken));

  if (!row || row.status !== "confirmed") return null;
  return {
    eventTypeId: row.eventTypeId,
    eventSlug: row.eventSlug,
    userSlug: row.userSlug,
    title: row.title,
    durationMinutes: row.durationMinutes,
    start: row.startUtc.toISOString(),
    end: row.endUtc.toISOString(),
  };
}
