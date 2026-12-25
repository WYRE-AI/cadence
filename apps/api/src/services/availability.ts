import { and, eq, gte, lt, lte } from "drizzle-orm";
import { DateTime } from "luxon";
import * as schema from "@cadence/db";
import { computeSlots } from "@cadence/core";
import type { ComputeSlotsInput, HostAvailability, Slot, BookingPolicy } from "@cadence/shared";
import type { Db, ProviderResolver } from "../db.js";

export type { ProviderResolver };

export interface AvailabilityRequest {
  eventTypeId: string;
  rangeStart: string;
  rangeEnd: string;
  now: string;
}

export async function getAvailability(
  db: Db,
  resolve: ProviderResolver,
  req: AvailabilityRequest,
): Promise<Slot[]> {
  const et = await db.query.eventTypes.findFirst({ where: eq(schema.eventTypes.id, req.eventTypeId) });
  if (!et) throw new Error("event type not found");
  const hostRows = await db.select().from(schema.eventTypeHosts).where(eq(schema.eventTypeHosts.eventTypeId, et.id));
  const hostIds = hostRows.map((h) => h.userId);

  // Best-effort per host: a host whose provider resolution or free/busy fetch fails
  // (e.g. no calendar account yet, provider outage) is EXCLUDED from the computation
  // instead of failing the whole request — one broken host calendar must not hide the
  // healthy hosts' slots. Mirrors booking.ts's best-effort calendar writes. All hosts
  // failing degrades to an empty slot set, not a 500.
  const maybeHosts = await Promise.all(hostIds.map(async (hostId): Promise<HostAvailability | null> => {
    try {
      const [sched, { provider, externalId, accessToken }] = await Promise.all([
        db.query.availabilitySchedules.findFirst({ where: eq(schema.availabilitySchedules.userId, hostId) }),
        resolve(hostId),
      ]);
      const busy = await provider.getFreeBusy({
        account: { hostId, externalId, accessToken },
        start: req.rangeStart,
        end: req.rangeEnd,
      });
      return {
        hostId,
        timezone: sched?.timezone ?? "UTC",
        weekly: (sched?.weekly as HostAvailability["weekly"]) ?? [],
        overrides: (sched?.overrides as HostAvailability["overrides"]) ?? [],
        busy,
      };
    } catch (err) {
      console.error(`[availability ${et.id}] excluding host ${hostId}: provider resolution or free/busy fetch failed`, err);
      return null;
    }
  }));
  const hosts: HostAvailability[] = maybeHosts.filter((h): h is HostAvailability => h !== null);
  if (hosts.length === 0) return [];

  // GROUP capacity: count confirmed bookings per slot-start so the engine can
  // decrement remaining seats and hide full slots. Without this it always sees zero
  // booked and treats every group slot as fully open — i.e. unbounded overbooking.
  let bookedCounts: Record<string, number> | undefined;
  if ((et.policy as BookingPolicy) === "GROUP") {
    const existing = await db.select({ startUtc: schema.bookings.startUtc })
      .from(schema.bookings)
      .where(and(
        eq(schema.bookings.eventTypeId, et.id),
        eq(schema.bookings.status, "confirmed"),
        gte(schema.bookings.startUtc, new Date(req.rangeStart)),
        lt(schema.bookings.startUtc, new Date(req.rangeEnd)),
      ));
    bookedCounts = {};
    for (const b of existing) {
      // Key by the same UTC ISO the engine uses for slot starts (…Z), so they match.
      const key = DateTime.fromJSDate(b.startUtc, { zone: "utc" }).toISO()!;
      bookedCounts[key] = (bookedCounts[key] ?? 0) + 1;
    }
  }

  const input: ComputeSlotsInput = {
    hosts,
    policy: et.policy as BookingPolicy,
    duration: et.durationMinutes,
    bufferBefore: et.bufferBefore,
    bufferAfter: et.bufferAfter,
    minNotice: et.minNotice,
    granularity: et.granularity,
    rangeStart: req.rangeStart,
    rangeEnd: req.rangeEnd,
    now: req.now,
    capacity: et.capacity ?? undefined,
    bookedCounts,
  };
  let slots = computeSlots(input);

  // Daily booking cap: drop slots on days (in the first host's schedule timezone)
  // that already have >= maxPerDay confirmed bookings for this event type.
  if (et.maxPerDay != null && slots.length) {
    const tz = hosts[0]?.timezone ?? "UTC";
    const dayOf = (iso: string) => DateTime.fromISO(iso, { zone: "utc" }).setZone(tz).toISODate()!;
    // ±1 day margin so bookings whose UTC timestamp falls outside the range but
    // whose host-tz calendar day is inside it are still counted.
    const existing = await db.select({ startUtc: schema.bookings.startUtc })
      .from(schema.bookings)
      .where(and(
        eq(schema.bookings.eventTypeId, et.id),
        eq(schema.bookings.status, "confirmed"),
        gte(schema.bookings.startUtc, DateTime.fromISO(req.rangeStart).minus({ days: 1 }).toJSDate()),
        lte(schema.bookings.startUtc, DateTime.fromISO(req.rangeEnd).plus({ days: 1 }).toJSDate()),
      ));
    const counts = new Map<string, number>();
    for (const b of existing) {
      const d = dayOf(b.startUtc.toISOString());
      counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    slots = slots.filter((s) => (counts.get(dayOf(s.start)) ?? 0) < et.maxPerDay!);
  }
  return slots;
}
