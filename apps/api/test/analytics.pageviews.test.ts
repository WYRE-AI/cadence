import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { getAnalytics, recordPageView } from "../src/services/analytics.js";

let tdb: TestDb;
let db: Db;
let ownerId: string;
let otherId: string;
let etId: string;
let inactiveEtId: string;
let otherEtId: string;

const FROM = new Date("2026-05-01T00:00:00.000Z");
const TO = new Date("2026-05-31T23:59:59.000Z");
const RANGE = { from: FROM, to: TO };

let tokenSeq = 0;
async function insertBooking(eventTypeId: string, createdAt: string): Promise<void> {
  const t = `pv-tok-${tokenSeq++}`;
  await tdb.sql`
    INSERT INTO bookings
      (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token, created_at)
    VALUES
      (${eventTypeId}, '2026-05-10T09:00:00Z', '2026-05-10T09:30:00Z', 'confirmed',
       'Guest', ${`g-${t}@example.com`}, 'UTC', '[]'::jsonb, ${`r-${t}`}, ${`c-${t}`}, ${createdAt})`;
}

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [owner] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('pv-owner','pv-owner@example.com','PvOwner','pv-owner') RETURNING id`;
  ownerId = owner!.id;
  const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('pv-other','pv-other@example.com','PvOther','pv-other') RETURNING id`;
  otherId = other!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
    VALUES ('pv-intro',${ownerId},'PvIntro','ONE_ON_ONE',30,'{"type":"phone"}'::jsonb) RETURNING id`;
  etId = et!.id;
  const [inactive] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location,active)
    VALUES ('pv-inactive',${ownerId},'PvInactive','ONE_ON_ONE',30,'{"type":"phone"}'::jsonb,false) RETURNING id`;
  inactiveEtId = inactive!.id;
  const [otherEt] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
    VALUES ('pv-other-et',${otherId},'PvOtherEt','ONE_ON_ONE',30,'{"type":"phone"}'::jsonb) RETURNING id`;
  otherEtId = otherEt!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

describe("recordPageView", () => {
  it("records a view for an active event type", async () => {
    expect(await recordPageView(db, etId)).toBe(true);
    const rows = await tdb.sql`SELECT * FROM page_views WHERE event_type_id = ${etId}`;
    expect(rows).toHaveLength(1);
  });

  it("refuses unknown and inactive event types without writing a row", async () => {
    expect(await recordPageView(db, "00000000-0000-0000-0000-000000000000")).toBe(false);
    expect(await recordPageView(db, inactiveEtId)).toBe(false);
    const rows = await tdb.sql`SELECT * FROM page_views WHERE event_type_id = ${inactiveEtId}`;
    expect(rows).toHaveLength(0);
  });
});

describe("page-view conversion in getAnalytics", () => {
  it("counts owner-scoped views in range and computes viewConversion", async () => {
    // 3 more views for the owner's event type inside the range (1 already exists
    // from the recordPageView test, but with viewed_at = now — outside RANGE).
    for (const at of ["2026-05-02T10:00:00Z", "2026-05-03T10:00:00Z", "2026-05-04T10:00:00Z", "2026-05-05T10:00:00Z"]) {
      await tdb.sql`INSERT INTO page_views (event_type_id, viewed_at) VALUES (${etId}, ${at})`;
    }
    // another owner's views must not count
    await tdb.sql`INSERT INTO page_views (event_type_id, viewed_at) VALUES (${otherEtId}, '2026-05-02T10:00:00Z')`;
    // 2 bookings in range -> conversion 2/4
    await insertBooking(etId, "2026-05-10T09:00:00Z");
    await insertBooking(etId, "2026-05-11T09:00:00Z");

    const res = await getAnalytics(db, ownerId, RANGE);
    expect(res.pageViews).toBe(4);
    expect(res.viewConversion).toBeCloseTo(2 / 4);
  });

  it("returns null viewConversion when there are no views in range", async () => {
    const res = await getAnalytics(db, otherId, { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-01-31T00:00:00Z") });
    expect(res.pageViews).toBe(0);
    expect(res.viewConversion).toBeNull();
  });
});
