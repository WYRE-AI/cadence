import { eq, and, inArray, notInArray } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { Db } from "../db.js";
import type { EventTypeInput, AvailabilityInput } from "../schemas/admin.js";

/** A transaction handle — structurally the same query surface as Db. */
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export class UnknownHostSlugsError extends Error {
  constructor(public readonly slugs: string[]) {
    super(`unknown host slugs: ${slugs.join(", ")}`);
    this.name = "UnknownHostSlugsError";
  }
}

/** Resolves host slugs to user ids; throws UnknownHostSlugsError listing any that don't exist. */
async function resolveHostIds(db: Db | Tx, hostSlugs: string[]): Promise<string[]> {
  if (hostSlugs.length === 0) return [];
  const rows = await db.select({ id: schema.users.id, slug: schema.users.slug })
    .from(schema.users).where(inArray(schema.users.slug, hostSlugs));
  const found = new Set(rows.map((r) => r.slug));
  const missing = hostSlugs.filter((s) => !found.has(s));
  if (missing.length > 0) throw new UnknownHostSlugsError(missing);
  return rows.map((r) => r.id);
}

/** Makes `event_type_hosts` for the event type exactly {owner} ∪ hosts. */
async function reconcileHosts(db: Db | Tx, eventTypeId: string, ownerId: string, hostIds: string[]): Promise<void> {
  const keep = [...new Set([ownerId, ...hostIds])];
  await db.delete(schema.eventTypeHosts)
    .where(and(eq(schema.eventTypeHosts.eventTypeId, eventTypeId), notInArray(schema.eventTypeHosts.userId, keep)));
  await db.insert(schema.eventTypeHosts)
    .values(keep.map((userId) => ({ eventTypeId, userId }))).onConflictDoNothing();
}

/** The slugs of the event type's current hosts (owner included), alphabetical. */
async function hostSlugsFor(db: Db | Tx, eventTypeId: string): Promise<string[]> {
  const rows = await db.select({ slug: schema.users.slug })
    .from(schema.eventTypeHosts)
    .innerJoin(schema.users, eq(schema.eventTypeHosts.userId, schema.users.id))
    .where(eq(schema.eventTypeHosts.eventTypeId, eventTypeId))
    .orderBy(schema.users.slug);
  return rows.map((r) => r.slug);
}

export async function createEventType(db: Db, userId: string, input: EventTypeInput) {
  return db.transaction(async (tx) => {
    const hostIds = await resolveHostIds(tx, input.hostSlugs ?? []);
    const [row] = await tx.insert(schema.eventTypes).values({
      slug: input.slug, ownerId: userId, title: input.title, description: input.description ?? null,
      policy: input.policy, durationMinutes: input.durationMinutes, bufferBefore: input.bufferBefore,
      bufferAfter: input.bufferAfter, minNotice: input.minNotice, granularity: input.granularity,
      capacity: input.capacity ?? null, maxPerDay: input.maxPerDay, redirectUrl: input.redirectUrl,
      location: input.location, questions: input.questions, workflows: input.workflows,
    }).returning();
    await reconcileHosts(tx, row!.id, userId, hostIds);
    return { ...row!, hostSlugs: await hostSlugsFor(tx, row!.id) };
  });
}

export async function listEventTypes(db: Db, userId: string) {
  const rows = await db.select().from(schema.eventTypes).where(eq(schema.eventTypes.ownerId, userId));
  if (rows.length === 0) return [];
  const hosts = await db.select({ eventTypeId: schema.eventTypeHosts.eventTypeId, slug: schema.users.slug })
    .from(schema.eventTypeHosts)
    .innerJoin(schema.users, eq(schema.eventTypeHosts.userId, schema.users.id))
    .where(inArray(schema.eventTypeHosts.eventTypeId, rows.map((r) => r.id)))
    .orderBy(schema.users.slug);
  return rows.map((r) => ({ ...r, hostSlugs: hosts.filter((h) => h.eventTypeId === r.id).map((h) => h.slug) }));
}

export async function getEventType(db: Db, userId: string, id: string) {
  const row = await db.query.eventTypes.findFirst({ where: and(eq(schema.eventTypes.id, id), eq(schema.eventTypes.ownerId, userId)) });
  if (!row) return null;
  return { ...row, hostSlugs: await hostSlugsFor(db, row.id) };
}

export async function updateEventType(db: Db, userId: string, id: string, input: EventTypeInput) {
  const existing = await getEventType(db, userId, id);
  if (!existing) throw new Error("event type not found");
  return db.transaction(async (tx) => {
    // Multi-host policies: hostSlugs omitted = leave hosts untouched (older
    // clients); [] = reset to owner-only. Any OTHER policy always reconciles to
    // owner-only — even when hostSlugs is omitted — so a policy flip via raw API
    // can't leave stale extra host rows behind (those would make ONE_ON_ONE's
    // hosts[0], i.e. who gets booked, nondeterministic).
    const multiHost = input.policy === "ROUND_ROBIN" || input.policy === "COLLECTIVE";
    const hostIds = multiHost
      ? (input.hostSlugs ? await resolveHostIds(tx, input.hostSlugs) : null)
      : [];
    const [row] = await tx.update(schema.eventTypes).set({
      slug: input.slug, title: input.title, description: input.description ?? null, policy: input.policy,
      durationMinutes: input.durationMinutes, bufferBefore: input.bufferBefore, bufferAfter: input.bufferAfter,
      minNotice: input.minNotice, granularity: input.granularity, capacity: input.capacity ?? null,
      maxPerDay: input.maxPerDay, redirectUrl: input.redirectUrl, location: input.location,
      questions: input.questions, workflows: input.workflows,
    }).where(and(eq(schema.eventTypes.id, id), eq(schema.eventTypes.ownerId, userId))).returning();
    if (hostIds !== null) await reconcileHosts(tx, id, userId, hostIds);
    return { ...row!, hostSlugs: await hostSlugsFor(tx, id) };
  });
}

/** All staff users — the host picker's option list. */
export async function listUsers(db: Db) {
  return db.select({ id: schema.users.id, slug: schema.users.slug, displayName: schema.users.name })
    .from(schema.users).orderBy(schema.users.name);
}

export async function getAvailability(db: Db, userId: string) {
  const row = await db.query.availabilitySchedules.findFirst({ where: eq(schema.availabilitySchedules.userId, userId) });
  return row ?? null;
}

export async function upsertAvailability(db: Db, userId: string, input: AvailabilityInput) {
  const existing = await getAvailability(db, userId);
  if (existing) {
    await db.update(schema.availabilitySchedules)
      .set({ timezone: input.timezone, weekly: input.weekly, overrides: input.overrides })
      .where(eq(schema.availabilitySchedules.userId, userId));
  } else {
    await db.insert(schema.availabilitySchedules)
      .values({ userId, timezone: input.timezone, weekly: input.weekly, overrides: input.overrides });
  }
}
