import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { CalendarEventInput, ExternalRef } from "@cadence/shared";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { FakeProvider } from "./helpers/fakeProvider.js";
import { MemorySlotHolder } from "../src/redis.js";
import { makeDb, type Db } from "../src/db.js";
import { createBooking, SlotTakenError, InvalidAnswersError, rescheduleBooking, cancelBooking } from "../src/services/booking.js";
import { FakeEmailSender } from "./helpers/fakeEmail.js";
import { MemoryReminderScheduler } from "./helpers/fakeReminders.js";

let tdb: TestDb;
let db: Db;
let hostId: string;
let eventTypeId: string;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('s','h@example.com','H','UTC','h') RETURNING id`;
  hostId = u!.id;
  await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
    VALUES (${hostId},'UTC', ${tdb.sql.json([{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }])}, '[]'::jsonb)`;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${hostId},'Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
  await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${eventTypeId},${hostId})`;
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

describe("createBooking", () => {
  it("creates a booking, booking_hosts row, and a calendar event", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const res = await createBooking(db, new MemorySlotHolder(), resolve, { ...baseInput, eventTypeId }, notify);
    expect(res.hostIds).toEqual([hostId]);
    expect(res.rescheduleToken).toHaveLength(32);
    expect(provider.created).toHaveLength(1);
    const rows = await tdb.sql`SELECT * FROM booking_hosts WHERE booking_id = ${res.id}`;
    expect(rows).toHaveLength(1);
  });

  it("still confirms + emails the invitee when the host calendar write throws (best-effort isolation)", async () => {
    // Provider whose createEvent always throws — simulates a host-calendar outage
    // AFTER the booking row is committed. The booking must NOT be lost: it stays
    // confirmed, the invitee still gets the confirmation email (+ .ics), and
    // externalRefs is empty because no calendar event succeeded.
    class ThrowingProvider extends FakeProvider {
      override async createEvent(): Promise<ExternalRef> {
        throw new Error("graph 503");
      }
    }
    const provider = new ThrowingProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const email = new FakeEmailSender();
    const notify = { email, reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId, start: "2026-06-15T10:00:00.000Z", end: "2026-06-15T10:30:00.000Z" }, notify);
    expect(res.id).toBeTruthy();
    const [row] = await tdb.sql<{ status: string; external_refs: ExternalRef[] }[]>`
      SELECT status, external_refs FROM bookings WHERE id = ${res.id}`;
    expect(row!.status).toBe("confirmed");
    expect(row!.external_refs).toEqual([]); // no calendar event succeeded
    // invitee confirmation email was still sent despite the calendar failure
    expect(email.sent.some((m) => m.to === "g@example.com")).toBe(true);
  });

  it("rejects a second overlapping booking via the DB backstop (concurrency)", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const input = { ...baseInput, eventTypeId, start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T10:30:00.000Z" };
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    // Two DIFFERENT invitees racing for one exclusive slot — the exclusion
    // constraint must reject the loser. (An identical same-invitee re-submit is
    // idempotent instead, covered in booking.capacity.test.ts.)
    const results = await Promise.allSettled([
      createBooking(db, new MemorySlotHolder(), resolve, input, notify),
      createBooking(db, new MemorySlotHolder(), resolve, { ...input, inviteeEmail: "rival@example.com" }, notify),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toBeInstanceOf(SlotTakenError);
  });
});

describe("cancelBooking", () => {
  it("cancels by token, frees the slot, deletes calendar events", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const created = await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput, eventTypeId, start: "2026-06-01T10:30:00.000Z", end: "2026-06-01T11:00:00.000Z",
    }, notify);
    await cancelBooking(db, resolve, created.cancelToken, notify);
    const rows = await tdb.sql`SELECT status FROM bookings WHERE id = ${created.id}`;
    expect((rows[0] as { status: string }).status).toBe("cancelled");
    const bh = await tdb.sql`SELECT * FROM booking_hosts WHERE booking_id = ${created.id}`;
    expect(bh).toHaveLength(0);
  });

  it("rejects an unknown cancel token", async () => {
    const resolve = async () => ({ provider: new FakeProvider(), externalId: "x", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    await expect(cancelBooking(db, resolve, "nope", notify)).rejects.toThrow(/not found/i);
  });

  it("cancels the booking and reminders when calendar deletion fails", async () => {
    const provider = new FakeProvider();
    provider.deleteEvent = async () => {
      throw new Error("calendar delete failed");
    };
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const reminders = new MemoryReminderScheduler();
    const notify = { email: new FakeEmailSender(), reminders, publicBaseUrl: "https://cadence.example.com" };
    const created = await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput,
      eventTypeId,
      inviteeEmail: "cal-fail@example.com",
      start: "2026-08-10T09:00:00.000Z",
      end: "2026-08-10T09:30:00.000Z",
    }, notify);
    expect(reminders.scheduled.some((s) => s.bookingId === created.id)).toBe(true);
    await expect(cancelBooking(db, resolve, created.cancelToken, notify)).resolves.toBeUndefined();
    const rows = await tdb.sql`SELECT status FROM bookings WHERE id = ${created.id}`;
    expect((rows[0] as { status: string }).status).toBe("cancelled");
    expect(reminders.cancelled).toContain(created.id);
    expect(reminders.scheduled.some((s) => s.bookingId === created.id)).toBe(false);
  });

  it("marks an idempotent retry as reused", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const input = {
      ...baseInput,
      eventTypeId,
      inviteeEmail: "reuse@example.com",
      start: "2026-08-31T09:00:00.000Z",
      end: "2026-08-31T09:30:00.000Z",
    };
    const first = await createBooking(db, new MemorySlotHolder(), resolve, input, notify);
    const second = await createBooking(db, new MemorySlotHolder(), resolve, input, notify);
    expect(first.reused).toBeUndefined();
    expect(second).toMatchObject({ id: first.id, reused: true });
  });
});

describe("rescheduleBooking atomicity", () => {
  // Use a dedicated event type + host to avoid slot collisions with other tests in this file.
  let atomicDb: Db;
  let atomicHostId: string;
  let atomicEventTypeId: string;
  const atomicBase = {
    eventTypeId: "",
    start: "2026-06-01T09:00:00.000Z",
    end: "2026-06-01T09:30:00.000Z",
    inviteeName: "AtomicGuest",
    inviteeEmail: "atomic@example.com",
    inviteeTimezone: "UTC",
    now: "2026-05-01T00:00:00.000Z",
  };

  beforeAll(async () => {
    atomicDb = db;
    const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('atomic-oid','atomic-host@example.com','AtomicH','UTC','atomic-host') RETURNING id`;
    atomicHostId = u!.id;
    await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
      VALUES (${atomicHostId},'UTC', ${tdb.sql.json([{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }])}, '[]'::jsonb)`;
    const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
      VALUES ('atomic-intro',${atomicHostId},'AtomicIntro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
    atomicEventTypeId = et!.id;
    await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${atomicEventTypeId},${atomicHostId})`;
  });

  it("keeps the original booking when the new slot is unavailable", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "atomic-host@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const orig = await createBooking(atomicDb, new MemorySlotHolder(), resolve, {
      ...atomicBase, eventTypeId: atomicEventTypeId, start: "2026-06-01T09:00:00.000Z", end: "2026-06-01T09:30:00.000Z",
    }, notify);
    await createBooking(atomicDb, new MemorySlotHolder(), resolve, {
      ...atomicBase, eventTypeId: atomicEventTypeId, start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T10:30:00.000Z", inviteeEmail: "other@x.com",
    }, notify);
    await expect(rescheduleBooking(atomicDb, new MemorySlotHolder(), resolve, orig.rescheduleToken, {
      start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T10:30:00.000Z", now: atomicBase.now,
    }, notify)).rejects.toBeTruthy();
    const still = await tdb.sql`SELECT status FROM bookings WHERE id = ${orig.id}`;
    expect((still[0] as { status: string }).status).toBe("confirmed");
    const bh = await tdb.sql`SELECT * FROM booking_hosts WHERE booking_id = ${orig.id}`;
    expect(bh).toHaveLength(1);
  });

  it("moves the booking when the new slot is free", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "atomic-host@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const orig = await createBooking(atomicDb, new MemorySlotHolder(), resolve, {
      ...atomicBase, eventTypeId: atomicEventTypeId, start: "2026-06-01T10:30:00.000Z", end: "2026-06-01T11:00:00.000Z",
    }, notify);
    const moved = await rescheduleBooking(atomicDb, new MemorySlotHolder(), resolve, orig.rescheduleToken, {
      start: "2026-06-01T09:30:00.000Z", end: "2026-06-01T10:00:00.000Z", now: atomicBase.now,
    }, notify);
    expect(moved.id).not.toBe(orig.id);
    const oldRow = await tdb.sql`SELECT status FROM bookings WHERE id = ${orig.id}`;
    expect((oldRow[0] as { status: string }).status).toBe("cancelled");
  });

  it("cancels the original booking before a hung branding refresh", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "atomic-host@example.com", accessToken: "t" });
    const reminders = new MemoryReminderScheduler();
    const baseNotify = { email: new FakeEmailSender(), reminders, publicBaseUrl: "https://cadence.example.com" };
    const orig = await createBooking(atomicDb, new MemorySlotHolder(), resolve, {
      ...atomicBase,
      eventTypeId: atomicEventTypeId,
      inviteeEmail: "hang-resched@example.com",
      start: "2026-08-17T09:00:00.000Z",
      end: "2026-08-17T09:30:00.000Z",
    }, baseNotify);

    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    let refreshStarted = false;
    const notify = {
      ...baseNotify,
      refreshBrand: () => {
        refreshStarted = true;
        return gate;
      },
    };
    const pending = rescheduleBooking(atomicDb, new MemorySlotHolder(), resolve, orig.rescheduleToken, {
      start: "2026-08-17T09:30:00.000Z",
      end: "2026-08-17T10:00:00.000Z",
      now: atomicBase.now,
    }, notify);

    const deadline = Date.now() + 8_000;
    let status = "confirmed";
    while (Date.now() < deadline) {
      const refreshBeforeQuery = refreshStarted;
      const rows = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${orig.id}`;
      status = rows[0]!.status;
      // A branding wait between create and cancel would start the refresh
      // while the original booking is still confirmed. Compare the flag from
      // before the query so a cancel that commits during the query cannot fail this.
      expect(refreshBeforeQuery && status !== "cancelled").toBe(false);
      if (status === "cancelled") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(status).toBe("cancelled");
    release();
    const moved = await pending;
    expect(moved.id).not.toBe(orig.id);
    const replacement = await tdb.sql`SELECT status FROM bookings WHERE id = ${moved.id}`;
    expect((replacement[0] as { status: string }).status).toBe("confirmed");
  });
});

describe("Teams meeting links", () => {
  let teamsEventTypeId: string;
  beforeAll(async () => {
    const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
      VALUES ('teamscall',${hostId},'Teams Call','ONE_ON_ONE',30,30,'{"type":"teams"}'::jsonb) RETURNING id`;
    teamsEventTypeId = et!.id;
    await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${teamsEventTypeId},${hostId})`;
  });

  it("stores a Teams join URL for a teams event type", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId: teamsEventTypeId, start: "2026-06-29T09:00:00.000Z", end: "2026-06-29T09:30:00.000Z" }, notify);
    const [row] = await tdb.sql<{ meeting_url: string | null }[]>`SELECT meeting_url FROM bookings WHERE id = ${res.id}`;
    expect(row!.meeting_url).toBeTruthy();
  });

  it("leaves meeting_url null for a non-teams event type", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId, start: "2026-06-29T10:00:00.000Z", end: "2026-06-29T10:30:00.000Z" }, notify);
    const [row] = await tdb.sql<{ meeting_url: string | null }[]>`SELECT meeting_url FROM bookings WHERE id = ${res.id}`;
    expect(row!.meeting_url).toBeNull();
  });
});

describe("booking notifications", () => {
  it("sends confirmation to invitee + host and schedules reminders on create", async () => {
    const email = new FakeEmailSender();
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email, reminders, publicBaseUrl: "https://cadence.example.com" };
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId, start: "2026-06-15T09:00:00.000Z", end: "2026-06-15T09:30:00.000Z" }, notify);
    // invitee confirmation + host new-booking
    const recipients = email.sent.map((m) => m.to).sort();
    expect(recipients).toContain("g@example.com"); // invitee (baseInput.inviteeEmail)
    expect(recipients).toContain("h@example.com");      // host email
    // default reminder offset 1440 scheduled (start is far future relative to baseInput.now=2026-05-01)
    expect(reminders.scheduled.some((s) => s.bookingId === res.id && s.offsetMin === 1440)).toBe(true);
  });

  it("does not schedule a reminder whose runAt is in the past", async () => {
    const email = new FakeEmailSender();
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    // now is only 30 min before start -> 1440-min (24h) reminder runAt is in the past -> skipped
    const notify = { email, reminders, publicBaseUrl: "https://cadence.example.com" };
    await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, now: "2026-06-08T09:30:00.000Z", eventTypeId, start: "2026-06-08T10:00:00.000Z", end: "2026-06-08T10:30:00.000Z" }, notify);
    expect(reminders.scheduled.length).toBe(0);
  });

  it("sends cancel emails + cancels reminders on cancel", async () => {
    const email = new FakeEmailSender();
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email, reminders, publicBaseUrl: "https://cadence.example.com" };
    const created = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId, start: "2026-06-08T09:00:00.000Z", end: "2026-06-08T09:30:00.000Z" }, notify);
    email.sent.length = 0;
    await cancelBooking(db, resolve, created.cancelToken, notify);
    expect(reminders.cancelled).toContain(created.id);
    expect(email.sent.length).toBeGreaterThanOrEqual(1); // invitee + host cancel
  });

  it("schedules reminders before a slow branding refresh resolves", async () => {
    const email = new FakeEmailSender();
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const notify = {
      email,
      reminders,
      publicBaseUrl: "https://cadence.example.com",
      refreshBrand: () => gate,
    };
    const pending = createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput,
      eventTypeId,
      inviteeEmail: "brand-slow@example.com",
      start: "2026-07-13T09:00:00.000Z",
      end: "2026-07-13T09:30:00.000Z",
    }, notify);
    const deadline = Date.now() + 2000;
    while (reminders.scheduled.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(reminders.scheduled.length).toBeGreaterThan(0);
    release();
    const res = await pending;
    expect(res.id).toBeTruthy();
    expect(reminders.scheduled.some((s) => s.bookingId === res.id)).toBe(true);

    let cancelRelease!: () => void;
    const cancelGate = new Promise<void>((r) => {
      cancelRelease = r;
    });
    const cancelPending = cancelBooking(db, resolve, res.cancelToken, {
      ...notify,
      refreshBrand: () => cancelGate,
    });
    const cancelDeadline = Date.now() + 2000;
    while (!reminders.cancelled.includes(res.id) && Date.now() < cancelDeadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(reminders.cancelled).toContain(res.id);
    cancelRelease();
    await cancelPending;
  });

  it("returns a committed booking when branding refresh never settles", async () => {
    const email = new FakeEmailSender();
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = {
      email,
      reminders,
      publicBaseUrl: "https://cadence.example.com",
      refreshBrand: () => new Promise<void>(() => {}),
    };
    const started = Date.now();
    const res = await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput,
      eventTypeId,
      inviteeEmail: "brand-hang@example.com",
      start: "2026-07-27T09:00:00.000Z",
      end: "2026-07-27T09:30:00.000Z",
    }, notify);
    expect(res.id).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(reminders.scheduled.some((s) => s.bookingId === res.id)).toBe(true);
  });

  it("sends confirmation mail before a hung branding refresh finishes", async () => {
    const email = new FakeEmailSender();
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    let confirmationSentBeforeRefresh = false;
    const notify = {
      email,
      reminders,
      publicBaseUrl: "https://cadence.example.com",
      refreshBrand: () => {
        confirmationSentBeforeRefresh = email.sent.some(
          (m) => m.to === "confirm-before-brand@example.com",
        );
        return gate;
      },
    };
    const pending = createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput,
      eventTypeId,
      inviteeEmail: "confirm-before-brand@example.com",
      start: "2026-09-07T09:00:00.000Z",
      end: "2026-09-07T09:30:00.000Z",
    }, notify);

    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline && email.sent.length === 0) {
      await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await pending;
    expect(confirmationSentBeforeRefresh).toBe(true);
  });

  it("handles a queue rejection that settles before branding refresh resolves", async () => {
    const email = new FakeEmailSender();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let scheduleStarted = false;
    let cancelStarted = false;
    const reminders = {
      schedule: async () => {
        scheduleStarted = true;
        throw new Error("redis schedule down");
      },
      scheduleWorkflow: async () => {},
      cancelAll: async () => {
        cancelStarted = true;
        throw new Error("redis cancel down");
      },
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const notify = {
        email,
        reminders,
        publicBaseUrl: "https://cadence.example.com",
        refreshBrand: () => gate,
      };
      const pending = createBooking(db, new MemorySlotHolder(), resolve, {
        ...baseInput,
        eventTypeId,
        inviteeEmail: "queue-race@example.com",
        start: "2026-08-03T09:00:00.000Z",
        end: "2026-08-03T09:30:00.000Z",
      }, notify);
      const deadline = Date.now() + 2000;
      while (!scheduleStarted && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(scheduleStarted).toBe(true);
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
      release();
      const res = await pending;
      expect(res.id).toBeTruthy();
      expect(unhandled).toEqual([]);

      let cancelRelease!: () => void;
      const cancelGate = new Promise<void>((r) => {
        cancelRelease = r;
      });
      const cancelPending = cancelBooking(db, resolve, res.cancelToken, {
        ...notify,
        refreshBrand: () => cancelGate,
      });
      const cancelDeadline = Date.now() + 2000;
      while (!cancelStarted && Date.now() < cancelDeadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(cancelStarted).toBe(true);
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
      cancelRelease();
      await cancelPending;
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("still schedules reminders when branding refresh fails", async () => {
    const email = new FakeEmailSender();
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = {
      email,
      reminders,
      publicBaseUrl: "https://cadence.example.com",
      refreshBrand: async () => {
        throw new Error("branding db down");
      },
    };
    await tdb.sql`UPDATE event_types SET workflows = ${tdb.sql.json([
      { id: "wf-brand", offsetMin: -60, recipient: "invitee", subject: "Prep", body: "Soon" },
    ])} WHERE id = ${eventTypeId}`;
    try {
      const res = await createBooking(db, new MemorySlotHolder(), resolve,
        {
          ...baseInput,
          eventTypeId,
          inviteeEmail: "brand-fail@example.com",
          start: "2026-07-06T09:00:00.000Z",
          end: "2026-07-06T09:30:00.000Z",
        }, notify);
      expect(res.id).toBeTruthy();
      expect(reminders.scheduled.some((s) => s.bookingId === res.id)).toBe(true);
      expect(reminders.scheduledWorkflows.some((s) => s.bookingId === res.id && s.stepId === "wf-brand")).toBe(true);
      await cancelBooking(db, resolve, res.cancelToken, notify);
      expect(reminders.cancelled).toContain(res.id);
    } finally {
      await tdb.sql`UPDATE event_types SET workflows = '[]'::jsonb WHERE id = ${eventTypeId}`;
    }
  });

  it("does not fail the booking when the email sender throws (best-effort isolation)", async () => {
    const throwingEmail = { send: async () => { throw new Error("resend down"); } };
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: throwingEmail, reminders, publicBaseUrl: "https://cadence.example.com" };
    // createBooking must still resolve (booking is committed; notifications are best-effort)
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId, start: "2026-06-22T09:00:00.000Z", end: "2026-06-22T09:30:00.000Z" }, notify);
    expect(res.id).toBeTruthy();
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${res.id}`;
    expect(row!.status).toBe("confirmed");
    // cancel must also resolve despite the throwing sender
    await cancelBooking(db, resolve, res.cancelToken, notify);
    const [after] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${res.id}`;
    expect(after!.status).toBe("cancelled");
  });

  it("reschedule sends a single 'rescheduled' email (not a cancel + confirm pair)", async () => {
    const email = new FakeEmailSender();
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email, reminders, publicBaseUrl: "https://cadence.example.com" };
    const created = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...baseInput, eventTypeId, start: "2026-06-22T10:00:00.000Z", end: "2026-06-22T10:30:00.000Z" }, notify);
    email.sent.length = 0;
    await rescheduleBooking(db, new MemorySlotHolder(), resolve, created.rescheduleToken,
      { start: "2026-06-22T10:30:00.000Z", end: "2026-06-22T11:00:00.000Z", now: baseInput.now }, notify);
    // invitee gets exactly one email and it's the reschedule (no separate Cancelled + Confirmed)
    const inviteeMsgs = email.sent.filter((m) => m.to === "g@example.com");
    expect(inviteeMsgs).toHaveLength(1);
    expect(inviteeMsgs[0]!.subject).toMatch(/[Rr]escheduled/);
  });
});

describe("additional attendees (group polls)", () => {
  // Slots on a late-July Monday to avoid colliding with earlier tests in this file.
  it("passes additionalAttendees through to the provider's createEvent", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    const additionalAttendees = [
      { name: "Ann", email: "ann@example.com" },
      { name: "Bob", email: "bob@example.com" },
    ];
    await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput, eventTypeId,
      start: "2026-07-20T09:00:00.000Z", end: "2026-07-20T09:30:00.000Z",
      additionalAttendees,
    }, notify);
    expect(provider.createdInputs).toHaveLength(1);
    expect(provider.createdInputs[0]!.additionalAttendees).toEqual(additionalAttendees);
  });

  it("leaves additionalAttendees undefined when not supplied", async () => {
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput, eventTypeId,
      start: "2026-07-20T09:30:00.000Z", end: "2026-07-20T10:00:00.000Z",
    }, notify);
    expect(provider.createdInputs).toHaveLength(1);
    expect(provider.createdInputs[0]!.additionalAttendees).toBeUndefined();
  });
});

/** FakeProvider that also captures the event body passed to createEvent. */
class BodyCapturingProvider extends FakeProvider {
  bodies: (string | undefined)[] = [];
  override async createEvent(e: CalendarEventInput): Promise<ExternalRef> {
    this.bodies.push(e.body);
    return super.createEvent(e);
  }
}

describe("intake answers", () => {
  // Dedicated event type (same host) with intake questions. Slots are on
  // July Mondays to avoid colliding with earlier tests in this file.
  let qaEventTypeId: string;
  const questions = [
    { id: "q-company", label: "Company name", type: "text", required: true },
    { id: "q-size", label: "Team size", type: "select", required: false, options: ["1-10", "11-50"] },
  ];

  beforeAll(async () => {
    const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location,questions)
      VALUES ('qa-intro',${hostId},'QA Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb,${tdb.sql.json(questions)}) RETURNING id`;
    qaEventTypeId = et!.id;
    await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${qaEventTypeId},${hostId})`;
  });

  function deps() {
    const provider = new BodyCapturingProvider();
    const resolve = async () => ({ provider, externalId: "h@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders: new MemoryReminderScheduler(), publicBaseUrl: "https://cadence.example.com" };
    return { provider, resolve, notify };
  }

  it("rejects a booking missing a required answer", async () => {
    const { resolve, notify } = deps();
    const err = await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput, eventTypeId: qaEventTypeId,
      start: "2026-07-06T09:00:00.000Z", end: "2026-07-06T09:30:00.000Z",
      answers: [{ questionId: "q-company", answer: "   " }],
    }, notify).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidAnswersError);
    expect((err as InvalidAnswersError).issues).toContainEqual({ questionId: "q-company", reason: "required" });
    // nothing written
    const rows = await tdb.sql`SELECT b.* FROM bookings b WHERE b.event_type_id = ${qaEventTypeId}`;
    expect(rows).toHaveLength(0);
  });

  it("rejects a select answer that is not one of the options", async () => {
    const { resolve, notify } = deps();
    const err = await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput, eventTypeId: qaEventTypeId,
      start: "2026-07-06T09:00:00.000Z", end: "2026-07-06T09:30:00.000Z",
      answers: [{ questionId: "q-company", answer: "Acme" }, { questionId: "q-size", answer: "9000" }],
    }, notify).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidAnswersError);
    expect((err as InvalidAnswersError).issues).toContainEqual({ questionId: "q-size", reason: "not_an_option" });
  });

  it("persists answers (label snapshot) and injects the Q&A block into the calendar event body", async () => {
    const { provider, resolve, notify } = deps();
    const res = await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput, eventTypeId: qaEventTypeId,
      start: "2026-07-06T09:00:00.000Z", end: "2026-07-06T09:30:00.000Z",
      notes: "looking forward",
      answers: [
        { questionId: "q-company", answer: "Acme" },
        { questionId: "q-size", answer: "11-50" },
        { questionId: "q-unknown", answer: "ignored" },
      ],
    }, notify);
    const rows = await tdb.sql<{ question: string; answer: string }[]>`
      SELECT question, answer FROM booking_answers WHERE booking_id = ${res.id} ORDER BY question`;
    expect(rows.map((r) => ({ question: r.question, answer: r.answer }))).toEqual([
      { question: "Company name", answer: "Acme" },
      { question: "Team size", answer: "11-50" },
    ]);
    expect(provider.bodies).toHaveLength(1);
    expect(provider.bodies[0]).toBe("looking forward\n\n---\nCompany name\nAcme\n\nTeam size\n11-50");
  });

  it("carries answers forward on reschedule", async () => {
    const { resolve, notify } = deps();
    const orig = await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput, eventTypeId: qaEventTypeId,
      start: "2026-07-06T10:00:00.000Z", end: "2026-07-06T10:30:00.000Z",
      answers: [{ questionId: "q-company", answer: "Acme" }],
    }, notify);
    const moved = await rescheduleBooking(db, new MemorySlotHolder(), resolve, orig.rescheduleToken, {
      start: "2026-07-13T09:00:00.000Z", end: "2026-07-13T09:30:00.000Z", now: baseInput.now,
    }, notify);
    const rows = await tdb.sql<{ question: string; answer: string }[]>`
      SELECT question, answer FROM booking_answers WHERE booking_id = ${moved.id}`;
    expect(rows.map((r) => ({ question: r.question, answer: r.answer }))).toEqual([
      { question: "Company name", answer: "Acme" },
    ]);
  });

  it("writes no booking_answers rows when the event type has no questions", async () => {
    const { provider, resolve, notify } = deps();
    const res = await createBooking(db, new MemorySlotHolder(), resolve, {
      ...baseInput, eventTypeId,
      start: "2026-07-13T10:00:00.000Z", end: "2026-07-13T10:30:00.000Z",
      notes: "plain",
    }, notify);
    const rows = await tdb.sql`SELECT * FROM booking_answers WHERE booking_id = ${res.id}`;
    expect(rows).toHaveLength(0);
    expect(provider.bodies[0]).toBe("plain");
  });
});

describe("workflow scheduling", () => {
  // Dedicated host + event type so slots never collide with other tests in this file.
  let wfHostId: string;
  let wfEventTypeId: string;
  const workflows = [
    { id: "wf-prep", offsetMin: -1440, recipient: "invitee", subject: "Prep", body: "Get ready {{inviteeName}}" },
    { id: "wf-thanks", offsetMin: 120, recipient: "invitee", subject: "Thanks", body: "Thanks!" },
  ];
  const wfBase = {
    eventTypeId: "",
    start: "2026-06-01T09:00:00.000Z",
    end: "2026-06-01T09:30:00.000Z",
    inviteeName: "WfGuest",
    inviteeEmail: "wf@example.com",
    inviteeTimezone: "UTC",
    now: "2026-05-01T00:00:00.000Z",
  };

  beforeAll(async () => {
    const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('wf-oid','wf-host@example.com','WfH','UTC','wf-host') RETURNING id`;
    wfHostId = u!.id;
    await tdb.sql`INSERT INTO availability_schedules (user_id,timezone,weekly,overrides)
      VALUES (${wfHostId},'UTC', ${tdb.sql.json([{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }])}, '[]'::jsonb)`;
    const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location,workflows)
      VALUES ('wf-intro',${wfHostId},'WfIntro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb,${tdb.sql.json(workflows)}) RETURNING id`;
    wfEventTypeId = et!.id;
    await tdb.sql`INSERT INTO event_type_hosts (event_type_id,user_id) VALUES (${wfEventTypeId},${wfHostId})`;
  });

  it("schedules each workflow step at start + offsetMin (before and after offsets)", async () => {
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "wf-host@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders, publicBaseUrl: "https://cadence.example.com" };
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...wfBase, eventTypeId: wfEventTypeId }, notify);
    expect(reminders.scheduledWorkflows).toContainEqual({
      bookingId: res.id, stepId: "wf-prep", runAt: "2026-05-31T09:00:00.000Z",   // start - 1440 min
    });
    expect(reminders.scheduledWorkflows).toContainEqual({
      bookingId: res.id, stepId: "wf-thanks", runAt: "2026-06-01T11:00:00.000Z", // start + 120 min
    });
  });

  it("skips workflow steps whose runAt is already in the past", async () => {
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "wf-host@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders, publicBaseUrl: "https://cadence.example.com" };
    // now is 30 min before start -> the -1440 step is past-due, the +120 step is not
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...wfBase, eventTypeId: wfEventTypeId, now: "2026-06-01T09:30:00.000Z", start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T10:30:00.000Z" }, notify);
    const stepIds = reminders.scheduledWorkflows.filter((s) => s.bookingId === res.id).map((s) => s.stepId);
    expect(stepIds).toEqual(["wf-thanks"]);
  });

  it("cancel removes the booking's scheduled workflow jobs (booking:<id> prefix)", async () => {
    const reminders = new MemoryReminderScheduler();
    const provider = new FakeProvider();
    const resolve = async () => ({ provider, externalId: "wf-host@example.com", accessToken: "t" });
    const notify = { email: new FakeEmailSender(), reminders, publicBaseUrl: "https://cadence.example.com" };
    const res = await createBooking(db, new MemorySlotHolder(), resolve,
      { ...wfBase, eventTypeId: wfEventTypeId, start: "2026-06-01T10:30:00.000Z", end: "2026-06-01T11:00:00.000Z" }, notify);
    expect(reminders.scheduledWorkflows.some((s) => s.bookingId === res.id)).toBe(true);
    await cancelBooking(db, resolve, res.cancelToken, notify);
    expect(reminders.cancelled).toContain(res.id);
    expect(reminders.scheduledWorkflows.some((s) => s.bookingId === res.id)).toBe(false);
  });
});
