import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

describe("bookings outcome statuses (migration 0011)", () => {
  it("accepts 'completed' and 'no_show' status round-trip", async () => {
    const [u] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('oc1','oc@example.com','OC','oc') RETURNING id`;
    const [et] = await db.sql<{ id: string }[]>`
      INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
      VALUES ('intro',${u!.id},'Intro','ONE_ON_ONE',30,'{"type":"phone"}'::jsonb) RETURNING id`;

    const insert = async (status: string) => {
      const [b] = await db.sql<{ status: string }[]>`
        INSERT INTO bookings (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token)
        VALUES (${et!.id},'2026-06-01T13:00:00Z','2026-06-01T13:30:00Z',${status},'G','g@x.com','UTC', ${db.sql.json([u!.id])}, ${crypto.randomUUID()}, ${crypto.randomUUID()})
        RETURNING status`;
      return b!.status;
    };

    expect(await insert("completed")).toBe("completed");
    expect(await insert("no_show")).toBe("no_show");
  });
});

describe("analytics indexes (migration 0011)", () => {
  it("creates bookings_event_type_created_idx and bookings_event_type_start_idx", async () => {
    const rows = await db.sql<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes WHERE tablename = 'bookings'`;
    const names = rows.map((r) => r.indexname);
    expect(names).toContain("bookings_event_type_created_idx");
    expect(names).toContain("bookings_event_type_start_idx");
  });
});
