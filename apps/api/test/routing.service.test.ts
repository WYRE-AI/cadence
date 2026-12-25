import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { createEventType } from "../src/services/admin.js";
import {
  createRoutingForm,
  listRoutingForms,
  getRoutingForm,
  updateRoutingForm,
  getPublicRoutingForm,
  evaluateRoutingForm,
} from "../src/services/routing.js";
import { routingFormInput } from "../src/schemas/routing.js";
import * as schema from "@cadence/db";
import { eq } from "drizzle-orm";

let tdb: TestDb; let db: Db;
let ownerId: string; let ownerSlug: string;
let otherId: string;
let activeEtId: string; let activeEtSlug: string;
let inactiveEtId: string;
let foreignEtId: string;

const et = {
  title: "Intro Call", policy: "ONE_ON_ONE" as const,
  durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30,
  capacity: null, location: { type: "phone" }, questions: [], maxPerDay: null, redirectUrl: null,
  workflows: [],
};

const sizeQ = { id: "size", label: "Team size?", type: "select" as const, required: true, options: ["1-10", "11-50"] };

function form(overrides: Partial<Parameters<typeof routingFormInput.parse>[0]> = {}) {
  return routingFormInput.parse({
    slug: "lead-router",
    title: "Lead Router",
    questions: [sizeQ],
    rules: [],
    fallback: null,
    ...overrides,
  });
}

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const [owner] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o1','h@example.com','H','host') RETURNING id`;
  ownerId = owner!.id; ownerSlug = "host";
  const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o2','x@example.com','X','other') RETURNING id`;
  otherId = other!.id;

  const active = await createEventType(db, ownerId, { ...et, slug: "enterprise", title: "Enterprise Demo" });
  activeEtId = active.id; activeEtSlug = active.slug;
  const inactive = await createEventType(db, ownerId, { ...et, slug: "retired" });
  inactiveEtId = inactive.id;
  await db.update(schema.eventTypes).set({ active: false }).where(eq(schema.eventTypes.id, inactiveEtId));
  const foreign = await createEventType(db, otherId, { ...et, slug: "their-demo" });
  foreignEtId = foreign.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

describe("routingFormInput schema", () => {
  it("defaults questions/rules to [] and fallback to null when omitted", () => {
    const parsed = routingFormInput.parse({ slug: "bare", title: "Bare" });
    expect(parsed.questions).toEqual([]);
    expect(parsed.rules).toEqual([]);
    expect(parsed.fallback).toBeNull();
  });

  it("rejects an invalid slug", () => {
    expect(routingFormInput.safeParse({ slug: "Bad Slug", title: "x" }).success).toBe(false);
  });

  it("rejects an empty title", () => {
    expect(routingFormInput.safeParse({ slug: "ok", title: "" }).success).toBe(false);
  });
});

describe("routing form admin CRUD (owner-scoped)", () => {
  it("creates a form owned by the user and lists it", async () => {
    const created = await createRoutingForm(db, ownerId, form());
    expect(created.id).toBeTruthy();
    expect(created.ownerId).toBe(ownerId);
    const list = await listRoutingForms(db, ownerId);
    expect(list.map((f) => f.slug)).toContain("lead-router");
  });

  it("does not list another owner's forms", async () => {
    const list = await listRoutingForms(db, otherId);
    expect(list.map((f) => f.slug)).not.toContain("lead-router");
  });

  it("getRoutingForm returns null for a form the user does not own", async () => {
    const created = await createRoutingForm(db, ownerId, form({ slug: "scoped" }));
    expect(await getRoutingForm(db, ownerId, created.id)).not.toBeNull();
    expect(await getRoutingForm(db, otherId, created.id)).toBeNull();
  });

  it("updates only the owner's form and refuses a foreign one", async () => {
    const created = await createRoutingForm(db, ownerId, form({ slug: "updatable", title: "Old" }));
    const updated = await updateRoutingForm(db, ownerId, created.id, form({ slug: "updatable", title: "New" }));
    expect(updated.title).toBe("New");
    await expect(updateRoutingForm(db, otherId, created.id, form({ slug: "updatable", title: "Hacked" }))).rejects.toThrow(/not found/i);
  });

  it("allows the same slug under a different owner", async () => {
    await createRoutingForm(db, ownerId, form({ slug: "shared-slug" }));
    const otherForm = await createRoutingForm(db, otherId, form({ slug: "shared-slug" }));
    expect(otherForm.ownerId).toBe(otherId);
  });
});

describe("getPublicRoutingForm allowlist", () => {
  it("returns only id/slug/title/questions — never rules or fallback", async () => {
    await createRoutingForm(db, ownerId, form({
      slug: "public-form",
      rules: [{ id: "r1", conditions: [{ questionId: "size", equals: "11-50" }], destination: { eventTypeId: activeEtId } }],
      fallback: { message: "Not a fit" },
    }));
    const pub = await getPublicRoutingForm(db, ownerSlug, "public-form");
    expect(pub).not.toBeNull();
    expect(Object.keys(pub!).sort()).toEqual(["id", "questions", "slug", "title"]);
    expect(pub).not.toHaveProperty("rules");
    expect(pub).not.toHaveProperty("fallback");
    expect(pub).not.toHaveProperty("ownerId");
    expect(pub!.questions).toEqual([sizeQ]);
  });

  it("returns null for an unknown owner or form", async () => {
    expect(await getPublicRoutingForm(db, "nobody", "public-form")).toBeNull();
    expect(await getPublicRoutingForm(db, ownerSlug, "no-such-form")).toBeNull();
  });

  it("returns null for an inactive form", async () => {
    const inactive = await createRoutingForm(db, ownerId, form({ slug: "inactive-form" }));
    await db.update(schema.routingForms).set({ active: false }).where(eq(schema.routingForms.id, inactive.id));
    expect(await getPublicRoutingForm(db, ownerSlug, "inactive-form")).toBeNull();
  });
});

describe("evaluateRoutingForm", () => {
  it("returns null for an unknown form (route → 404)", async () => {
    expect(await evaluateRoutingForm(db, ownerSlug, "ghost-form", [])).toBeNull();
  });

  it("routes a matching rule to a valid, owned, active event type", async () => {
    await createRoutingForm(db, ownerId, form({
      slug: "happy",
      rules: [{ id: "r1", conditions: [{ questionId: "size", equals: "11-50" }], destination: { eventTypeId: activeEtId } }],
      fallback: { message: "no" },
    }));
    const result = await evaluateRoutingForm(db, ownerSlug, "happy", [{ questionId: "size", answer: "11-50" }]);
    expect(result).toEqual({ kind: "event-type", eventTypeId: activeEtId, slug: activeEtSlug });
  });

  it("falls back when no rule matches", async () => {
    await createRoutingForm(db, ownerId, form({
      slug: "nomatch",
      rules: [{ id: "r1", conditions: [{ questionId: "size", equals: "11-50" }], destination: { eventTypeId: activeEtId } }],
      fallback: { message: "Not a fit" },
    }));
    const result = await evaluateRoutingForm(db, ownerSlug, "nomatch", [{ questionId: "size", answer: "1-10" }]);
    expect(result).toEqual({ kind: "message", text: "Not a fit" });
  });

  it("falls back when the matched event type is inactive", async () => {
    await createRoutingForm(db, ownerId, form({
      slug: "to-inactive",
      rules: [{ id: "r1", conditions: [], destination: { eventTypeId: inactiveEtId } }],
      fallback: { url: "https://example.com/sorry" },
    }));
    const result = await evaluateRoutingForm(db, ownerSlug, "to-inactive", []);
    expect(result).toEqual({ kind: "url", url: "https://example.com/sorry" });
  });

  it("falls back when the matched event type belongs to another owner", async () => {
    await createRoutingForm(db, ownerId, form({
      slug: "to-foreign",
      rules: [{ id: "r1", conditions: [], destination: { eventTypeId: foreignEtId } }],
      fallback: { message: "nope" },
    }));
    const result = await evaluateRoutingForm(db, ownerSlug, "to-foreign", []);
    expect(result).toEqual({ kind: "message", text: "nope" });
  });

  it("falls back when the matched event type was deleted", async () => {
    const gone = await createEventType(db, ownerId, { ...et, slug: "doomed" });
    await createRoutingForm(db, ownerId, form({
      slug: "to-deleted",
      rules: [{ id: "r1", conditions: [], destination: { eventTypeId: gone.id } }],
      fallback: { message: "gone" },
    }));
    await db.delete(schema.eventTypes).where(eq(schema.eventTypes.id, gone.id));
    const result = await evaluateRoutingForm(db, ownerSlug, "to-deleted", []);
    expect(result).toEqual({ kind: "message", text: "gone" });
  });

  it("returns null when a re-validation failure has no fallback", async () => {
    await createRoutingForm(db, ownerId, form({
      slug: "no-fallback",
      rules: [{ id: "r1", conditions: [], destination: { eventTypeId: foreignEtId } }],
      fallback: null,
    }));
    expect(await evaluateRoutingForm(db, ownerSlug, "no-fallback", [])).toBeNull();
  });

  it("resolves a url destination directly", async () => {
    await createRoutingForm(db, ownerId, form({
      slug: "to-url",
      rules: [{ id: "r1", conditions: [], destination: { url: "https://example.com/elsewhere" } }],
      fallback: null,
    }));
    const result = await evaluateRoutingForm(db, ownerSlug, "to-url", []);
    expect(result).toEqual({ kind: "url", url: "https://example.com/elsewhere" });
  });
});
