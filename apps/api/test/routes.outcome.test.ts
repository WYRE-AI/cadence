import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/auth/session.js";

let tdb: TestDb; let db: Db; let ownerId: string; let otherId: string; let eventTypeId: string;
const secret = "s".repeat(48);

const PAST_START = "2026-06-01T09:00:00.000Z";
const PAST_END = "2026-06-01T09:30:00.000Z";
const FUTURE_START = "2099-01-01T09:00:00.000Z";
const FUTURE_END = "2099-01-01T09:30:00.000Z";

let tokenSeq = 0;
/** Insert a booking under `eventTypeId` (or a given one) and return its id. */
async function insertBooking(opts: { start?: string; end?: string; status?: string; eventTypeId?: string } = {}): Promise<string> {
  const start = opts.start ?? PAST_START;
  const end = opts.end ?? PAST_END;
  const status = opts.status ?? "confirmed";
  const et = opts.eventTypeId ?? eventTypeId;
  const t = `tok-${tokenSeq++}`;
  const [row] = await tdb.sql<{ id: string }[]>`
    INSERT INTO bookings
      (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token)
    VALUES
      (${et}, ${start}, ${end}, ${status}, 'Guest', ${`g-${t}@example.com`}, 'UTC', '[]'::jsonb, ${`r-${t}`}, ${`c-${t}`})
    RETURNING id`;
  return row!.id;
}

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const [owner] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('owner-oid','owner@example.com','Owner','owner') RETURNING id`;
  ownerId = owner!.id;
  const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('other-oid','other@example.com','Other','other') RETURNING id`;
  otherId = other!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${ownerId},'Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

function app() {
  return buildApp({ config: loadConfig({}), adminDeps: { db, sessionSecret: secret, createBooking: async () => { throw new Error("unused in this test"); } } });
}
async function sessionCookie(userId = ownerId) {
  return `cadence_session=${await signSession({ userId }, secret)}`;
}

describe("PATCH /v1/admin/bookings/:id/outcome", () => {
  it("401 without a session", async () => {
    const a = await app();
    const id = await insertBooking();
    const res = await a.inject({ method: "PATCH", url: `/v1/admin/bookings/${id}/outcome`, payload: { outcome: "no_show" } });
    expect(res.statusCode).toBe(401);
    await a.close();
  });

  it("204 marks a past confirmed booking", async () => {
    const a = await app();
    const id = await insertBooking();
    const res = await a.inject({
      method: "PATCH", url: `/v1/admin/bookings/${id}/outcome`,
      headers: { cookie: await sessionCookie() }, payload: { outcome: "no_show" },
    });
    expect(res.statusCode).toBe(204);
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${id}`;
    expect(row!.status).toBe("no_show");
    await a.close();
  });

  it("400 not_past for a future booking", async () => {
    const a = await app();
    const id = await insertBooking({ start: FUTURE_START, end: FUTURE_END });
    const res = await a.inject({
      method: "PATCH", url: `/v1/admin/bookings/${id}/outcome`,
      headers: { cookie: await sessionCookie() }, payload: { outcome: "completed" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "not_past" });
    await a.close();
  });

  it("400 invalid_state for a cancelled booking", async () => {
    const a = await app();
    const id = await insertBooking({ status: "cancelled" });
    const res = await a.inject({
      method: "PATCH", url: `/v1/admin/bookings/${id}/outcome`,
      headers: { cookie: await sessionCookie() }, payload: { outcome: "completed" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_state" });
    await a.close();
  });

  it("404 for a booking owned by another user (no IDOR)", async () => {
    const a = await app();
    const id = await insertBooking();
    const res = await a.inject({
      method: "PATCH", url: `/v1/admin/bookings/${id}/outcome`,
      headers: { cookie: await sessionCookie(otherId) }, payload: { outcome: "completed" },
    });
    expect(res.statusCode).toBe(404);
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${id}`;
    expect(row!.status).toBe("confirmed"); // untouched
    await a.close();
  });

  it("400 on an invalid outcome value", async () => {
    const a = await app();
    const id = await insertBooking();
    const res = await a.inject({
      method: "PATCH", url: `/v1/admin/bookings/${id}/outcome`,
      headers: { cookie: await sessionCookie() }, payload: { outcome: "maybe" },
    });
    expect(res.statusCode).toBe(400);
    await a.close();
  });
});
