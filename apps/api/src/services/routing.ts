import { and, eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import type {
  IntakeQuestion,
  PublicRoutingForm,
  RoutingDestination,
  RoutingFallback,
  RoutingResult,
  RoutingRule,
} from "@cadence/shared";
import type { AnswerInput } from "@cadence/shared";
import type { Db } from "../db.js";
import type { RoutingFormInput } from "../schemas/routing.js";
import { evaluateRules } from "./routing-eval.js";
import { getPublicEventType } from "./public.js";

type RoutingFormRow = typeof schema.routingForms.$inferSelect;

// ---- Admin (owner-scoped CRUD), mirroring services/admin.ts ----

export async function createRoutingForm(db: Db, userId: string, input: RoutingFormInput): Promise<RoutingFormRow> {
  const [row] = await db.insert(schema.routingForms).values({
    ownerId: userId,
    slug: input.slug,
    title: input.title,
    questions: input.questions,
    rules: input.rules,
    fallback: input.fallback,
  }).returning();
  return row!;
}

export async function listRoutingForms(db: Db, userId: string): Promise<RoutingFormRow[]> {
  return db.select().from(schema.routingForms).where(eq(schema.routingForms.ownerId, userId));
}

export async function getRoutingForm(db: Db, userId: string, id: string): Promise<RoutingFormRow | null> {
  const row = await db.query.routingForms.findFirst({
    where: and(eq(schema.routingForms.id, id), eq(schema.routingForms.ownerId, userId)),
  });
  return row ?? null;
}

export async function updateRoutingForm(
  db: Db,
  userId: string,
  id: string,
  input: RoutingFormInput,
): Promise<RoutingFormRow> {
  const existing = await getRoutingForm(db, userId, id);
  if (!existing) throw new Error("routing form not found");
  const [row] = await db.update(schema.routingForms).set({
    slug: input.slug,
    title: input.title,
    questions: input.questions,
    rules: input.rules,
    fallback: input.fallback,
  }).where(and(eq(schema.routingForms.id, id), eq(schema.routingForms.ownerId, userId))).returning();
  return row!;
}

// ---- Public (rules/fallback never leave the server), mirroring services/public.ts ----

/** Resolve a form by owner slug + form slug, only when the owner exists and the
 *  form is active. Used by both the public fetch and the public evaluate. */
async function findActiveForm(db: Db, userSlug: string, formSlug: string): Promise<RoutingFormRow | null> {
  const owner = await db.query.users.findFirst({ where: eq(schema.users.slug, userSlug) });
  if (!owner) return null;
  const form = await db.query.routingForms.findFirst({
    where: and(eq(schema.routingForms.ownerId, owner.id), eq(schema.routingForms.slug, formSlug)),
  });
  if (!form || !form.active) return null;
  return form;
}

/** The public allowlist shape: id, slug, title, questions ONLY — never rules/fallback. */
export async function getPublicRoutingForm(
  db: Db,
  userSlug: string,
  formSlug: string,
): Promise<PublicRoutingForm | null> {
  const form = await findActiveForm(db, userSlug, formSlug);
  if (!form) return null;
  return {
    id: form.id,
    slug: form.slug,
    title: form.title,
    questions: (form.questions ?? []) as IntakeQuestion[],
  };
}

function isEventTypeDestination(
  d: RoutingDestination | RoutingFallback,
): d is { eventTypeId: string } {
  return "eventTypeId" in d;
}

function isUrlFallback(f: RoutingFallback): f is { url: string } {
  return "url" in f;
}

/** Evaluate a routing form server-side. Loads the active form, runs the pure
 *  {@link evaluateRules} engine over the answers map, then resolves the winner:
 *   - `{eventTypeId}` → re-validated via getPublicEventType AND owner-ownership +
 *     active before returning; a deleted/inactive/foreign event type falls
 *     through to the fallback (never routes to a dead end).
 *   - `{url}` → `{kind:"url"}`; `{message}` → `{kind:"message"}`.
 *  Returns null only when the form itself is unknown/inactive (route → 404). */
export async function evaluateRoutingForm(
  db: Db,
  userSlug: string,
  formSlug: string,
  answers: AnswerInput[],
): Promise<RoutingResult | null> {
  const form = await findActiveForm(db, userSlug, formSlug);
  if (!form) return null;

  const answerMap: Record<string, string> = {};
  for (const a of answers) answerMap[a.questionId] = a.answer;

  const rules = (form.rules ?? []) as RoutingRule[];
  const fallback = (form.fallback ?? null) as RoutingFallback | null;
  const outcome = evaluateRules(rules, fallback, answerMap);

  return resolveOutcome(db, form.ownerId, outcome, fallback);
}

/** Turn an evaluate engine outcome into the public RoutingResult, re-validating
 *  event-type destinations against the form's owner. Falls back when the
 *  matched event type can't be safely routed to. */
async function resolveOutcome(
  db: Db,
  ownerId: string,
  outcome: RoutingDestination | RoutingFallback | null,
  fallback: RoutingFallback | null,
): Promise<RoutingResult | null> {
  if (!outcome) return null;

  if (isEventTypeDestination(outcome)) {
    const result = await resolveEventType(db, ownerId, outcome.eventTypeId);
    // A deleted/inactive/foreign event type can't be routed to — use the fallback.
    return result ?? toFallbackResult(fallback);
  }

  // Whatever's left is a `{url}` destination or a `{url}`/`{message}` fallback —
  // all carry the same public-result shape.
  return "url" in outcome
    ? { kind: "url", url: outcome.url }
    : { kind: "message", text: outcome.message };
}

/** Re-validate that the matched event type belongs to the form's owner and is
 *  active (active is enforced by getPublicEventType). Returns the event-type
 *  result or null when it can't be safely routed to. */
async function resolveEventType(db: Db, ownerId: string, eventTypeId: string): Promise<RoutingResult | null> {
  const et = await getPublicEventType(db, eventTypeId);
  if (!et) return null;
  const owned = await db.query.eventTypes.findFirst({
    where: and(eq(schema.eventTypes.id, eventTypeId), eq(schema.eventTypes.ownerId, ownerId)),
  });
  if (!owned) return null;
  return { kind: "event-type", eventTypeId: et.id, slug: et.slug };
}

function toFallbackResult(fallback: RoutingFallback | null): RoutingResult | null {
  if (!fallback) return null;
  if (isUrlFallback(fallback)) return { kind: "url", url: fallback.url };
  return { kind: "message", text: fallback.message };
}
