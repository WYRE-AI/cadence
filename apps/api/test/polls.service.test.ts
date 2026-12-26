import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { NotFoundError, SlotTakenError, type CreateBookingInput, type BookingResult } from "../src/services/booking.js";
import {
  createPoll, listPolls, getPollAdmin, getPublicPoll, castBallot, finalizePoll, cancelPoll,
  PollClosedError, InvalidBallotError, NoYesVotesError,
} from "../src/services/polls.js";

let tdb: TestDb;
let db: Db;
let hostId: string;
let otherUserId: string;
let eventTypeId: string;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('s','h@example.com','H','UTC','h') RETURNING id`;
  hostId = u!.id;
  const [o] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('s2','other@example.com','O','UTC','other') RETURNING id`;
  otherUserId = o!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${hostId},'Intro','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

const twoOptions = [
  { start: "2026-07-06T09:00:00.000Z", end: "2026-07-06T09:30:00.000Z" },
  { start: "2026-07-07T09:00:00.000Z", end: "2026-07-07T09:30:00.000Z" },
];

function newPoll(title = "Team sync") {
  return createPoll(db, hostId, { eventTypeId, title, options: twoOptions });
}

/** A real bookings row so polls.booking_id's FK is satisfiable by the fake createBookingFn. */
async function insertBookingRow(
  start = "2026-07-06T09:00:00Z",
  end = "2026-07-06T09:30:00Z",
): Promise<string> {
  const [b] = await tdb.sql<{ id: string }[]>`
    INSERT INTO bookings (event_type_id,start_utc,end_utc,invitee_name,invitee_email,invitee_timezone,host_ids,reschedule_token,cancel_token)
    VALUES (${eventTypeId},${start},${end},'V','v@example.com','UTC','[]'::jsonb,${randomUUID()},${randomUUID()})
    RETURNING id`;
  return b!.id;
}

function bookingResult(id: string): BookingResult {
  return { id, rescheduleToken: "r".repeat(32), cancelToken: "c".repeat(32), hostIds: [hostId] };
}

describe("createPoll", () => {
  it("creates a poll with its options in one transaction and defaults to open", async () => {
    const poll = await newPoll("Quarterly planning");
    expect(poll.title).toBe("Quarterly planning");
    expect(poll.status).toBe("open");
    expect(poll.options).toHaveLength(2);
    expect(poll.options.map((o) => o.start)).toEqual([twoOptions[0]!.start, twoOptions[1]!.start]);
    const rows = await tdb.sql`SELECT * FROM poll_options WHERE poll_id = ${poll.id}`;
    expect(rows).toHaveLength(2);
  });

  it("throws NotFoundError for an event type owned by someone else", async () => {
    await expect(createPoll(db, otherUserId, { eventTypeId, title: "Steal", options: twoOptions }))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws NotFoundError for an unknown event type", async () => {
    await expect(createPoll(db, hostId, { eventTypeId: randomUUID(), title: "Ghost", options: twoOptions }))
      .rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("castBallot", () => {
  it("replaces the voter's prior ballot on revote without touching other voters", async () => {
    const poll = await newPoll();
    const [o1, o2] = poll.options;
    await castBallot(db, poll.id, {
      voterName: "Bob", voterEmail: "bob@example.com",
      votes: [{ optionId: o1!.id, response: "yes" }],
    });
    await castBallot(db, poll.id, {
      voterName: "Ada", voterEmail: "ada@example.com",
      votes: [{ optionId: o1!.id, response: "yes" }, { optionId: o2!.id, response: "no" }],
    });
    // revote: only one option this time, new display name
    await castBallot(db, poll.id, {
      voterName: "Ada B", voterEmail: "ada@example.com",
      votes: [{ optionId: o1!.id, response: "maybe" }],
    });
    const ada = await tdb.sql<{ option_id: string; voter_name: string; response: string }[]>`
      SELECT option_id, voter_name, response FROM poll_votes WHERE poll_id = ${poll.id} AND voter_email = 'ada@example.com'`;
    expect(ada).toHaveLength(1);
    expect(ada[0]).toMatchObject({ option_id: o1!.id, voter_name: "Ada B", response: "maybe" });
    const bob = await tdb.sql`SELECT * FROM poll_votes WHERE poll_id = ${poll.id} AND voter_email = 'bob@example.com'`;
    expect(bob).toHaveLength(1);
  });

  it("rejects a ballot on a non-open poll with PollClosedError", async () => {
    const poll = await newPoll();
    await tdb.sql`UPDATE polls SET status = 'cancelled' WHERE id = ${poll.id}`;
    await expect(castBallot(db, poll.id, {
      voterName: "Ada", voterEmail: "ada@example.com",
      votes: [{ optionId: poll.options[0]!.id, response: "yes" }],
    })).rejects.toBeInstanceOf(PollClosedError);
  });

  it("rejects a ballot for an unknown poll with NotFoundError", async () => {
    await expect(castBallot(db, randomUUID(), {
      voterName: "Ada", voterEmail: "ada@example.com",
      votes: [{ optionId: randomUUID(), response: "yes" }],
    })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects optionIds that belong to another poll with InvalidBallotError and writes nothing", async () => {
    const pollA = await newPoll("Poll A");
    const pollB = await newPoll("Poll B");
    await expect(castBallot(db, pollA.id, {
      voterName: "Eve", voterEmail: "eve@example.com",
      votes: [{ optionId: pollA.options[0]!.id, response: "yes" }, { optionId: pollB.options[0]!.id, response: "yes" }],
    })).rejects.toBeInstanceOf(InvalidBallotError);
    const rows = await tdb.sql`SELECT * FROM poll_votes WHERE voter_email = 'eve@example.com'`;
    expect(rows).toHaveLength(0);
  });
});

describe("finalizePoll", () => {
  it("books for the first yes-voter (by createdAt) with the rest as additionalAttendees", async () => {
    const poll = await newPoll("Launch retro");
    const opt = poll.options[0]!;
    // explicit distinct created_at values make the "first yes-voter" deterministic
    await tdb.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response,created_at) VALUES
      (${poll.id},${opt.id},'Second','second@example.com','yes','2026-06-01T00:00:02Z'),
      (${poll.id},${opt.id},'First','first@example.com','yes','2026-06-01T00:00:01Z'),
      (${poll.id},${opt.id},'Third','third@example.com','yes','2026-06-01T00:00:03Z'),
      (${poll.id},${opt.id},'Nay','nay@example.com','no','2026-06-01T00:00:00Z'),
      (${poll.id},${opt.id},'Mabel','mabel@example.com','maybe','2026-06-01T00:00:00.5Z')`;
    const bookingId = await insertBookingRow();
    const captured: CreateBookingInput[] = [];
    const createBookingFn = async (input: CreateBookingInput) => { captured.push(input); return bookingResult(bookingId); };

    const updated = await finalizePoll(db, createBookingFn, hostId, poll.id, opt.id, "2026-06-10T00:00:00.000Z");

    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      eventTypeId,
      start: opt.start,
      end: opt.end,
      inviteeName: "First",
      inviteeEmail: "first@example.com",
      inviteeTimezone: "UTC",
      notes: "Scheduled via group poll: Launch retro",
      additionalAttendees: [
        { name: "Second", email: "second@example.com" },
        { name: "Third", email: "third@example.com" },
      ],
      now: "2026-06-10T00:00:00.000Z",
    });
    expect(updated.status).toBe("finalized");
    expect(updated.winningOptionId).toBe(opt.id);
    expect(updated.bookingId).toBe(bookingId);
    const [row] = await tdb.sql<{ status: string; winning_option_id: string | null; booking_id: string | null }[]>`
      SELECT status, winning_option_id, booking_id FROM polls WHERE id = ${poll.id}`;
    expect(row).toMatchObject({ status: "finalized", winning_option_id: opt.id, booking_id: bookingId });
  });

  it("throws NoYesVotesError (and never books) when the option has no yes votes", async () => {
    const poll = await newPoll();
    const opt = poll.options[0]!;
    await tdb.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response) VALUES
      (${poll.id},${opt.id},'Nay','nay2@example.com','no'),
      (${poll.id},${opt.id},'Mabel','mabel2@example.com','maybe')`;
    const createBookingFn = async () => { throw new Error("must not be called"); };
    await expect(finalizePoll(db, createBookingFn, hostId, poll.id, opt.id, "2026-06-10T00:00:00.000Z"))
      .rejects.toBeInstanceOf(NoYesVotesError);
    const [row] = await tdb.sql<{ status: string }[]>`SELECT status FROM polls WHERE id = ${poll.id}`;
    expect(row!.status).toBe("open");
  });

  it("propagates SlotTakenError and leaves the poll open", async () => {
    const poll = await newPoll();
    const opt = poll.options[0]!;
    await tdb.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
      VALUES (${poll.id},${opt.id},'Yay','yay@example.com','yes')`;
    const createBookingFn = async () => { throw new SlotTakenError(); };
    await expect(finalizePoll(db, createBookingFn, hostId, poll.id, opt.id, "2026-06-10T00:00:00.000Z"))
      .rejects.toBeInstanceOf(SlotTakenError);
    const [row] = await tdb.sql<{ status: string; winning_option_id: string | null; booking_id: string | null }[]>`
      SELECT status, winning_option_id, booking_id FROM polls WHERE id = ${poll.id}`;
    expect(row).toMatchObject({ status: "open", winning_option_id: null, booking_id: null });
  });

  it("throws NotFoundError for a poll owned by someone else", async () => {
    const poll = await newPoll();
    const createBookingFn = async () => { throw new Error("must not be called"); };
    await expect(finalizePoll(db, createBookingFn, otherUserId, poll.id, poll.options[0]!.id, "2026-06-10T00:00:00.000Z"))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws NotFoundError for an option that belongs to another poll", async () => {
    const pollA = await newPoll("A");
    const pollB = await newPoll("B");
    const createBookingFn = async () => { throw new Error("must not be called"); };
    await expect(finalizePoll(db, createBookingFn, hostId, pollA.id, pollB.options[0]!.id, "2026-06-10T00:00:00.000Z"))
      .rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws PollClosedError for a poll that is no longer open", async () => {
    const poll = await newPoll();
    await tdb.sql`UPDATE polls SET status = 'cancelled' WHERE id = ${poll.id}`;
    const createBookingFn = async () => { throw new Error("must not be called"); };
    await expect(finalizePoll(db, createBookingFn, hostId, poll.id, poll.options[0]!.id, "2026-06-10T00:00:00.000Z"))
      .rejects.toBeInstanceOf(PollClosedError);
  });

  it("cancels the committed booking when the poll closes before finalize attaches it", async () => {
    const poll = await newPoll();
    const opt = poll.options[0]!;
    await tdb.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
      VALUES (${poll.id},${opt.id},'Yay','yay-cancel@example.com','yes')`;
    const bookingId = await insertBookingRow("2026-07-08T09:00:00Z", "2026-07-08T09:30:00Z");
    const cancelToken = "c".repeat(32);
    const cancelled: string[] = [];
    const createBookingFn = async () => {
      await cancelPoll(db, hostId, poll.id);
      return { ...bookingResult(bookingId), cancelToken };
    };
    await expect(
      finalizePoll(
        db,
        createBookingFn,
        hostId,
        poll.id,
        opt.id,
        "2026-06-10T00:00:00.000Z",
        async (token) => {
          cancelled.push(token);
        },
      ),
    ).rejects.toBeInstanceOf(PollClosedError);
    expect(cancelled).toEqual([cancelToken]);
    const [row] = await tdb.sql<{ status: string; booking_id: string | null }[]>`
      SELECT status, booking_id FROM polls WHERE id = ${poll.id}`;
    expect(row).toMatchObject({ status: "cancelled", booking_id: null });
  });

  it("does not cancel a reused booking when the poll closes before attach", async () => {
    const poll = await newPoll();
    const opt = poll.options[0]!;
    await tdb.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
      VALUES (${poll.id},${opt.id},'Yay','yay-reuse@example.com','yes')`;
    const bookingId = await insertBookingRow("2026-07-09T09:00:00Z", "2026-07-09T09:30:00Z");
    const cancelled: string[] = [];
    const createBookingFn = async () => {
      await cancelPoll(db, hostId, poll.id);
      return { ...bookingResult(bookingId), reused: true };
    };
    await expect(
      finalizePoll(
        db,
        createBookingFn,
        hostId,
        poll.id,
        opt.id,
        "2026-06-10T00:00:00.000Z",
        async (token) => {
          cancelled.push(token);
        },
      ),
    ).rejects.toBeInstanceOf(PollClosedError);
    expect(cancelled).toEqual([]);
    const [booking] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${bookingId}`;
    expect(booking?.status).toBe("confirmed");
  });

  it("does not cancel a booking another finalizer already attached", async () => {
    const poll = await newPoll();
    const opt = poll.options[0]!;
    await tdb.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
      VALUES (${poll.id},${opt.id},'Yay','yay-winner@example.com','yes')`;
    const bookingId = await insertBookingRow("2026-07-10T09:00:00Z", "2026-07-10T09:30:00Z");
    const cancelled: string[] = [];
    const createBookingFn = async () => {
      await tdb.sql`
        UPDATE polls
        SET status = 'finalized', winning_option_id = ${opt.id}, booking_id = ${bookingId}
        WHERE id = ${poll.id}`;
      return bookingResult(bookingId);
    };
    await expect(
      finalizePoll(
        db,
        createBookingFn,
        hostId,
        poll.id,
        opt.id,
        "2026-06-10T00:00:00.000Z",
        async (token) => {
          cancelled.push(token);
        },
      ),
    ).rejects.toBeInstanceOf(PollClosedError);
    expect(cancelled).toEqual([]);
    const [row] = await tdb.sql<{ status: string; booking_id: string | null }[]>`
      SELECT status, booking_id FROM polls WHERE id = ${poll.id}`;
    expect(row).toMatchObject({ status: "finalized", booking_id: bookingId });
  });

  it("does not cancel a booking another poll already attached", async () => {
    const poll = await newPoll("Loser");
    const other = await newPoll("Winner");
    const opt = poll.options[0]!;
    await tdb.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
      VALUES (${poll.id},${opt.id},'Yay','yay-other-poll@example.com','yes')`;
    const bookingId = await insertBookingRow("2026-07-11T09:00:00Z", "2026-07-11T09:30:00Z");
    const cancelled: string[] = [];
    const createBookingFn = async () => {
      await cancelPoll(db, hostId, poll.id);
      await tdb.sql`
        UPDATE polls
        SET status = 'finalized', winning_option_id = ${other.options[0]!.id}, booking_id = ${bookingId}
        WHERE id = ${other.id}`;
      return bookingResult(bookingId);
    };
    await expect(
      finalizePoll(
        db,
        createBookingFn,
        hostId,
        poll.id,
        opt.id,
        "2026-06-10T00:00:00.000Z",
        async (token) => {
          cancelled.push(token);
        },
      ),
    ).rejects.toBeInstanceOf(PollClosedError);
    expect(cancelled).toEqual([]);
    const [booking] = await tdb.sql<{ status: string }[]>`SELECT status FROM bookings WHERE id = ${bookingId}`;
    expect(booking?.status).toBe("confirmed");
    const [winner] = await tdb.sql<{ booking_id: string | null }[]>`
      SELECT booking_id FROM polls WHERE id = ${other.id}`;
    expect(winner?.booking_id).toBe(bookingId);
  });
});

describe("cancelPoll", () => {
  it("cancels an open poll", async () => {
    const poll = await newPoll();
    const cancelled = await cancelPoll(db, hostId, poll.id);
    expect(cancelled.status).toBe("cancelled");
  });

  it("rejects cancelling a poll that is not open", async () => {
    const poll = await newPoll();
    await cancelPoll(db, hostId, poll.id);
    await expect(cancelPoll(db, hostId, poll.id)).rejects.toBeInstanceOf(PollClosedError);
  });

  it("throws NotFoundError for a poll owned by someone else", async () => {
    const poll = await newPoll();
    await expect(cancelPoll(db, otherUserId, poll.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("listPolls / getPollAdmin / getPublicPoll", () => {
  it("lists the user's polls with option + distinct-voter counts, newest first", async () => {
    const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('s3','lister@example.com','L','UTC','lister') RETURNING id`;
    const listerId = u!.id;
    const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
      VALUES ('lister-et',${listerId},'Lister','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb) RETURNING id`;
    const first = await createPoll(db, listerId, { eventTypeId: et!.id, title: "Older", options: twoOptions });
    await tdb.sql`UPDATE polls SET created_at = '2026-01-01T00:00:00Z' WHERE id = ${first.id}`;
    const second = await createPoll(db, listerId, { eventTypeId: et!.id, title: "Newer", options: twoOptions });
    // one voter ballots across both options; a second voter on one — distinct voters = 2
    await castBallot(db, second.id, {
      voterName: "Ada", voterEmail: "ada-list@example.com",
      votes: second.options.map((o) => ({ optionId: o.id, response: "yes" as const })),
    });
    await castBallot(db, second.id, {
      voterName: "Bob", voterEmail: "bob-list@example.com",
      votes: [{ optionId: second.options[0]!.id, response: "maybe" as const }],
    });
    const polls = await listPolls(db, listerId);
    expect(polls.map((p) => p.title)).toEqual(["Newer", "Older"]);
    expect(polls[0]).toMatchObject({ optionCount: 2, voterCount: 2, status: "open" });
    expect(polls[1]).toMatchObject({ optionCount: 2, voterCount: 0 });
  });

  it("getPollAdmin returns per-option votes including emails for the owner, null for others", async () => {
    const poll = await newPoll("Admin view");
    const opt = poll.options[0]!;
    await castBallot(db, poll.id, {
      voterName: "Ada", voterEmail: "ada-admin@example.com",
      votes: [{ optionId: opt.id, response: "yes" }],
    });
    const detail = await getPollAdmin(db, hostId, poll.id);
    expect(detail).not.toBeNull();
    const option = detail!.options.find((o) => o.id === opt.id);
    expect(option!.votes).toEqual([{ name: "Ada", email: "ada-admin@example.com", response: "yes" }]);
    expect(await getPollAdmin(db, otherUserId, poll.id)).toBeNull();
  });

  it("getPublicPoll returns the allowlisted shape without voter emails", async () => {
    const poll = await newPoll("Public view");
    const opt = poll.options[0]!;
    await castBallot(db, poll.id, {
      voterName: "Ada", voterEmail: "ada-public@example.com",
      votes: [{ optionId: opt.id, response: "maybe" }],
    });
    const pub = await getPublicPoll(db, poll.id);
    expect(pub).toMatchObject({
      id: poll.id,
      title: "Public view",
      status: "open",
      eventType: { title: "Intro", durationMinutes: 30, location: { type: "phone" } },
      winningOptionId: null,
    });
    const option = pub!.options.find((o) => o.id === opt.id);
    expect(option!.votes).toEqual([{ name: "Ada", response: "maybe" }]);
    expect(JSON.stringify(pub)).not.toContain("ada-public@example.com");
    expect(await getPublicPoll(db, randomUUID())).toBeNull();
  });
});
