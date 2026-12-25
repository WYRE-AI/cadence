import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { FakeProvider } from "./helpers/fakeProvider.js";
import { MemorySlotHolder } from "../src/redis.js";
import { makeDb, type Db } from "../src/db.js";
import { createBooking, SlotTakenError } from "../src/services/booking.js";
import { getAvailability } from "../src/services/availability.js";
import { FakeEmailSender } from "./helpers/fakeEmail.js";
import { MemoryReminderScheduler } from "./helpers/fakeReminders.js";

let tdb: TestDb;
let db: Db;
let hostId: string;
let groupEtId: string; // capacity 2
let cap1EtId: string; // capacity 1

const resolve = async () => ({ provider: new FakeProvider(), externalId: "gh@example.com", accessToken: "t" });
const deps = () => ({ email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" });

// 2026-06-01 is a Monday; host is free Mon 09:00–11:00 UTC.
const base = {
  start: "2026-06-01T09:00:00.000Z",
  end: "2026-06-01T09:30:00.000Z",
  inviteeName: "Guest",
  inviteeTimezone: "UTC",
  now: "2026-05-01T00:00:00.000Z",
};

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('g','gh@example.com','GH','UTC','gh') RETURNING id`;
  hostId = u!.id;
  await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
    VALUES (${hostId},'UTC', ${tdb.sql.json([{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }])}, '[]'::jsonb)`;
  const [g] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,capacity,location)
    VALUES ('grp',${hostId},'Group','GROUP',30,30,2,'{"type":"phone"}'::jsonb) RETURNING id`;
  groupEtId = g!.id;
  await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${groupEtId},${hostId})`;
  const [c] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,capacity,location)
    VALUES ('grp1',${hostId},'GroupCap1','GROUP',30,30,1,'{"type":"phone"}'::jsonb) RETURNING id`;
  cap1EtId = c!.id;
  await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${cap1EtId},${hostId})`;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

describe("GROUP capacity", () => {
  it("fills to capacity then rejects the (capacity+1)th booking for the same slot", async () => {
    const slot = { start: "2026-06-01T09:00:00.000Z", end: "2026-06-01T09:30:00.000Z" };
    // capacity 2: two distinct invitees succeed
    await createBooking(db, new MemorySlotHolder(), resolve, { ...base, ...slot, eventTypeId: groupEtId, inviteeEmail: "a@x.com" }, deps());
    await createBooking(db, new MemorySlotHolder(), resolve, { ...base, ...slot, eventTypeId: groupEtId, inviteeEmail: "b@x.com" }, deps());
    // third distinct invitee is over capacity -> rejected
    await expect(
      createBooking(db, new MemorySlotHolder(), resolve, { ...base, ...slot, eventTypeId: groupEtId, inviteeEmail: "c@x.com" }, deps()),
    ).rejects.toBeInstanceOf(SlotTakenError);
    const rows = await tdb.sql`SELECT id FROM bookings WHERE event_type_id = ${groupEtId} AND start_utc = ${slot.start} AND status = 'confirmed'`;
    expect(rows).toHaveLength(2);
  });

  it("availability shows remaining seats and hides a full slot", async () => {
    const range = { eventTypeId: cap1EtId, rangeStart: "2026-06-01T00:00:00.000Z", rangeEnd: "2026-06-02T00:00:00.000Z", now: base.now };
    const slotStart = "2026-06-01T10:00:00.000Z";
    const before = await getAvailability(db, resolve, range);
    const beforeSlot = before.find((s) => s.start === slotStart);
    expect(beforeSlot?.remaining).toBe(1);
    // book the single seat
    await createBooking(db, new MemorySlotHolder(), resolve,
      { ...base, start: slotStart, end: "2026-06-01T10:30:00.000Z", eventTypeId: cap1EtId, inviteeEmail: "solo@x.com" }, deps());
    const after = await getAvailability(db, resolve, range);
    expect(after.find((s) => s.start === slotStart)).toBeUndefined(); // full -> gone
  });

  it("is idempotent: the same invitee re-submitting the same slot returns the original booking", async () => {
    const slot = { start: "2026-06-01T10:30:00.000Z", end: "2026-06-01T11:00:00.000Z" };
    const first = await createBooking(db, new MemorySlotHolder(), resolve, { ...base, ...slot, eventTypeId: groupEtId, inviteeEmail: "dup@x.com" }, deps());
    const second = await createBooking(db, new MemorySlotHolder(), resolve, { ...base, ...slot, eventTypeId: groupEtId, inviteeEmail: "dup@x.com" }, deps());
    expect(second.id).toBe(first.id); // same booking, not a duplicate
    const rows = await tdb.sql`SELECT id FROM bookings WHERE event_type_id = ${groupEtId} AND start_utc = ${slot.start} AND invitee_email = 'dup@x.com' AND status = 'confirmed'`;
    expect(rows).toHaveLength(1);
  });

  it("two concurrent bookings for the last seat yield exactly one success (DB backstop, no shared hold)", async () => {
    // Separate MemorySlotHolders => the in-memory hold gives zero cross-request protection,
    // so the per-slot advisory lock + count inside the transaction is the only thing standing.
    const slot = { start: "2026-06-01T09:30:00.000Z", end: "2026-06-01T10:00:00.000Z" };
    const results = await Promise.allSettled([
      createBooking(db, new MemorySlotHolder(), resolve, { ...base, ...slot, eventTypeId: cap1EtId, inviteeEmail: "race1@x.com" }, deps()),
      createBooking(db, new MemorySlotHolder(), resolve, { ...base, ...slot, eventTypeId: cap1EtId, inviteeEmail: "race2@x.com" }, deps()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const rows = await tdb.sql`SELECT id FROM bookings WHERE event_type_id = ${cap1EtId} AND start_utc = ${slot.start} AND status = 'confirmed'`;
    expect(rows).toHaveLength(1);
  });
});
