import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { FakeProvider } from "./helpers/fakeProvider.js";
import { makeDb, type Db } from "../src/db.js";
import { getAvailability } from "../src/services/availability.js";

let tdb: TestDb;
let db: Db;
let hostId: string;
let eventTypeId: string;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('s','h@example.com','H','UTC','h') RETURNING id`;
  hostId = u!.id;
  await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
    VALUES (${hostId},'UTC', ${tdb.sql.json([{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }])}, '[]'::jsonb)`;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${hostId},'Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
  await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${eventTypeId},${hostId})`;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

describe("getAvailability", () => {
  it("returns engine slots minus provider busy time", async () => {
    const provider = new FakeProvider({ [hostId]: [{ start: "2026-06-01T09:30:00.000Z", end: "2026-06-01T10:00:00.000Z" }] });
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const slots = await getAvailability(db, resolve, {
      eventTypeId,
      rangeStart: "2026-06-01T00:00:00.000Z",
      rangeEnd: "2026-06-02T00:00:00.000Z",
      now: "2026-05-01T00:00:00.000Z",
    });
    expect(slots.map((s) => s.start)).toEqual([
      "2026-06-01T09:00:00.000Z",
      "2026-06-01T10:00:00.000Z",
      "2026-06-01T10:30:00.000Z",
    ]);
  });
});

describe("getAvailability best-effort host degradation", () => {
  // Two round-robin hosts, both available Monday 09:00-11:00 UTC. One of them has
  // no calendar account (resolve throws) — availability must degrade to the healthy
  // host instead of 500ing the whole request.
  let healthyId: string;
  let brokenId: string;
  let rrEventTypeId: string;

  beforeAll(async () => {
    const [a] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('deg-a','deg-a@example.com','DegA','UTC','deg-a') RETURNING id`;
    healthyId = a!.id;
    const [b] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('deg-b','deg-b@example.com','DegB','UTC','deg-b') RETURNING id`;
    brokenId = b!.id;
    for (const id of [healthyId, brokenId]) {
      await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
        VALUES (${id},'UTC', ${tdb.sql.json([{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }])}, '[]'::jsonb)`;
    }
    const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
      VALUES ('deg-rr',${healthyId},'Deg RR','ROUND_ROBIN',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
    rrEventTypeId = et!.id;
    for (const id of [healthyId, brokenId]) {
      await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${rrEventTypeId},${id})`;
    }
  });

  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  const req = {
    rangeStart: "2026-06-01T00:00:00.000Z",
    rangeEnd: "2026-06-02T00:00:00.000Z",
    now: "2026-05-01T00:00:00.000Z",
  };

  it("excludes a host whose provider resolution fails and still returns the healthy host's slots", async () => {
    const provider = new FakeProvider();
    const resolve = async (hostId: string) => {
      if (hostId === brokenId) throw new Error(`no calendar account for host ${hostId}`);
      return { provider, externalId: "deg-a@example.com", accessToken: "t" };
    };
    const slots = await getAvailability(db, resolve, { eventTypeId: rrEventTypeId, ...req });
    expect(slots.map((s) => s.start)).toEqual([
      "2026-06-01T09:00:00.000Z",
      "2026-06-01T09:30:00.000Z",
      "2026-06-01T10:00:00.000Z",
      "2026-06-01T10:30:00.000Z",
    ]);
    // The broken host is excluded — every slot is assigned to the healthy one.
    for (const s of slots) expect(s.hostIds).toEqual([healthyId]);
    expect(console.error).toHaveBeenCalledOnce();
  });

  it("excludes a host whose free/busy fetch fails, keeping the healthy host's slots", async () => {
    const provider = new FakeProvider();
    const failing = new FakeProvider();
    failing.getFreeBusy = async () => { throw new Error("provider outage"); };
    const resolve = async (hostId: string) => ({
      provider: hostId === brokenId ? failing : provider,
      externalId: "deg@example.com",
      accessToken: "t",
    });
    const slots = await getAvailability(db, resolve, { eventTypeId: rrEventTypeId, ...req });
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) expect(s.hostIds).toEqual([healthyId]);
  });

  it("returns an empty slot set instead of throwing when every host fails", async () => {
    const resolve = async (hostId: string) => { throw new Error(`no calendar account for host ${hostId}`); };
    const slots = await getAvailability(db, resolve, { eventTypeId: rrEventTypeId, ...req });
    expect(slots).toEqual([]);
    expect(console.error).toHaveBeenCalledTimes(2);
  });
});

describe("getAvailability maxPerDay cap", () => {
  // Dedicated host in America/New_York (UTC-4 in June) available Mon+Tue 09:00-11:00 local
  // (= 13:00-15:00 UTC), so the cap's day bucketing runs in a non-UTC host timezone.
  let capHostId: string;
  let capEventTypeId: string; // max_per_day = 2
  let cancelEventTypeId: string; // max_per_day = 2, seeded with 1 confirmed + 1 cancelled
  let tokenSeq = 0;

  async function insertBooking(etId: string, startUtc: string, endUtc: string, status: "confirmed" | "cancelled") {
    tokenSeq += 1;
    await tdb.sql`INSERT INTO bookings (event_type_id,start_utc,end_utc,status,invitee_name,invitee_email,invitee_timezone,host_ids,reschedule_token,cancel_token)
      VALUES (${etId},${startUtc},${endUtc},${status},'Guest','g@example.com','UTC',${tdb.sql.json([capHostId])},${`cap-r-${tokenSeq}`},${`cap-c-${tokenSeq}`})`;
  }

  beforeAll(async () => {
    const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('cap-oid','cap@example.com','Cap','America/New_York','cap') RETURNING id`;
    capHostId = u!.id;
    await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
      VALUES (${capHostId},'America/New_York', ${tdb.sql.json([
        { weekday: 1, startLocal: "09:00", endLocal: "11:00" },
        { weekday: 2, startLocal: "09:00", endLocal: "11:00" },
      ])}, '[]'::jsonb)`;
    const [et1] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location,max_per_day)
      VALUES ('capped',${capHostId},'Capped','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb,2) RETURNING id`;
    capEventTypeId = et1!.id;
    await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${capEventTypeId},${capHostId})`;
    const [et2] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location,max_per_day)
      VALUES ('capped-cancel',${capHostId},'CappedCancel','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb,2) RETURNING id`;
    cancelEventTypeId = et2!.id;
    await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${cancelEventTypeId},${capHostId})`;
  });

  const req = {
    // Mon 2026-06-08 + Tue 2026-06-09
    rangeStart: "2026-06-08T00:00:00.000Z",
    rangeEnd: "2026-06-10T00:00:00.000Z",
    now: "2026-05-01T00:00:00.000Z",
  };
  const resolve = async () => ({ provider: new FakeProvider(), externalId: "cap@example.com", accessToken: "t" });
  const dayOfNY = (iso: string) => iso.slice(0, 10); // slots here are 13:00-15:00 UTC, same calendar day in NY

  it("offers no slots on a day that reached the cap, but keeps the next day", async () => {
    // Two confirmed bookings on Mon 2026-06-08 (NY day) -> cap of 2 reached.
    await insertBooking(capEventTypeId, "2026-06-08T13:00:00.000Z", "2026-06-08T13:30:00.000Z", "confirmed");
    await insertBooking(capEventTypeId, "2026-06-08T14:00:00.000Z", "2026-06-08T14:30:00.000Z", "confirmed");
    const slots = await getAvailability(db, resolve, { eventTypeId: capEventTypeId, ...req });
    const days = new Set(slots.map((s) => dayOfNY(s.start)));
    expect(days.has("2026-06-08")).toBe(false);
    expect(days.has("2026-06-09")).toBe(true);
    expect(slots.map((s) => s.start)).toEqual([
      "2026-06-09T13:00:00.000Z",
      "2026-06-09T13:30:00.000Z",
      "2026-06-09T14:00:00.000Z",
      "2026-06-09T14:30:00.000Z",
    ]);
  });

  it("does not count cancelled bookings toward the cap", async () => {
    // 1 confirmed + 1 cancelled on Mon -> only 1 counts, cap of 2 not reached.
    await insertBooking(cancelEventTypeId, "2026-06-08T13:00:00.000Z", "2026-06-08T13:30:00.000Z", "confirmed");
    await insertBooking(cancelEventTypeId, "2026-06-08T14:00:00.000Z", "2026-06-08T14:30:00.000Z", "cancelled");
    const slots = await getAvailability(db, resolve, { eventTypeId: cancelEventTypeId, ...req });
    const days = new Set(slots.map((s) => dayOfNY(s.start)));
    expect(days.has("2026-06-08")).toBe(true);
    expect(days.has("2026-06-09")).toBe(true);
  });
});
