import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/auth/session.js";

let tdb: TestDb; let db: Db; let userId: string; let eventTypeId: string;
const secret = "s".repeat(48);

let tokenSeq = 0;
async function insertBooking(status: string, createdAt: string): Promise<void> {
  const t = `tok-${tokenSeq++}`;
  await tdb.sql`
    INSERT INTO bookings
      (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token, created_at)
    VALUES
      (${eventTypeId}, '2026-05-10T09:00:00Z', '2026-05-10T09:30:00Z', ${status},
       'Guest', 'g@example.com', 'UTC', '[]'::jsonb, ${`r-${t}`}, ${`c-${t}`}, ${createdAt})`;
}

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o1','h@example.com','H','h') RETURNING id`;
  userId = u!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${userId},'Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
  await insertBooking("confirmed", "2026-05-10T09:00:00Z");
  await insertBooking("cancelled", "2026-05-11T09:00:00Z");
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

function app() {
  return buildApp({ config: loadConfig({}), analyticsDeps: { db, sessionSecret: secret } });
}
async function sessionCookie() {
  return `cadence_session=${await signSession({ userId }, secret)}`;
}

describe("GET /v1/admin/analytics", () => {
  it("401 without a session", async () => {
    const a = await app();
    const res = await a.inject({ method: "GET", url: "/v1/admin/analytics" });
    expect(res.statusCode).toBe(401);
    await a.close();
  });

  it("200 with the aggregate shape (owner-scoped)", async () => {
    const a = await app();
    const res = await a.inject({
      method: "GET",
      url: "/v1/admin/analytics?from=2026-05-01T00:00:00Z&to=2026-05-31T00:00:00Z",
      headers: { cookie: await sessionCookie() },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.totals).toEqual({ created: 2, confirmed: 1, cancelled: 1, completed: 0, no_show: 0 });
    expect(Array.isArray(body.byDay)).toBe(true);
    expect(Array.isArray(body.byEventType)).toBe(true);
    expect(Array.isArray(body.byHost)).toBe(true);
    expect(body.cancellationRate).toBeCloseTo(0.5, 6);
    expect(body.noShowRate).toBeNull();
    expect(body.pollConversion).toBeNull();
    await a.close();
  });

  it("200 with default last-30-days range when no params given", async () => {
    const a = await app();
    const res = await a.inject({ method: "GET", url: "/v1/admin/analytics", headers: { cookie: await sessionCookie() } });
    expect(res.statusCode).toBe(200);
    expect(res.json().totals).toBeTruthy();
    await a.close();
  });

  it("400 on an inverted range (from after to)", async () => {
    const a = await app();
    const res = await a.inject({
      method: "GET",
      url: "/v1/admin/analytics?from=2026-05-31T00:00:00Z&to=2026-05-01T00:00:00Z",
      headers: { cookie: await sessionCookie() },
    });
    expect(res.statusCode).toBe(400);
    await a.close();
  });

  it("400 on an oversized range (> 366 days)", async () => {
    const a = await app();
    const res = await a.inject({
      method: "GET",
      url: "/v1/admin/analytics?from=2024-01-01T00:00:00Z&to=2026-01-01T00:00:00Z",
      headers: { cookie: await sessionCookie() },
    });
    expect(res.statusCode).toBe(400);
    await a.close();
  });
});

describe("GET /v1/admin/bookings/past", () => {
  it("401 without a session", async () => {
    const a = await app();
    const res = await a.inject({ method: "GET", url: "/v1/admin/bookings/past" });
    expect(res.statusCode).toBe(401);
    await a.close();
  });

  it("returns the host's past confirmed bookings only", async () => {
    const a = await app();
    const res = await a.inject({ method: "GET", url: "/v1/admin/bookings/past", headers: { cookie: await sessionCookie() } });
    expect(res.statusCode).toBe(200);
    const bookings = res.json().bookings as { id: string; eventTypeTitle: string; inviteeName: string; startUtc: string }[];
    // The seeded confirmed past booking is included; the cancelled one is not.
    expect(bookings.length).toBe(1);
    expect(bookings[0]!.eventTypeTitle).toBe("Intro");
    expect(bookings[0]!.inviteeName).toBe("Guest");
    expect(bookings[0]!.startUtc).toBe("2026-05-10T09:00:00.000Z");
    await a.close();
  });
});
