import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { getAnalytics } from "../src/services/analytics.js";

let tdb: TestDb;
let db: Db;
let ownerId: string;
let otherId: string;
let hostAId: string;
let hostBId: string;
let etIntroId: string;
let etDemoId: string;
let otherEtId: string;

// Range covers all seeded bookings (created_at set explicitly below).
const FROM = new Date("2026-05-01T00:00:00.000Z");
const TO = new Date("2026-05-31T23:59:59.000Z");
const RANGE = { from: FROM, to: TO };

let tokenSeq = 0;

/** Insert a booking with an explicit created_at + status, returning its id. */
async function insertBooking(opts: {
  eventTypeId: string;
  createdAt: string;
  status?: string;
}): Promise<string> {
  const status = opts.status ?? "confirmed";
  const t = `tok-${tokenSeq++}`;
  const [row] = await tdb.sql<{ id: string }[]>`
    INSERT INTO bookings
      (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token, created_at)
    VALUES
      (${opts.eventTypeId}, '2026-05-10T09:00:00Z', '2026-05-10T09:30:00Z', ${status},
       'Guest', ${`g-${t}@example.com`}, 'UTC', '[]'::jsonb, ${`r-${t}`}, ${`c-${t}`}, ${opts.createdAt})
    RETURNING id`;
  return row!.id;
}

// booking_hosts has a per-host no-overlap exclusion constraint, so every row
// needs a distinct time window. The window value is irrelevant to the analytics
// aggregates (byHost filters on bookings.created_at, not booking_hosts.start_utc),
// so we just hand out unique, non-overlapping 30-min slots an hour apart.
let hostSlot = 0;
async function addHost(bookingId: string, hostId: string): Promise<void> {
  const base = new Date("2026-01-01T00:00:00Z").getTime() + hostSlot++ * 3_600_000;
  const start = new Date(base).toISOString();
  const end = new Date(base + 1_800_000).toISOString();
  await tdb.sql`INSERT INTO booking_hosts (booking_id, host_id, start_utc, end_utc, exclusive)
    VALUES (${bookingId}, ${hostId}, ${start}, ${end}, true)`;
}

async function insertPoll(opts: { createdBy: string; eventTypeId: string; status: string; createdAt: string }): Promise<void> {
  await tdb.sql`INSERT INTO polls (event_type_id, created_by, title, status, created_at)
    VALUES (${opts.eventTypeId}, ${opts.createdBy}, 'Poll', ${opts.status}, ${opts.createdAt})`;
}

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;

  const [owner] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('owner-oid','owner@example.com','Owner','UTC','owner') RETURNING id`;
  ownerId = owner!.id;
  const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('other-oid','other@example.com','Other','UTC','other') RETURNING id`;
  otherId = other!.id;
  const [hostA] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('hostA-oid','a@example.com','Host A','UTC','host-a') RETURNING id`;
  hostAId = hostA!.id;
  const [hostB] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('hostB-oid','b@example.com','Host B','UTC','host-b') RETURNING id`;
  hostBId = hostB!.id;

  const [intro] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${ownerId},'Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  etIntroId = intro!.id;
  const [demo] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('demo',${ownerId},'Demo','COLLECTIVE',60,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  etDemoId = demo!.id;
  const [otherEt] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${otherId},'Other Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  otherEtId = otherEt!.id;

  // --- Owner's Intro bookings across two days + statuses ---
  // Day 2026-05-10: 2 confirmed, 1 cancelled
  const b1 = await insertBooking({ eventTypeId: etIntroId, createdAt: "2026-05-10T08:00:00Z", status: "confirmed" });
  const b2 = await insertBooking({ eventTypeId: etIntroId, createdAt: "2026-05-10T09:00:00Z", status: "confirmed" });
  const b3 = await insertBooking({ eventTypeId: etIntroId, createdAt: "2026-05-10T10:00:00Z", status: "cancelled" });
  await addHost(b1, hostAId);
  await addHost(b2, hostAId);
  await addHost(b3, hostAId);

  // Day 2026-05-12: 1 completed, 1 no_show (outcome-marked) on Intro
  const b4 = await insertBooking({ eventTypeId: etIntroId, createdAt: "2026-05-12T09:00:00Z", status: "completed" });
  const b5 = await insertBooking({ eventTypeId: etIntroId, createdAt: "2026-05-12T11:00:00Z", status: "no_show" });
  await addHost(b4, hostAId);
  await addHost(b5, hostAId);

  // --- Owner's Demo (collective): 1 confirmed booking with TWO hosts (A + B) ---
  const b6 = await insertBooking({ eventTypeId: etDemoId, createdAt: "2026-05-15T09:00:00Z", status: "confirmed" });
  await addHost(b6, hostAId);
  await addHost(b6, hostBId);

  // --- Another owner's booking (must be excluded by owner-scoping) ---
  const bOther = await insertBooking({ eventTypeId: otherEtId, createdAt: "2026-05-10T09:00:00Z", status: "confirmed" });
  await addHost(bOther, hostBId);

  // --- A booking OUTSIDE the range (must be excluded) ---
  await insertBooking({ eventTypeId: etIntroId, createdAt: "2026-04-01T09:00:00Z", status: "confirmed" });

  // --- Polls: owner has 3 (2 finalized, 1 open); another owner has 1 finalized (excluded) ---
  await insertPoll({ createdBy: ownerId, eventTypeId: etIntroId, status: "finalized", createdAt: "2026-05-05T09:00:00Z" });
  await insertPoll({ createdBy: ownerId, eventTypeId: etIntroId, status: "finalized", createdAt: "2026-05-06T09:00:00Z" });
  await insertPoll({ createdBy: ownerId, eventTypeId: etIntroId, status: "open", createdAt: "2026-05-07T09:00:00Z" });
  await insertPoll({ createdBy: otherId, eventTypeId: otherEtId, status: "finalized", createdAt: "2026-05-05T09:00:00Z" });
}, 120_000);

afterAll(async () => { await tdb?.stop(); });

describe("getAnalytics", () => {
  it("computes owner-scoped totals (excludes other owners + out-of-range)", async () => {
    const r = await getAnalytics(db, ownerId, RANGE);
    // 5 Intro (2 confirmed, 1 cancelled, 1 completed, 1 no_show) + 1 Demo confirmed = 6 created.
    expect(r.totals).toEqual({ created: 6, confirmed: 3, cancelled: 1, completed: 1, no_show: 1 });
  });

  it("groups by day (created-at volume)", async () => {
    const r = await getAnalytics(db, ownerId, RANGE);
    const byDay = Object.fromEntries(r.byDay.map((d) => [d.day.slice(0, 10), d.count]));
    expect(byDay["2026-05-10"]).toBe(3); // 2 confirmed + 1 cancelled
    expect(byDay["2026-05-12"]).toBe(2); // completed + no_show
    expect(byDay["2026-05-15"]).toBe(1); // demo confirmed
    // out-of-range day not present
    expect(byDay["2026-04-01"]).toBeUndefined();
  });

  it("groups by event type with titles", async () => {
    const r = await getAnalytics(db, ownerId, RANGE);
    const byEt = Object.fromEntries(r.byEventType.map((e) => [e.title, e.count]));
    expect(byEt["Intro"]).toBe(5);
    expect(byEt["Demo"]).toBe(1);
    // another owner's event type never appears
    expect(byEt["Other Intro"]).toBeUndefined();
  });

  it("counts hosts via booking_hosts (collective booking counts once per host)", async () => {
    const r = await getAnalytics(db, ownerId, RANGE);
    const byHost = Object.fromEntries(r.byHost.map((h) => [h.name, h.count]));
    // Host A is on all 5 Intro bookings + the 1 Demo booking = 6.
    expect(byHost["Host A"]).toBe(6);
    // Host B is only on the Demo booking (owner-scoped) = 1 (NOT the other owner's booking).
    expect(byHost["Host B"]).toBe(1);
  });

  it("computes cancellation + no-show rates", async () => {
    const r = await getAnalytics(db, ownerId, RANGE);
    expect(r.cancellationRate).toBeCloseTo(1 / 6, 6); // 1 cancelled / 6 created
    expect(r.noShowRate).toBeCloseTo(1 / 2, 6); // 1 no_show / (1 completed + 1 no_show)
  });

  it("computes poll conversion owner-scoped (finalized / total)", async () => {
    const r = await getAnalytics(db, ownerId, RANGE);
    expect(r.pollConversion).toBeCloseTo(2 / 3, 6); // 2 finalized / 3 total
  });

  it("returns zeros + empty arrays + null rates for an empty range", async () => {
    const empty = { from: new Date("2030-01-01T00:00:00Z"), to: new Date("2030-01-31T00:00:00Z") };
    const r = await getAnalytics(db, ownerId, empty);
    expect(r.totals).toEqual({ created: 0, confirmed: 0, cancelled: 0, completed: 0, no_show: 0 });
    expect(r.byDay).toEqual([]);
    expect(r.byEventType).toEqual([]);
    expect(r.byHost).toEqual([]);
    expect(r.cancellationRate).toBeNull();
    expect(r.noShowRate).toBeNull();
    expect(r.pollConversion).toBeNull();
  });

  it("returns no numbers at all for a user with no data", async () => {
    const r = await getAnalytics(db, otherId, { from: new Date("2030-01-01T00:00:00Z"), to: new Date("2030-12-31T00:00:00Z") });
    expect(r.totals.created).toBe(0);
    expect(r.pollConversion).toBeNull();
  });
});
