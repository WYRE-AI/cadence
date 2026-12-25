import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { createEventType, updateEventType, listEventTypes, getEventType, listUsers, getAvailability, upsertAvailability, UnknownHostSlugsError } from "../src/services/admin.js";
import { eventTypeInput } from "../src/schemas/admin.js";

let tdb: TestDb; let db: Db; let userId: string;

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o1','h@example.com','H','h') RETURNING id`;
  userId = u!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

const et = {
  slug: "intro", title: "Intro Call", policy: "ONE_ON_ONE" as const,
  durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30,
  capacity: null, location: { type: "phone" }, questions: [], maxPerDay: null, redirectUrl: null,
  workflows: [],
};

describe("eventTypeInput schema", () => {
  it("defaults questions to an empty array when omitted", () => {
    const { questions: _omitted, ...withoutQuestions } = et;
    expect(eventTypeInput.parse(withoutQuestions).questions).toEqual([]);
  });

  it("defaults maxPerDay and redirectUrl to null when omitted", () => {
    const { maxPerDay: _m, redirectUrl: _r, ...without } = et;
    const parsed = eventTypeInput.parse(without);
    expect(parsed.maxPerDay).toBeNull();
    expect(parsed.redirectUrl).toBeNull();
  });

  it("rejects a javascript: redirectUrl", () => {
    expect(eventTypeInput.safeParse({ ...et, redirectUrl: "javascript:alert(1)" }).success).toBe(false);
  });

  it("rejects a plain-http redirectUrl", () => {
    expect(eventTypeInput.safeParse({ ...et, redirectUrl: "http://insecure.example" }).success).toBe(false);
  });

  it("accepts an https redirectUrl and a positive maxPerDay", () => {
    const parsed = eventTypeInput.parse({ ...et, redirectUrl: "https://example.com/thanks", maxPerDay: 3 });
    expect(parsed.redirectUrl).toBe("https://example.com/thanks");
    expect(parsed.maxPerDay).toBe(3);
  });

  it("rejects a non-positive maxPerDay", () => {
    expect(eventTypeInput.safeParse({ ...et, maxPerDay: 0 }).success).toBe(false);
  });

  it("defaults workflows to an empty array when omitted", () => {
    const { workflows: _omitted, ...withoutWorkflows } = et;
    expect(eventTypeInput.parse(withoutWorkflows).workflows).toEqual([]);
  });

  it("rejects more than 10 workflow steps", () => {
    const workflows = Array.from({ length: 11 }, (_, i) => ({
      id: `w${i}`, offsetMin: -60, recipient: "invitee" as const, subject: "Reminder", body: "See you soon",
    }));
    expect(eventTypeInput.safeParse({ ...et, workflows }).success).toBe(false);
  });

  it("rejects a workflow step with an out-of-range offsetMin", () => {
    const workflows = [{ id: "w1", offsetMin: 50000, recipient: "invitee" as const, subject: "Reminder", body: "See you soon" }];
    expect(eventTypeInput.safeParse({ ...et, workflows }).success).toBe(false);
  });

  it("rejects a workflow step with an empty subject", () => {
    const workflows = [{ id: "w1", offsetMin: -60, recipient: "invitee" as const, subject: "", body: "See you soon" }];
    expect(eventTypeInput.safeParse({ ...et, workflows }).success).toBe(false);
  });

  it("rejects duplicate workflow step ids", () => {
    const step = { id: "w1", offsetMin: -60, recipient: "invitee" as const, subject: "Reminder", body: "See you soon" };
    expect(eventTypeInput.safeParse({ ...et, workflows: [step, { ...step, offsetMin: 120 }] }).success).toBe(false);
  });
});

describe("admin event type service", () => {
  it("creates an event type owned by the user and links the host", async () => {
    const created = await createEventType(db, userId, et);
    expect(created.id).toBeTruthy();
    const list = await listEventTypes(db, userId);
    expect(list.map((e) => e.slug)).toContain("intro");
    const hosts = await tdb.sql`SELECT * FROM event_type_hosts WHERE event_type_id = ${created.id}`;
    expect(hosts).toHaveLength(1);
  });

  it("updates only the owner's event type", async () => {
    const created = await createEventType(db, userId, { ...et, slug: "demo", title: "Demo" });
    const updated = await updateEventType(db, userId, created.id, { ...et, slug: "demo", title: "Demo Updated", durationMinutes: 45 });
    expect(updated.title).toBe("Demo Updated");
    expect(updated.durationMinutes).toBe(45);
  });

  it("persists intake questions on create and update", async () => {
    const qs = [{ id: "q1", label: "Company?", type: "text" as const, required: true }];
    const created = await createEventType(db, userId, { ...et, slug: "with-qs", questions: qs });
    expect(created.questions).toEqual(qs);

    const updatedQs = [...qs, { id: "q2", label: "Team size?", type: "select" as const, required: false, options: ["1-10"] }];
    const updated = await updateEventType(db, userId, created.id, { ...et, slug: "with-qs", questions: updatedQs });
    expect(updated.questions).toEqual(updatedQs);
  });

  it("persists workflows on create and update", async () => {
    const wf = [{ id: "w1", offsetMin: -1440, recipient: "invitee" as const, subject: "See you tomorrow", body: "Hi {{inviteeName}}, see you at {{startTime}}." }];
    const created = await createEventType(db, userId, { ...et, slug: "with-wf", workflows: wf });
    expect(created.workflows).toEqual(wf);

    const updatedWf = [...wf, { id: "w2", offsetMin: 120, recipient: "host" as const, subject: "Follow up", body: "Send notes to {{inviteeName}}." }];
    const updated = await updateEventType(db, userId, created.id, { ...et, slug: "with-wf", workflows: updatedWf });
    expect(updated.workflows).toEqual(updatedWf);
  });

  it("persists maxPerDay and redirectUrl on create and update", async () => {
    const created = await createEventType(db, userId, { ...et, slug: "limited", maxPerDay: 3, redirectUrl: "https://example.com/thanks" });
    expect(created.maxPerDay).toBe(3);
    expect(created.redirectUrl).toBe("https://example.com/thanks");

    const updated = await updateEventType(db, userId, created.id, { ...et, slug: "limited", maxPerDay: 5, redirectUrl: "https://example.com/updated" });
    expect(updated.maxPerDay).toBe(5);
    expect(updated.redirectUrl).toBe("https://example.com/updated");

    const cleared = await updateEventType(db, userId, created.id, { ...et, slug: "limited" });
    expect(cleared.maxPerDay).toBeNull();
    expect(cleared.redirectUrl).toBeNull();
  });

  it("stores nulls for maxPerDay and redirectUrl when omitted from input", async () => {
    const { maxPerDay: _m, redirectUrl: _r, ...without } = { ...et, slug: "defaults" };
    const created = await createEventType(db, userId, eventTypeInput.parse(without));
    expect(created.maxPerDay).toBeNull();
    expect(created.redirectUrl).toBeNull();
  });

  it("refuses to update an event type the user does not own", async () => {
    const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o2','x@example.com','X','x') RETURNING id`;
    const created = await createEventType(db, other!.id, { ...et, slug: "theirs", title: "Theirs" });
    await expect(updateEventType(db, userId, created.id, { ...et, slug: "theirs", title: "hacked" })).rejects.toThrow(/not found|forbidden/i);
  });
});

describe("event type hosts", () => {
  const rr = { ...et, policy: "ROUND_ROBIN" as const };
  let bobId: string;

  beforeAll(async () => {
    const [t] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o-bob','bob@example.com','Bob','bob') RETURNING id`;
    bobId = t!.id;
  });

  it("creates a round-robin event type with an extra host attached", async () => {
    const created = await createEventType(db, userId, { ...rr, slug: "rr-create", hostSlugs: ["bob"] });
    expect(created.hostSlugs).toEqual(["bob", "h"]);
    const hosts = await tdb.sql<{ user_id: string }[]>`SELECT user_id FROM event_type_hosts WHERE event_type_id = ${created.id}`;
    expect(hosts.map((r) => r.user_id).sort()).toEqual([userId, bobId].sort());
  });

  it("rejects unknown host slugs, listing which", async () => {
    await expect(createEventType(db, userId, { ...rr, slug: "rr-unknown", hostSlugs: ["bob", "ghost", "phantom"] }))
      .rejects.toThrow(/unknown host slugs: ghost, phantom/);
    await expect(createEventType(db, userId, { ...rr, slug: "rr-unknown", hostSlugs: ["ghost"] }))
      .rejects.toBeInstanceOf(UnknownHostSlugsError);
    // The failed create rolled back — no orphan event type.
    expect((await listEventTypes(db, userId)).map((e) => e.slug)).not.toContain("rr-unknown");
  });

  it("adds and removes hosts on update, never removing the owner", async () => {
    const created = await createEventType(db, userId, { ...rr, slug: "rr-update" });
    expect(created.hostSlugs).toEqual(["h"]);

    const added = await updateEventType(db, userId, created.id, { ...rr, slug: "rr-update", hostSlugs: ["bob"] });
    expect(added.hostSlugs).toEqual(["bob", "h"]);

    const removed = await updateEventType(db, userId, created.id, { ...rr, slug: "rr-update", hostSlugs: [] });
    expect(removed.hostSlugs).toEqual(["h"]);
    const hosts = await tdb.sql<{ user_id: string }[]>`SELECT user_id FROM event_type_hosts WHERE event_type_id = ${created.id}`;
    expect(hosts.map((r) => r.user_id)).toEqual([userId]);
  });

  it("does not duplicate the owner when their slug is in hostSlugs", async () => {
    const created = await createEventType(db, userId, { ...rr, slug: "rr-owner-dup", hostSlugs: ["bob", "h"] });
    expect(created.hostSlugs).toEqual(["bob", "h"]);
    const hosts = await tdb.sql`SELECT * FROM event_type_hosts WHERE event_type_id = ${created.id}`;
    expect(hosts).toHaveLength(2);
  });

  it("resets hosts to owner-only on a policy flip away from multi-host, even with hostSlugs omitted", async () => {
    const created = await createEventType(db, userId, { ...rr, slug: "rr-flip", hostSlugs: ["bob"] });
    expect(created.hostSlugs).toEqual(["bob", "h"]);
    // Raw-API flip to ONE_ON_ONE without hostSlugs: the stale extra host row must
    // not survive (it would make hosts[0] — who gets booked — nondeterministic).
    const flipped = await updateEventType(db, userId, created.id, { ...et, slug: "rr-flip" });
    expect(flipped.policy).toBe("ONE_ON_ONE");
    expect(flipped.hostSlugs).toEqual(["h"]);
    const hosts = await tdb.sql<{ user_id: string }[]>`SELECT user_id FROM event_type_hosts WHERE event_type_id = ${created.id}`;
    expect(hosts.map((r) => r.user_id)).toEqual([userId]);
  });

  it("leaves hosts untouched when hostSlugs is omitted from an update", async () => {
    const created = await createEventType(db, userId, { ...rr, slug: "rr-keep", hostSlugs: ["bob"] });
    const updated = await updateEventType(db, userId, created.id, { ...rr, slug: "rr-keep", title: "Renamed" });
    expect(updated.title).toBe("Renamed");
    expect(updated.hostSlugs).toEqual(["bob", "h"]);
  });

  it("exposes hostSlugs on list and get", async () => {
    const created = await createEventType(db, userId, { ...rr, slug: "rr-expose", hostSlugs: ["bob"] });
    const listed = (await listEventTypes(db, userId)).find((e) => e.id === created.id);
    expect(listed?.hostSlugs).toEqual(["bob", "h"]);
    const got = await getEventType(db, userId, created.id);
    expect(got?.hostSlugs).toEqual(["bob", "h"]);
  });

  it("lists staff users with id, slug and displayName", async () => {
    const users = await listUsers(db);
    const bob = users.find((u) => u.slug === "bob");
    expect(bob).toEqual({ id: bobId, slug: "bob", displayName: "Bob" });
  });
});

describe("admin availability service", () => {
  it("upserts and reads back a schedule for the user", async () => {
    await upsertAvailability(db, userId, {
      timezone: "America/New_York",
      weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "17:00" }],
      overrides: [{ date: "2026-12-25", windows: [] }],
    });
    const read = await getAvailability(db, userId);
    expect(read?.timezone).toBe("America/New_York");
    expect(read?.weekly).toHaveLength(1);
    await upsertAvailability(db, userId, { timezone: "UTC", weekly: [], overrides: [] });
    const again = await getAvailability(db, userId);
    expect(again?.timezone).toBe("UTC");
    const rows = await tdb.sql`SELECT * FROM availability_schedules WHERE user_id = ${userId}`;
    expect(rows).toHaveLength(1);
  });
});
