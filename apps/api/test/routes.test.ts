import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { FakeProvider } from "./helpers/fakeProvider.js";
import { MemorySlotHolder } from "../src/redis.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { getAvailability } from "../src/services/availability.js";
import { createBooking, cancelBooking, rescheduleBooking } from "../src/services/booking.js";
import { loadConfig } from "../src/config.js";
import { FakeEmailSender } from "./helpers/fakeEmail.js";
import { MemoryReminderScheduler } from "./helpers/fakeReminders.js";

/** Next strictly-future Monday (UTC) — the seeded schedule is Monday 09:00-11:00 UTC.
 *  Computed at runtime so this test never rots as the calendar advances. */
function nextMondayUtc(): { rangeStart: string; rangeEnd: string } {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  // advance to the next Monday at least 1 day out (1 = Monday in getUTCDay)
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== 1);
  const end = new Date(d);
  end.setUTCDate(end.getUTCDate() + 1);
  return { rangeStart: d.toISOString(), rangeEnd: end.toISOString() };
}

/** Concrete slot start/end on the next Monday at HH:00 UTC (within the seeded
 *  09:00-11:00 window). Computed at runtime so it never rots as time advances. */
function nextMondaySlot(hourUtc: number): { start: string; end: string } {
  const d = new Date(nextMondayUtc().rangeStart);
  d.setUTCHours(hourUtc, 0, 0, 0);
  const end = new Date(d);
  end.setUTCMinutes(30);
  return { start: d.toISOString(), end: end.toISOString() };
}

let tdb: TestDb;
let db: Db;
let eventTypeId: string;
let hostId: string;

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

function appWithDeps() {
  const provider = new FakeProvider();
  const holder = new MemorySlotHolder();
  const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
  const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "http://localhost:3000" };
  return buildApp({
    config: loadConfig({}),
    deps: {
      getAvailability: (req) => getAvailability(db, resolve, req),
      createBooking: (input) => createBooking(db, holder, resolve, input, notify),
      rescheduleBooking: (token, next) => rescheduleBooking(db, holder, resolve, token, next, notify),
      cancelBooking: (token) => cancelBooking(db, resolve, token, notify),
      getBookingByToken: async () => null,
      getPublicEventType: async () => null,
      getPublicEventTypeBySlug: async () => null,
      recordPageView: async () => false,
      getPublicPoll: async () => null,
      castBallot: async () => { throw new Error("unused in this test"); },
      getPublicRoutingForm: async () => null,
      evaluateRoutingForm: async () => null,
    },
  });
}

describe("HTTP booking flow", () => {
  it("lists availability, books a slot, returns 409 on a repeat, then cancels", async () => {
    const app = await appWithDeps();

    const { rangeStart, rangeEnd } = nextMondayUtc();
    const avail = await app.inject({
      method: "GET",
      url: `/v1/availability?eventTypeId=${eventTypeId}&rangeStart=${rangeStart}&rangeEnd=${rangeEnd}`,
    });
    expect(avail.statusCode).toBe(200);
    const slots = avail.json().slots as { start: string; end: string }[];
    expect(slots.length).toBeGreaterThan(0);

    const slot = slots[0]!;
    const book = await app.inject({
      method: "POST",
      url: "/v1/bookings",
      payload: { eventTypeId, start: slot.start, end: slot.end, inviteeName: "G", inviteeEmail: "g@x.com", inviteeTimezone: "UTC" },
    });
    expect(book.statusCode).toBe(201);
    const { cancelToken } = book.json();

    const dup = await app.inject({
      method: "POST",
      url: "/v1/bookings",
      payload: { eventTypeId, start: slot.start, end: slot.end, inviteeName: "H", inviteeEmail: "h@x.com", inviteeTimezone: "UTC" },
    });
    expect(dup.statusCode).toBe(409);

    const cancel = await app.inject({ method: "POST", url: `/v1/bookings/${cancelToken}/cancel` });
    expect(cancel.statusCode).toBe(204);

    await app.close();
  });

  it("returns 400 for an invalid booking payload", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "POST", url: "/v1/bookings", payload: { eventTypeId: "not-a-uuid", start: "nope" } });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("returns 400 invalid_answers when a required intake answer is missing", async () => {
    const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location,questions)
      VALUES ('intro-q',${hostId},'Intro Q','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb,
        ${tdb.sql.json([{ id: "q1", label: "Company", type: "text", required: true }])}) RETURNING id`;
    await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${et!.id},${hostId})`;
    const app = await appWithDeps();
    const slot = nextMondaySlot(10);
    const res = await app.inject({
      method: "POST", url: "/v1/bookings",
      payload: { eventTypeId: et!.id, start: slot.start, end: slot.end, inviteeName: "Q", inviteeEmail: "q@x.com", inviteeTimezone: "UTC" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_answers", issues: [{ questionId: "q1", reason: "required" }] });
    await app.close();
  });

  it("reschedules a booking to a new slot via token", async () => {
    const app = await appWithDeps();
    const slot1 = nextMondaySlot(9);
    const slot2 = nextMondaySlot(10);
    const book = await app.inject({
      method: "POST", url: "/v1/bookings",
      payload: { eventTypeId, start: slot1.start, end: slot1.end, inviteeName: "R", inviteeEmail: "r@x.com", inviteeTimezone: "UTC" },
    });
    expect(book.statusCode).toBe(201);
    const { rescheduleToken } = book.json();
    const res = await app.inject({
      method: "POST", url: `/v1/bookings/${rescheduleToken}/reschedule`,
      payload: { start: slot2.start, end: slot2.end },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().rescheduleToken).toBeTruthy();
    await app.close();
  });

  it("returns 404 cancelling an unknown token", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "POST", url: "/v1/bookings/does-not-exist/cancel" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
