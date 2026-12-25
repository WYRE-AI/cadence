import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { setBookingOutcome, InvalidStateError, NotPastError } from "../src/services/outcomes.js";
import { NotFoundError } from "../src/services/booking.js";

let tdb: TestDb;
let db: Db;
let ownerId: string;
let otherId: string;
let eventTypeId: string;

const NOW = new Date("2026-06-15T00:00:00.000Z");
const PAST_START = "2026-06-01T09:00:00.000Z";
const PAST_END = "2026-06-01T09:30:00.000Z";
const FUTURE_START = "2026-07-01T09:00:00.000Z";
const FUTURE_END = "2026-07-01T09:30:00.000Z";

let tokenSeq = 0;

/** Insert a confirmed (or given-status) booking owned by `eventTypeId` and return its id. */
async function insertBooking(opts: {
  start?: string;
  end?: string;
  status?: string;
  eventTypeId?: string;
} = {}): Promise<string> {
  const start = opts.start ?? PAST_START;
  const end = opts.end ?? PAST_END;
  const status = opts.status ?? "confirmed";
  const et = opts.eventTypeId ?? eventTypeId;
  const t = `tok-${tokenSeq++}`;
  const [row] = await tdb.sql<{ id: string }[]>`
    INSERT INTO bookings
      (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token)
    VALUES
      (${et}, ${start}, ${end}, ${status}, 'Guest', 'g@example.com', 'UTC', '[]'::jsonb, ${`r-${t}`}, ${`c-${t}`})
    RETURNING id`;
  return row!.id;
}

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [owner] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('owner-oid','owner@example.com','Owner','UTC','owner') RETURNING id`;
  ownerId = owner!.id;
  const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('other-oid','other@example.com','Other','UTC','other') RETURNING id`;
  otherId = other!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${ownerId},'Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
}, 120_000);

afterAll(async () => { await tdb?.stop(); });

describe("setBookingOutcome", () => {
  it("marks a past confirmed booking with the given outcome", async () => {
    const id = await insertBooking();
    await setBookingOutcome(db, ownerId, id, "no_show", NOW);
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${id}`;
    expect(row!.status).toBe("no_show");
  });

  it("marks a past confirmed booking completed", async () => {
    const id = await insertBooking();
    await setBookingOutcome(db, ownerId, id, "completed", NOW);
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${id}`;
    expect(row!.status).toBe("completed");
  });

  it("rejects a booking the caller does not own with NotFoundError", async () => {
    const id = await insertBooking();
    await expect(setBookingOutcome(db, otherId, id, "completed", NOW)).rejects.toBeInstanceOf(NotFoundError);
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${id}`;
    expect(row!.status).toBe("confirmed"); // untouched
  });

  it("rejects an unknown booking id with NotFoundError", async () => {
    await expect(
      setBookingOutcome(db, ownerId, "00000000-0000-0000-0000-000000000000", "completed", NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects a future booking with NotPastError", async () => {
    const id = await insertBooking({ start: FUTURE_START, end: FUTURE_END });
    await expect(setBookingOutcome(db, ownerId, id, "no_show", NOW)).rejects.toBeInstanceOf(NotPastError);
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${id}`;
    expect(row!.status).toBe("confirmed");
  });

  it("rejects an already-cancelled booking with InvalidStateError", async () => {
    const id = await insertBooking({ status: "cancelled" });
    await expect(setBookingOutcome(db, ownerId, id, "completed", NOW)).rejects.toBeInstanceOf(InvalidStateError);
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${id}`;
    expect(row!.status).toBe("cancelled");
  });

  it("rejects re-marking an already-completed booking with InvalidStateError", async () => {
    const id = await insertBooking({ status: "completed" });
    await expect(setBookingOutcome(db, ownerId, id, "no_show", NOW)).rejects.toBeInstanceOf(InvalidStateError);
  });
});
