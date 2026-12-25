import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

describe("migrations", () => {
  it("creates all tables incl. booking_hosts", async () => {
    const rows = await db.sql<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    `;
    const names = rows.map((r) => r.table_name);
    expect(names).toContain("bookings");
    expect(names).toContain("booking_hosts");
    expect(names).toContain("branding_settings");
  });

  it("allows users without entra_oid (multi-provider auth)", async () => {
    const [u] = await db.sql<{ id: string }[]>`
      INSERT INTO users (google_sub, email, name, slug)
      VALUES ('g-sub-migrate', 'gw@example.com', 'GW', 'gw-migrate')
      RETURNING id`;
    expect(u?.id).toBeTruthy();
  });

  it("enforces the no-overlap exclusion constraint", async () => {
    const [u] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid, email, name, slug) VALUES ('s1','a@example.com','A','a') RETURNING id`;
    const [et] = await db.sql<{ id: string }[]>`
      INSERT INTO event_types (slug, owner_id, title, policy, duration_minutes, location)
      VALUES ('intro', ${u!.id}, 'Intro', 'ONE_ON_ONE', 30, '{"type":"phone"}'::jsonb) RETURNING id`;
    const mkBooking = async () => {
      // Distinct invitee per booking: bookings_idem_uq forbids two confirmed
      // bookings for the same (event type, slot, invitee), and this test is
      // about the booking_hosts exclusion constraint, not idempotency.
      const [b] = await db.sql<{ id: string }[]>`
        INSERT INTO bookings (event_type_id, start_utc, end_utc, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token)
        VALUES (${et!.id}, '2026-06-01T13:00:00Z', '2026-06-01T13:30:00Z', 'G', ${`g-${crypto.randomUUID()}@x.com`}, 'UTC', ${db.sql.json([u!.id])}, ${crypto.randomUUID()}, ${crypto.randomUUID()})
        RETURNING id`;
      return b!.id;
    };
    const b1 = await mkBooking();
    await db.sql`INSERT INTO booking_hosts (booking_id, host_id, start_utc, end_utc)
                 VALUES (${b1}, ${u!.id}, '2026-06-01T13:00:00Z', '2026-06-01T13:30:00Z')`;
    const b2 = await mkBooking();
    await expect(
      db.sql`INSERT INTO booking_hosts (booking_id, host_id, start_utc, end_utc)
             VALUES (${b2}, ${u!.id}, '2026-06-01T13:15:00Z', '2026-06-01T13:45:00Z')`,
    ).rejects.toThrow(/booking_hosts_no_overlap|exclusion/i);
  });
});
