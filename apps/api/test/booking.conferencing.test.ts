import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { MeetingLinkProvider } from "@cadence/shared";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { FakeProvider } from "./helpers/fakeProvider.js";
import { MemorySlotHolder } from "../src/redis.js";
import { makeDb, type Db } from "../src/db.js";
import { createBooking } from "../src/services/booking.js";
import { FakeEmailSender } from "./helpers/fakeEmail.js";
import { MemoryReminderScheduler } from "./helpers/fakeReminders.js";

let tdb: TestDb;
let db: Db;
let hostAId: string;
let hostBId: string;
let zoomEtId: string;
let meetEtId: string;
let phoneEtId: string;

/** In-memory MeetingLinkProvider: records createMeeting inputs, returns a fixed link. */
class FakeMeetingLinks implements MeetingLinkProvider {
  created: { hostEmail: string; subject: string; startIso: string; durationMinutes: number }[] = [];
  async createMeeting(input: { hostEmail: string; subject: string; startIso: string; durationMinutes: number }) {
    this.created.push(input);
    return { joinUrl: "https://zoom.example.com/j/123456789", externalId: "123456789" };
  }
}

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [a] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('za','a@example.com','A','UTC','za') RETURNING id`;
  const [b] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('zb','b@example.com','B','UTC','zb') RETURNING id`;
  hostAId = a!.id;
  hostBId = b!.id;
  for (const hostId of [hostAId, hostBId]) {
    await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
      VALUES (${hostId},'UTC', ${tdb.sql.json([{ weekday: 1, startLocal: "09:00", endLocal: "17:00" }])}, '[]'::jsonb)`;
  }
  // COLLECTIVE with two hosts: proves ONE zoom meeting per booking, its link on BOTH events.
  const [zoomEt] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('zoom-call',${hostAId},'Zoom call','COLLECTIVE',30,30,'{"type":"zoom"}'::jsonb) RETURNING id`;
  zoomEtId = zoomEt!.id;
  await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${zoomEtId},${hostAId}),(${zoomEtId},${hostBId})`;
  const [meetEt] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('meet-call',${hostAId},'Meet call','ONE_ON_ONE',30,30,'{"type":"google_meet"}'::jsonb) RETURNING id`;
  meetEtId = meetEt!.id;
  await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${meetEtId},${hostAId})`;
  const [phoneEt] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('phone-call',${hostAId},'Phone call','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  phoneEtId = phoneEt!.id;
  await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${phoneEtId},${hostAId})`;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

const baseInput = {
  eventTypeId: "",
  start: "2026-06-01T09:00:00.000Z",
  end: "2026-06-01T09:30:00.000Z",
  inviteeName: "Guest",
  inviteeEmail: "g@example.com",
  inviteeTimezone: "UTC",
  now: "2026-05-01T00:00:00.000Z",
};

function makeNotify() {
  return { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
}

describe("createBooking conferencing dispatch", () => {
  it("zoom location: one meeting per booking, link on every host's calendar event, meetingUrl persisted", async () => {
    const provider = new FakeProvider();
    const resolve = async (hostId: string) => ({ provider, externalId: hostId, accessToken: "t" });
    const meetings = new FakeMeetingLinks();
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId: zoomEtId }, makeNotify(), meetings);

    // ONE zoom meeting for the booking despite two (collective) hosts, created
    // as the assigned (first) host.
    expect(res.hostIds).toHaveLength(2);
    expect(meetings.created).toHaveLength(1);
    const [assigned] = await tdb.sql<{ email: string }[]>`SELECT email FROM users WHERE id = ${res.hostIds[0]!}`;
    expect(meetings.created[0]).toEqual({
      hostEmail: assigned!.email, subject: "Zoom call",
      startIso: baseInput.start, durationMinutes: 30,
    });

    // Both hosts' calendar events carry the link (location + body), and neither
    // asked its calendar provider for a native online meeting.
    expect(provider.createdInputs).toHaveLength(2);
    for (const e of provider.createdInputs) {
      expect(e.onlineMeeting).toBe(false);
      expect(e.location).toBe("https://zoom.example.com/j/123456789");
      expect(e.body).toContain("https://zoom.example.com/j/123456789");
    }

    const [row] = await tdb.sql<{ meeting_url: string | null }[]>`SELECT meeting_url FROM bookings WHERE id = ${res.id}`;
    expect(row!.meeting_url).toBe("https://zoom.example.com/j/123456789");
  });

  it("zoom location with zoom NOT configured: booking still succeeds, no meeting link", async () => {
    const provider = new FakeProvider();
    const resolve = async (hostId: string) => ({ provider, externalId: hostId, accessToken: "t" });
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId: zoomEtId, start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T10:30:00.000Z" }, makeNotify());
    const [row] = await tdb.sql<{ status: string; meeting_url: string | null }[]>`SELECT status, meeting_url FROM bookings WHERE id = ${res.id}`;
    expect(row!.status).toBe("confirmed");
    expect(row!.meeting_url).toBeNull();
    expect(provider.createdInputs.every((e) => e.onlineMeeting === false && e.location === undefined)).toBe(true);
  });

  it("zoom location with a failing zoom provider: booking still succeeds without a link (best-effort)", async () => {
    class ThrowingMeetings implements MeetingLinkProvider {
      async createMeeting(): Promise<{ joinUrl: string; externalId: string }> { throw new Error("zoom 503"); }
    }
    const provider = new FakeProvider();
    const resolve = async (hostId: string) => ({ provider, externalId: hostId, accessToken: "t" });
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId: zoomEtId, start: "2026-06-01T11:00:00.000Z", end: "2026-06-01T11:30:00.000Z" },
      makeNotify(), new ThrowingMeetings());
    const [row] = await tdb.sql<{ status: string; meeting_url: string | null }[]>`SELECT status, meeting_url FROM bookings WHERE id = ${res.id}`;
    expect(row!.status).toBe("confirmed");
    expect(row!.meeting_url).toBeNull();
    // The calendar events were still created, just without a link.
    expect(provider.createdInputs).toHaveLength(2);
  });

  it("google_meet location requests the calendar provider's native online meeting", async () => {
    const provider = new FakeProvider();
    const resolve = async (hostId: string) => ({ provider, externalId: hostId, accessToken: "t" });
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId: meetEtId, start: "2026-06-01T12:00:00.000Z", end: "2026-06-01T12:30:00.000Z" }, makeNotify());
    expect(provider.createdInputs[0]!.onlineMeeting).toBe(true);
    // The provider's joinUrl (whatever conferencing the host's calendar mints —
    // Meet on Google, Teams on Graph) is harvested into meetingUrl.
    const [row] = await tdb.sql<{ meeting_url: string | null }[]>`SELECT meeting_url FROM bookings WHERE id = ${res.id}`;
    expect(row!.meeting_url).toMatch(/^https:/);
  });

  it("phone location asks for no online meeting and persists no meetingUrl", async () => {
    const provider = new FakeProvider();
    const resolve = async (hostId: string) => ({ provider, externalId: hostId, accessToken: "t" });
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId: phoneEtId, start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T13:30:00.000Z" }, makeNotify());
    expect(provider.createdInputs[0]!.onlineMeeting).toBe(false);
    const [row] = await tdb.sql<{ meeting_url: string | null }[]>`SELECT meeting_url FROM bookings WHERE id = ${res.id}`;
    expect(row!.meeting_url).toBeNull();
  });
});
