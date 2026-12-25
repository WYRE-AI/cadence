import { and, eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { IntakeQuestion } from "@cadence/shared";
import type { Db } from "../db.js";

/** The invitee-facing view of an event type. Must never include ownerId or
 *  other host/internal fields (e.g. the location value — only its type). */
export interface PublicEventType {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  durationMinutes: number;
  location: { type?: string };
  questions: IntakeQuestion[];
  redirectUrl: string | null;
}

/** A single entry in an owner's public event-type listing. Same allowlist as
 *  {@link PublicEventType} minus the per-event detail fields (questions,
 *  redirectUrl) — never leaks ownerId/active/policy or other internal columns. */
export interface PublicEventTypeListItem {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  durationMinutes: number;
  location: { type?: string };
}

type EventTypeRow = typeof schema.eventTypes.$inferSelect;

function toPublicEventTypeListItem(et: EventTypeRow): PublicEventTypeListItem {
  return {
    id: et.id,
    slug: et.slug,
    title: et.title,
    description: et.description,
    durationMinutes: et.durationMinutes,
    location: { type: (et.location as { type?: string }).type },
  };
}

function toPublicEventType(et: EventTypeRow): PublicEventType {
  return {
    ...toPublicEventTypeListItem(et),
    questions: (et.questions ?? []) as IntakeQuestion[],
    redirectUrl: et.redirectUrl,
  };
}

export async function getPublicEventType(db: Db, id: string): Promise<PublicEventType | null> {
  const et = await db.query.eventTypes.findFirst({ where: eq(schema.eventTypes.id, id) });
  if (!et || !et.active) return null;
  return toPublicEventType(et);
}

export async function getPublicEventTypeBySlug(
  db: Db,
  userSlug: string,
  eventSlug: string,
): Promise<PublicEventType | null> {
  const owner = await db.query.users.findFirst({ where: eq(schema.users.slug, userSlug) });
  if (!owner) return null;
  const et = await db.query.eventTypes.findFirst({
    where: and(eq(schema.eventTypes.ownerId, owner.id), eq(schema.eventTypes.slug, eventSlug)),
  });
  if (!et || !et.active) return null;
  return toPublicEventType(et);
}

/** List an owner's *active* event types in the invitee-facing allowlist shape.
 *  Resolves the owner by {@link schema.users.slug}; returns `[]` when no such
 *  user exists. Never leaks ownerId/active/policy or other internal columns. */
export async function listPublicEventTypesByOwnerSlug(
  db: Db,
  userSlug: string,
): Promise<PublicEventTypeListItem[]> {
  const owner = await db.query.users.findFirst({ where: eq(schema.users.slug, userSlug) });
  if (!owner) return [];
  const rows = await db.query.eventTypes.findMany({
    where: and(eq(schema.eventTypes.ownerId, owner.id), eq(schema.eventTypes.active, true)),
  });
  return rows.map(toPublicEventTypeListItem);
}
