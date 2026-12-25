import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { getBookingByToken } from "../src/services/booking-lookup.js";

let tdb: TestDb; let db: Db; let eventTypeId: string;

const START = "2099-01-04T09:00:00.000Z"; // a Monday far in the future
const END = "2099-01-04T09:30:00.000Z";

let tokenSeq = 0;
/** Insert a booking under `eventTypeId` with the full NOT NULL column set and
 *  return its reschedule token. */
async function insertBooking(opts: { status?: string } = {}): Promise<string> {
  const status = opts.status ?? "confirmed";
  const t = `tok-${tokenSeq++}`;
  const rescheduleToken = `r-${t}`;
  await tdb.sql`
    INSERT INTO bookings
      (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token)
    VALUES
      (${eventTypeId}, ${START}, ${END}, ${status}, 'Guest', 'g@example.com', 'UTC', '[]'::jsonb, ${rescheduleToken}, ${`c-${t}`})`;
  return rescheduleToken;
}

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const [owner] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('owner-oid','owner@example.com','Owner','owner') RETURNING id`;
  const ownerId = owner!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${ownerId},'Intro Call','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

function app() {
  return buildApp({
    config: loadConfig({}),
    deps: {
      getAvailability: async () => [],
      createBooking: async () => { throw new Error("unused in this test"); },
      rescheduleBooking: async () => { throw new Error("unused in this test"); },
      cancelBooking: async () => { throw new Error("unused in this test"); },
      getBookingByToken: (token) => getBookingByToken(db, token),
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

describe("GET /v1/bookings/:token", () => {
  it("returns the reschedule allowlist shape and never leaks the token", async () => {
    const a = await app();
    const token = await insertBooking();
    const res = await a.inject({ method: "GET", url: `/v1/bookings/${token}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      eventTypeId,
      eventSlug: "intro",
      userSlug: "owner",
      title: "Intro Call",
      durationMinutes: 30,
      start: START,
      end: END,
    });
    // The reschedule token must never appear anywhere in the response body.
    expect(res.body).not.toContain(token);
    await a.close();
  });

  it("returns 404 for an unknown token", async () => {
    const a = await app();
    const res = await a.inject({ method: "GET", url: "/v1/bookings/does-not-exist" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await a.close();
  });

  it("returns 404 for a cancelled booking", async () => {
    const a = await app();
    const token = await insertBooking({ status: "cancelled" });
    const res = await a.inject({ method: "GET", url: `/v1/bookings/${token}` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await a.close();
  });
});
