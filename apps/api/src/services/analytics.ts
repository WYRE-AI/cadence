import { and, eq, gte, lte, sql } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { Db } from "../db.js";
import type { AnalyticsRange } from "../schemas/analytics.js";

export interface AnalyticsTotals {
  /** All bookings created in range (any status). */
  created: number;
  confirmed: number;
  cancelled: number;
  completed: number;
  no_show: number;
}

export interface DayCount {
  /** ISO date (UTC midnight) of the `date_trunc('day', created_at)` bucket. */
  day: string;
  count: number;
}

export interface EventTypeCount {
  eventTypeId: string;
  title: string;
  count: number;
}

export interface HostCount {
  hostId: string;
  name: string;
  count: number;
}

export interface AnalyticsResult {
  /** Echoes the resolved range (ISO strings) for the client. */
  range: { from: string; to: string };
  totals: AnalyticsTotals;
  byDay: DayCount[];
  byEventType: EventTypeCount[];
  byHost: HostCount[];
  /** cancelled / created, or null when no bookings in range. */
  cancellationRate: number | null;
  /** no_show / (completed + no_show), or null when none marked. */
  noShowRate: number | null;
  /** finalized polls / total polls (owner-scoped), or null when no polls in range. */
  pollConversion: number | null;
  /** Booking-page views (owner-scoped) in range. */
  pageViews: number;
  /** bookings created / page views, or null when no views in range. */
  viewConversion: number | null;
}

/** `count(*)::int` — Postgres counts come back as bigint strings without the cast. */
const countInt = sql<number>`count(*)::int`;

/** Record a booking-page view for an ACTIVE event type. Returns false (writing
 *  nothing) for unknown or deactivated event types, so the public beacon can't
 *  be used to probe ids or inflate a retired page's stats. */
export async function recordPageView(db: Db, eventTypeId: string): Promise<boolean> {
  const et = await db.query.eventTypes.findFirst({
    where: and(eq(schema.eventTypes.id, eventTypeId), eq(schema.eventTypes.active, true)),
    columns: { id: true },
  });
  if (!et) return false;
  await db.insert(schema.pageViews).values({ eventTypeId });
  return true;
}

/**
 * Compute owner-scoped booking analytics over the given range. All aggregates are
 * computed in SQL (count + date_trunc + group by), scoped to bookings whose event
 * type is owned by `userId` and whose `created_at` falls within `[from, to]`.
 * Per-host counts come from `booking_hosts` (one row per host) so collective /
 * round-robin bookings count once per participating host. An empty range yields
 * zeroed totals and empty arrays rather than an error.
 */
export async function getAnalytics(
  db: Db,
  userId: string,
  range: AnalyticsRange,
): Promise<AnalyticsResult> {
  const { from, to } = range;

  // Bookings in range, owned by this user, joined to their event type for scoping.
  const inRange = and(
    eq(schema.eventTypes.ownerId, userId),
    gte(schema.bookings.createdAt, from),
    lte(schema.bookings.createdAt, to),
  );

  const [totalsRow] = await db
    .select({
      created: countInt,
      confirmed: sql<number>`count(*) filter (where ${schema.bookings.status} = 'confirmed')::int`,
      cancelled: sql<number>`count(*) filter (where ${schema.bookings.status} = 'cancelled')::int`,
      completed: sql<number>`count(*) filter (where ${schema.bookings.status} = 'completed')::int`,
      no_show: sql<number>`count(*) filter (where ${schema.bookings.status} = 'no_show')::int`,
    })
    .from(schema.bookings)
    .innerJoin(schema.eventTypes, eq(schema.bookings.eventTypeId, schema.eventTypes.id))
    .where(inRange);

  const totals: AnalyticsTotals = {
    created: totalsRow?.created ?? 0,
    confirmed: totalsRow?.confirmed ?? 0,
    cancelled: totalsRow?.cancelled ?? 0,
    completed: totalsRow?.completed ?? 0,
    no_show: totalsRow?.no_show ?? 0,
  };

  const dayBucket = sql<string>`date_trunc('day', ${schema.bookings.createdAt})`;
  const byDayRows = await db
    .select({ day: dayBucket, count: countInt })
    .from(schema.bookings)
    .innerJoin(schema.eventTypes, eq(schema.bookings.eventTypeId, schema.eventTypes.id))
    .where(inRange)
    .groupBy(dayBucket)
    .orderBy(dayBucket);
  const byDay: DayCount[] = byDayRows.map((r) => ({
    day: new Date(r.day).toISOString(),
    count: r.count,
  }));

  const byEventType: EventTypeCount[] = await db
    .select({ eventTypeId: schema.eventTypes.id, title: schema.eventTypes.title, count: countInt })
    .from(schema.bookings)
    .innerJoin(schema.eventTypes, eq(schema.bookings.eventTypeId, schema.eventTypes.id))
    .where(inRange)
    .groupBy(schema.eventTypes.id, schema.eventTypes.title)
    .orderBy(sql`count(*) desc`);

  // Per-host volume from booking_hosts (one row per host) — joined back to the
  // booking + event type for owner scoping and range filtering, and to users for the name.
  const byHost: HostCount[] = await db
    .select({ hostId: schema.users.id, name: schema.users.name, count: countInt })
    .from(schema.bookingHosts)
    .innerJoin(schema.bookings, eq(schema.bookingHosts.bookingId, schema.bookings.id))
    .innerJoin(schema.eventTypes, eq(schema.bookings.eventTypeId, schema.eventTypes.id))
    .innerJoin(schema.users, eq(schema.bookingHosts.hostId, schema.users.id))
    .where(inRange)
    .groupBy(schema.users.id, schema.users.name)
    .orderBy(sql`count(*) desc`);

  const cancellationRate = totals.created > 0 ? totals.cancelled / totals.created : null;
  const outcomeTotal = totals.completed + totals.no_show;
  const noShowRate = outcomeTotal > 0 ? totals.no_show / outcomeTotal : null;

  // Poll conversion: finalized polls / total polls, owner-scoped via polls.created_by, in range.
  const pollInRange = and(
    eq(schema.polls.createdBy, userId),
    gte(schema.polls.createdAt, from),
    lte(schema.polls.createdAt, to),
  );
  const [pollRow] = await db
    .select({
      total: countInt,
      finalized: sql<number>`count(*) filter (where ${schema.polls.status} = 'finalized')::int`,
    })
    .from(schema.polls)
    .where(pollInRange);
  const pollTotal = pollRow?.total ?? 0;
  const pollConversion = pollTotal > 0 ? (pollRow?.finalized ?? 0) / pollTotal : null;

  // Page views in range, owner-scoped via the event type join.
  const [pvRow] = await db
    .select({ views: countInt })
    .from(schema.pageViews)
    .innerJoin(schema.eventTypes, eq(schema.pageViews.eventTypeId, schema.eventTypes.id))
    .where(and(
      eq(schema.eventTypes.ownerId, userId),
      gte(schema.pageViews.viewedAt, from),
      lte(schema.pageViews.viewedAt, to),
    ));
  const pageViews = pvRow?.views ?? 0;
  const viewConversion = pageViews > 0 ? totals.created / pageViews : null;

  return {
    range: { from: from.toISOString(), to: to.toISOString() },
    totals,
    byDay,
    byEventType,
    byHost,
    cancellationRate,
    noShowRate,
    pollConversion,
    pageViews,
    viewConversion,
  };
}
