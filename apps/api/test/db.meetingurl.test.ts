import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

describe("bookings.meeting_url", () => {
  it("defaults to null and accepts a value", async () => {
    const [u] = await db.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o1','h@example.com','H','h') RETURNING id`;
    const [et] = await db.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location) VALUES ('intro',${u!.id},'Intro','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb) RETURNING id`;
    const [b1] = await db.sql<{ meeting_url: string | null }[]>`
      INSERT INTO bookings (event_type_id, start_utc, end_utc, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token)
      VALUES (${et!.id},'2026-06-01T13:00:00Z','2026-06-01T13:30:00Z','G','g@x.com','UTC', ${db.sql.json([u!.id])}, ${crypto.randomUUID()}, ${crypto.randomUUID()})
      RETURNING meeting_url`;
    expect(b1!.meeting_url).toBeNull();
    const [b2] = await db.sql<{ meeting_url: string | null }[]>`
      INSERT INTO bookings (event_type_id, start_utc, end_utc, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token, meeting_url)
      VALUES (${et!.id},'2026-06-01T14:00:00Z','2026-06-01T14:30:00Z','G2','g2@x.com','UTC', ${db.sql.json([u!.id])}, ${crypto.randomUUID()}, ${crypto.randomUUID()}, 'https://teams.microsoft.com/l/x')
      RETURNING meeting_url`;
    expect(b2!.meeting_url).toBe('https://teams.microsoft.com/l/x');
  });
});
