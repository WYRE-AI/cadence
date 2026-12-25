import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { FakeProvider } from "./helpers/fakeProvider.js";
import { MemorySlotHolder } from "../src/redis.js";
import { makeDb, type Db } from "../src/db.js";
import { createBooking, rescheduleBooking } from "../src/services/booking.js";
import { FakeEmailSender } from "./helpers/fakeEmail.js";
import { MemoryReminderScheduler } from "./helpers/fakeReminders.js";

let tdb: TestDb;
let db: Db;
let hostId: string;
let eventTypeId: string;

const ATTENDEES = [
  { name: "Voter One", email: "v1@example.com" },
  { name: "Voter Two", email: "v2@example.com" },
];

const base = {
  eventTypeId: "",
  start: "2026-06-01T09:00:00.000Z",
  end: "2026-06-01T09:30:00.000Z",
  inviteeName: "Winner",
  inviteeEmail: "winner@example.com",
  inviteeTimezone: "UTC",
  now: "2026-05-01T00:00:00.000Z",
};

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('att-oid','att-host@example.com','AttH','UTC','att-host') RETURNING id`;
  hostId = u!.id;
  await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
    VALUES (${hostId},'UTC', ${tdb.sql.json([{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }])}, '[]'::jsonb)`;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('att-intro',${hostId},'AttIntro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
  await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${eventTypeId},${hostId})`;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

describe("additional attendees across reschedule (poll-created bookings)", () => {
  it("persists additionalAttendees on the booking row at create", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "att-host@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...base, eventTypeId, additionalAttendees: ATTENDEES }, notify);
    const [row] = await tdb.sql<{ additional_attendees: unknown }[]>`SELECT additional_attendees FROM bookings WHERE id = ${res.id}`;
    expect(row!.additional_attendees).toEqual(ATTENDEES);
    // and they went onto the original calendar event, as before
    expect(provider.createdInputs[0]!.additionalAttendees).toEqual(ATTENDEES);
  });

  it("carries additionalAttendees onto the replacement booking and its calendar event on reschedule", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "att-host@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const orig = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...base, eventTypeId, start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T10:30:00.000Z", additionalAttendees: ATTENDEES }, notify);

    const moved = await rescheduleBooking(db, new MemorySlotHolder(), resolve, orig.rescheduleToken,
      { start: "2026-06-01T10:30:00.000Z", end: "2026-06-01T11:00:00.000Z", now: base.now }, notify);

    // replacement row keeps the attendees
    const [row] = await tdb.sql<{ additional_attendees: unknown }[]>`SELECT additional_attendees FROM bookings WHERE id = ${moved.id}`;
    expect(row!.additional_attendees).toEqual(ATTENDEES);
    // the NEW calendar event (last createEvent call) includes them — this was the drop
    const lastEvent = provider.createdInputs[provider.createdInputs.length - 1]!;
    expect(lastEvent.additionalAttendees).toEqual(ATTENDEES);
  });
});
