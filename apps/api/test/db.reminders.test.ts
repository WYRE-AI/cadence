import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

describe("reminder columns", () => {
  it("event_types.reminder_offsets defaults to {1440}", async () => {
    const [u] = await db.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o1','h@example.com','H','h') RETURNING id`;
    const [et] = await db.sql<{ reminder_offsets: number[] }[]>`
      INSERT INTO event_types (slug, owner_id, title, policy, duration_minutes, location)
      VALUES ('intro', ${u!.id}, 'Intro', 'ONE_ON_ONE', 30, '{"type":"phone"}'::jsonb)
      RETURNING reminder_offsets`;
    expect(et!.reminder_offsets).toEqual([1440]);
  });

  it("bookings.reminders_sent defaults to []", async () => {
    const [u] = await db.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o2','h2@example.com','H2','h2') RETURNING id`;
    const [et] = await db.sql<{ id: string }[]>`
      INSERT INTO event_types (slug, owner_id, title, policy, duration_minutes, location)
      VALUES ('demo', ${u!.id}, 'Demo', 'ONE_ON_ONE', 30, '{"type":"phone"}'::jsonb) RETURNING id`;
    const [b] = await db.sql<{ reminders_sent: unknown }[]>`
      INSERT INTO bookings (event_type_id, start_utc, end_utc, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token)
      VALUES (${et!.id}, '2026-06-01T13:00:00Z','2026-06-01T13:30:00Z','G','g@x.com','UTC', ${db.sql.json([u!.id])}, ${crypto.randomUUID()}, ${crypto.randomUUID()})
      RETURNING reminders_sent`;
    expect(b!.reminders_sent).toEqual([]);
  });
});
