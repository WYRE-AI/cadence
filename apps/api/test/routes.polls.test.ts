import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/auth/session.js";
import { getPublicPoll, castBallot } from "../src/services/polls.js";
import { SlotTakenError, type CreateBookingInput, type BookingResult } from "../src/services/booking.js";

let tdb: TestDb;
let db: Db;
let userId: string;
let eventTypeId: string;
const secret = "s".repeat(48);

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('o1','h@example.com','H','UTC','h') RETURNING id`;
  userId = u!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('intro',${userId},'Intro','ONE_ON_ONE',30,30,'{"type":"phone","value":"+15555550123"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

type CreateBookingFn = (input: CreateBookingInput) => Promise<BookingResult>;
const unusedCreateBooking: CreateBookingFn = async () => { throw new Error("createBooking unused in this test"); };

function appWith(createBooking: CreateBookingFn = unusedCreateBooking) {
  return buildApp({
    config: loadConfig({}),
    deps: {
      getAvailability: async () => { throw new Error("unused in this test"); },
      createBooking: async () => { throw new Error("unused in this test"); },
      rescheduleBooking: async () => { throw new Error("unused in this test"); },
      cancelBooking: async () => { throw new Error("unused in this test"); },
      getPublicEventType: async () => null,
      getPublicEventTypeBySlug: async () => null,
      recordPageView: async () => false,
      getPublicPoll: (id) => getPublicPoll(db, id),
      castBallot: (pollId, ballot) => castBallot(db, pollId, ballot),
    },
    adminDeps: { db, sessionSecret: secret, createBooking },
  });
}

async function sessionCookie(uid = userId) {
  return `cadence_session=${await signSession({ userId: uid }, secret)}`;
}

const pollBody = (title = "Team sync") => ({
  eventTypeId,
  title,
  options: [
    { start: "2026-07-06T09:00:00.000Z", end: "2026-07-06T09:30:00.000Z" },
    { start: "2026-07-07T09:00:00.000Z", end: "2026-07-07T09:30:00.000Z" },
  ],
});

interface PollResponse { id: string; options: { id: string }[] }

async function makePoll(a: FastifyInstance, cookie: string, title?: string): Promise<PollResponse> {
  const res = await a.inject({ method: "POST", url: "/v1/admin/polls", headers: { cookie }, payload: pollBody(title) });
  expect(res.statusCode).toBe(201);
  return res.json() as PollResponse;
}

async function vote(a: FastifyInstance, pollId: string, name: string, email: string, votes: { optionId: string; response: string }[]) {
  return a.inject({ method: "POST", url: `/v1/polls/${pollId}/votes`, payload: { voterName: name, voterEmail: email, votes } });
}

/** A real bookings row so polls.booking_id's FK is satisfiable by the fake createBooking. */
async function insertBookingRow(): Promise<string> {
  const [b] = await tdb.sql<{ id: string }[]>`
    INSERT INTO bookings (event_type_id,start_utc,end_utc,invitee_name,invitee_email,invitee_timezone,host_ids,reschedule_token,cancel_token)
    VALUES (${eventTypeId},'2026-07-06T09:00:00Z','2026-07-06T09:30:00Z','V','v@example.com','UTC','[]'::jsonb,${randomUUID()},${randomUUID()})
    RETURNING id`;
  return b!.id;
}

describe("admin poll routes require auth", () => {
  it("401s on every admin poll endpoint without a session", async () => {
    const a = await appWith();
    const someId = randomUUID();
    const attempts = [
      a.inject({ method: "GET", url: "/v1/admin/polls" }),
      a.inject({ method: "POST", url: "/v1/admin/polls", payload: pollBody() }),
      a.inject({ method: "GET", url: `/v1/admin/polls/${someId}` }),
      a.inject({ method: "POST", url: `/v1/admin/polls/${someId}/finalize`, payload: { optionId: someId } }),
      a.inject({ method: "POST", url: `/v1/admin/polls/${someId}/cancel` }),
    ];
    for (const res of await Promise.all(attempts)) expect(res.statusCode).toBe(401);
    await a.close();
  });
});

describe("poll lifecycle over HTTP", () => {
  it("creates, votes, lists with counts, and shows admin detail incl. emails", async () => {
    const a = await appWith();
    const cookie = await sessionCookie();
    const poll = await makePoll(a, cookie, "Lifecycle");
    expect(poll.options).toHaveLength(2);

    const v1 = await vote(a, poll.id, "Ada", "ada@example.com", [
      { optionId: poll.options[0]!.id, response: "yes" },
      { optionId: poll.options[1]!.id, response: "no" },
    ]);
    expect(v1.statusCode).toBe(201);
    const v2 = await vote(a, poll.id, "Bob", "bob@example.com", [
      { optionId: poll.options[0]!.id, response: "maybe" },
    ]);
    expect(v2.statusCode).toBe(201);

    const list = await a.inject({ method: "GET", url: "/v1/admin/polls", headers: { cookie } });
    expect(list.statusCode).toBe(200);
    const listed = (list.json().polls as { id: string; optionCount: number; voterCount: number }[]).find((p) => p.id === poll.id);
    expect(listed).toMatchObject({ optionCount: 2, voterCount: 2 });

    const detail = await a.inject({ method: "GET", url: `/v1/admin/polls/${poll.id}`, headers: { cookie } });
    expect(detail.statusCode).toBe(200);
    const opt0 = (detail.json().options as { id: string; votes: { name: string; email: string; response: string }[] }[])
      .find((o) => o.id === poll.options[0]!.id);
    expect(opt0!.votes).toContainEqual({ name: "Ada", email: "ada@example.com", response: "yes" });
    expect(opt0!.votes).toContainEqual({ name: "Bob", email: "bob@example.com", response: "maybe" });
    await a.close();
  });

  it("404s admin detail for a poll the user does not own", async () => {
    const a = await appWith();
    const poll = await makePoll(a, await sessionCookie(), "Mine");
    const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('o2','other@example.com','O','UTC','other') RETURNING id`;
    const res = await a.inject({ method: "GET", url: `/v1/admin/polls/${poll.id}`, headers: { cookie: await sessionCookie(other!.id) } });
    expect(res.statusCode).toBe(404);
    await a.close();
  });
});

describe("GET /v1/polls/:id (public)", () => {
  it("returns the public shape and NEVER leaks voter emails or host internals", async () => {
    const a = await appWith();
    const poll = await makePoll(a, await sessionCookie(), "Leak check");
    await vote(a, poll.id, "Ada", "ada-secret@example.com", [{ optionId: poll.options[0]!.id, response: "yes" }]);

    const res = await a.inject({ method: "GET", url: `/v1/polls/${poll.id}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      id: poll.id,
      title: "Leak check",
      status: "open",
      winningOptionId: null,
    });
    expect(body.eventType).toEqual({ title: "Intro", durationMinutes: 30, location: { type: "phone" } });
    const opt0 = (body.options as { id: string; start: string; end: string; votes: { name: string; response: string }[] }[])
      .find((o) => o.id === poll.options[0]!.id);
    expect(opt0!.votes).toEqual([{ name: "Ada", response: "yes" }]);

    const raw = JSON.stringify(body);
    expect(raw).not.toContain("@example.com");     // voter emails must never appear
    expect(raw).not.toContain("ada-secret");
    expect(raw).not.toContain("+15555550123");      // location value stays private
    expect(raw).not.toContain(userId);              // no owner/creator ids
    expect(body).not.toHaveProperty("createdBy");
    expect(body).not.toHaveProperty("eventTypeId");
    await a.close();
  });

  it("404s for unknown and non-uuid poll ids", async () => {
    const a = await appWith();
    for (const url of [`/v1/polls/${randomUUID()}`, "/v1/polls/not-a-uuid"]) {
      const res = await a.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "not_found" });
    }
    await a.close();
  });
});

describe("POST /v1/polls/:id/votes", () => {
  it("409 poll_closed when voting on a cancelled poll", async () => {
    const a = await appWith();
    const cookie = await sessionCookie();
    const poll = await makePoll(a, cookie, "Closing");
    const cancel = await a.inject({ method: "POST", url: `/v1/admin/polls/${poll.id}/cancel`, headers: { cookie } });
    expect(cancel.statusCode).toBe(200);
    const res = await vote(a, poll.id, "Ada", "ada@example.com", [{ optionId: poll.options[0]!.id, response: "yes" }]);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "poll_closed" });
    await a.close();
  });

  it("400 invalid_ballot for optionIds outside the poll", async () => {
    const a = await appWith();
    const cookie = await sessionCookie();
    const pollA = await makePoll(a, cookie, "A");
    const pollB = await makePoll(a, cookie, "B");
    const res = await vote(a, pollA.id, "Eve", "eve@example.com", [{ optionId: pollB.options[0]!.id, response: "yes" }]);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_ballot" });
    await a.close();
  });

  it("404 for an unknown poll, 400 for a malformed ballot", async () => {
    const a = await appWith();
    const poll = await makePoll(a, await sessionCookie(), "Malformed");
    const unknown = await vote(a, randomUUID(), "Ada", "ada@example.com", [{ optionId: poll.options[0]!.id, response: "yes" }]);
    expect(unknown.statusCode).toBe(404);
    const malformed = await a.inject({
      method: "POST", url: `/v1/polls/${poll.id}/votes`,
      payload: { voterName: "", voterEmail: "not-an-email", votes: [] },
    });
    expect(malformed.statusCode).toBe(400);
    await a.close();
  });
});

describe("POST /v1/admin/polls/:id/finalize", () => {
  it("finalizes via the injected createBooking with the first yes-voter as invitee", async () => {
    const bookingId = await insertBookingRow();
    const captured: CreateBookingInput[] = [];
    const a = await appWith(async (input) => {
      captured.push(input);
      return { id: bookingId, rescheduleToken: "r".repeat(32), cancelToken: "c".repeat(32), hostIds: [userId] };
    });
    const cookie = await sessionCookie();
    const poll = await makePoll(a, cookie, "Finalize me");
    const opt = poll.options[0]!;
    // sequential requests → strictly increasing created_at → Ada is the first yes-voter
    await vote(a, poll.id, "Ada", "ada@example.com", [{ optionId: opt.id, response: "yes" }]);
    await vote(a, poll.id, "Bob", "bob@example.com", [{ optionId: opt.id, response: "yes" }]);

    const res = await a.inject({ method: "POST", url: `/v1/admin/polls/${poll.id}/finalize`, headers: { cookie }, payload: { optionId: opt.id } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "finalized", winningOptionId: opt.id, bookingId });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      inviteeName: "Ada",
      inviteeEmail: "ada@example.com",
      additionalAttendees: [{ name: "Bob", email: "bob@example.com" }],
    });
    // public page reflects the winner
    const pub = await a.inject({ method: "GET", url: `/v1/polls/${poll.id}` });
    expect(pub.json()).toMatchObject({ status: "finalized", winningOptionId: opt.id });
    await a.close();
  });

  it("409 slot_taken when the booking flow rejects, and the poll stays open", async () => {
    const a = await appWith(async () => { throw new SlotTakenError(); });
    const cookie = await sessionCookie();
    const poll = await makePoll(a, cookie, "Contested");
    const opt = poll.options[0]!;
    await vote(a, poll.id, "Ada", "ada@example.com", [{ optionId: opt.id, response: "yes" }]);

    const res = await a.inject({ method: "POST", url: `/v1/admin/polls/${poll.id}/finalize`, headers: { cookie }, payload: { optionId: opt.id } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "slot_taken" });
    const detail = await a.inject({ method: "GET", url: `/v1/admin/polls/${poll.id}`, headers: { cookie } });
    expect(detail.json().status).toBe("open");
    await a.close();
  });

  it("400 no_yes_votes when nobody said yes to the option", async () => {
    const a = await appWith();
    const cookie = await sessionCookie();
    const poll = await makePoll(a, cookie, "All maybes");
    const opt = poll.options[0]!;
    await vote(a, poll.id, "Mabel", "mabel@example.com", [{ optionId: opt.id, response: "maybe" }]);
    const res = await a.inject({ method: "POST", url: `/v1/admin/polls/${poll.id}/finalize`, headers: { cookie }, payload: { optionId: opt.id } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "no_yes_votes" });
    await a.close();
  });

  it("404 for an unknown poll", async () => {
    const a = await appWith();
    const res = await a.inject({
      method: "POST", url: `/v1/admin/polls/${randomUUID()}/finalize`,
      headers: { cookie: await sessionCookie() }, payload: { optionId: randomUUID() },
    });
    expect(res.statusCode).toBe(404);
    await a.close();
  });
});

describe("POST /v1/admin/polls/:id/cancel", () => {
  it("cancels an open poll, then 409s on a repeat cancel", async () => {
    const a = await appWith();
    const cookie = await sessionCookie();
    const poll = await makePoll(a, cookie, "Cancel me");
    const res = await a.inject({ method: "POST", url: `/v1/admin/polls/${poll.id}/cancel`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("cancelled");
    const again = await a.inject({ method: "POST", url: `/v1/admin/polls/${poll.id}/cancel`, headers: { cookie } });
    expect(again.statusCode).toBe(409);
    await a.close();
  });
});
