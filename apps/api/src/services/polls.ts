import { and, asc, desc, eq, sql } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { Db } from "../db.js";
import { NotFoundError, SlotTakenError, type BookingResult, type CreateBookingInput } from "./booking.js";
import type { BallotInput, CreatePollInput } from "../schemas/polls.js";

export class PollClosedError extends Error {
  constructor() { super("poll is not open"); this.name = "PollClosedError"; }
}

export class InvalidBallotError extends Error {
  constructor() { super("ballot references options outside this poll"); this.name = "InvalidBallotError"; }
}

export class NoYesVotesError extends Error {
  constructor() { super("no yes votes on this option"); this.name = "NoYesVotesError"; }
}

/** Injected so polls stay decoupled from booking internals (and tests can capture calls). */
export type CreateBookingFn = (input: CreateBookingInput) => Promise<BookingResult>;

/** Cancels a booking that was committed for a poll that is no longer open. */
export type CancelBookingFn = (cancelToken: string) => Promise<void>;

type PollRow = typeof schema.polls.$inferSelect;
type OptionRow = typeof schema.pollOptions.$inferSelect;
type VoteRow = typeof schema.pollVotes.$inferSelect;

export interface PollOption { id: string; start: string; end: string }

/** The invitee-facing view of a poll. Voter emails and host/internal ids
 *  (createdBy, eventTypeId, location value, ...) must NEVER appear here —
 *  mirror the allowlist discipline of services/public.ts. */
export interface PublicPoll {
  id: string;
  title: string;
  status: string;
  eventType: { title: string; durationMinutes: number; location: { type?: string } };
  options: (PollOption & { votes: { name: string; response: string }[] })[];
  winningOptionId: string | null;
}

function toOption(o: OptionRow): PollOption {
  return { id: o.id, start: o.startUtc.toISOString(), end: o.endUtc.toISOString() };
}

function optionsWithVotes<V>(options: OptionRow[], votes: VoteRow[], toVote: (v: VoteRow) => V) {
  return options.map((o) => ({
    ...toOption(o),
    votes: votes.filter((v) => v.optionId === o.id).map(toVote),
  }));
}

export async function createPoll(db: Db, userId: string, input: CreatePollInput): Promise<PollRow & { options: PollOption[] }> {
  const et = await db.query.eventTypes.findFirst({
    where: and(eq(schema.eventTypes.id, input.eventTypeId), eq(schema.eventTypes.ownerId, userId)),
  });
  if (!et) throw new NotFoundError("event type");
  return db.transaction(async (tx) => {
    const [poll] = await tx.insert(schema.polls)
      .values({ eventTypeId: input.eventTypeId, createdBy: userId, title: input.title })
      .returning();
    const options = await tx.insert(schema.pollOptions)
      .values(input.options.map((o) => ({ pollId: poll!.id, startUtc: new Date(o.start), endUtc: new Date(o.end) })))
      .returning();
    return { ...poll!, options: options.map(toOption) };
  });
}

export async function listPolls(db: Db, userId: string) {
  return db.select({
    id: schema.polls.id,
    eventTypeId: schema.polls.eventTypeId,
    title: schema.polls.title,
    status: schema.polls.status,
    winningOptionId: schema.polls.winningOptionId,
    bookingId: schema.polls.bookingId,
    createdAt: schema.polls.createdAt,
    // NB: interpolating the column here renders UNQUALIFIED ("id"), which the subquery
    // resolves against its own table — qualify the correlation explicitly.
    optionCount: sql<number>`(select count(*) from poll_options o where o.poll_id = "polls"."id")::int`,
    voterCount: sql<number>`(select count(distinct v.voter_email) from poll_votes v where v.poll_id = "polls"."id")::int`,
  }).from(schema.polls)
    .where(eq(schema.polls.createdBy, userId))
    .orderBy(desc(schema.polls.createdAt));
}

async function loadOptionsAndVotes(db: Db, pollId: string): Promise<{ options: OptionRow[]; votes: VoteRow[] }> {
  const [options, votes] = await Promise.all([
    db.select().from(schema.pollOptions).where(eq(schema.pollOptions.pollId, pollId)).orderBy(asc(schema.pollOptions.startUtc)),
    db.select().from(schema.pollVotes).where(eq(schema.pollVotes.pollId, pollId)).orderBy(asc(schema.pollVotes.createdAt)),
  ]);
  return { options, votes };
}

/** Host-facing detail: includes voter emails — the owner may see them. */
export async function getPollAdmin(db: Db, userId: string, pollId: string) {
  const poll = await db.query.polls.findFirst({
    where: and(eq(schema.polls.id, pollId), eq(schema.polls.createdBy, userId)),
  });
  if (!poll) return null;
  const { options, votes } = await loadOptionsAndVotes(db, pollId);
  return {
    id: poll.id,
    eventTypeId: poll.eventTypeId,
    title: poll.title,
    status: poll.status,
    winningOptionId: poll.winningOptionId,
    bookingId: poll.bookingId,
    createdAt: poll.createdAt,
    options: optionsWithVotes(options, votes, (v) => ({ name: v.voterName, email: v.voterEmail, response: v.response })),
  };
}

export async function getPublicPoll(db: Db, pollId: string): Promise<PublicPoll | null> {
  const poll = await db.query.polls.findFirst({ where: eq(schema.polls.id, pollId) });
  if (!poll) return null;
  const et = await db.query.eventTypes.findFirst({ where: eq(schema.eventTypes.id, poll.eventTypeId) });
  if (!et) return null;
  const { options, votes } = await loadOptionsAndVotes(db, pollId);
  return {
    id: poll.id,
    title: poll.title,
    status: poll.status,
    eventType: {
      title: et.title,
      durationMinutes: et.durationMinutes,
      location: { type: (et.location as { type?: string }).type },
    },
    options: optionsWithVotes(options, votes, (v) => ({ name: v.voterName, response: v.response })),
    winningOptionId: poll.winningOptionId,
  };
}

export async function castBallot(db: Db, pollId: string, ballot: BallotInput): Promise<void> {
  const poll = await db.query.polls.findFirst({ where: eq(schema.polls.id, pollId) });
  if (!poll) throw new NotFoundError("poll");
  if (poll.status !== "open") throw new PollClosedError();
  const options = await db.select({ id: schema.pollOptions.id })
    .from(schema.pollOptions).where(eq(schema.pollOptions.pollId, pollId));
  const valid = new Set(options.map((o) => o.id));
  if (ballot.votes.some((v) => !valid.has(v.optionId))) throw new InvalidBallotError();
  // One response per option (last wins) — guards the (option_id, voter_email) unique constraint.
  const byOption = new Map(ballot.votes.map((v) => [v.optionId, v.response]));
  // Lowercased so a re-vote with different casing replaces rather than duplicates.
  const voterEmail = ballot.voterEmail.toLowerCase();
  await db.transaction(async (tx) => {
    await tx.delete(schema.pollVotes)
      .where(and(eq(schema.pollVotes.pollId, pollId), eq(schema.pollVotes.voterEmail, voterEmail)));
    await tx.insert(schema.pollVotes).values(
      [...byOption].map(([optionId, response]) => ({
        pollId, optionId, voterName: ballot.voterName, voterEmail, response,
      })),
    );
  });
}

/** Book the winning option through the injected booking flow. The first yes-voter
 *  (by vote createdAt) becomes the primary invitee; the rest ride along as
 *  additionalAttendees. SlotTakenError propagates and the poll stays open —
 *  the host picks another option. */
export async function finalizePoll(
  db: Db,
  createBookingFn: CreateBookingFn,
  userId: string,
  pollId: string,
  optionId: string,
  now: string,
  cancelBookingFn?: CancelBookingFn,
): Promise<PollRow> {
  const poll = await db.query.polls.findFirst({
    where: and(eq(schema.polls.id, pollId), eq(schema.polls.createdBy, userId)),
  });
  if (!poll) throw new NotFoundError("poll");
  if (poll.status !== "open") throw new PollClosedError();
  const option = await db.query.pollOptions.findFirst({
    where: and(eq(schema.pollOptions.id, optionId), eq(schema.pollOptions.pollId, pollId)),
  });
  if (!option) throw new NotFoundError("poll option");

  const yesVoters = await db.select().from(schema.pollVotes)
    .where(and(
      eq(schema.pollVotes.pollId, pollId),
      eq(schema.pollVotes.optionId, optionId),
      eq(schema.pollVotes.response, "yes"),
    ))
    .orderBy(asc(schema.pollVotes.createdAt));
  if (yesVoters.length === 0) throw new NoYesVotesError();
  const [first, ...rest] = yesVoters;

  const booking = await createBookingFn({
    eventTypeId: poll.eventTypeId,
    start: option.startUtc.toISOString(),
    end: option.endUtc.toISOString(),
    inviteeName: first!.voterName,
    inviteeEmail: first!.voterEmail,
    inviteeTimezone: "UTC",
    notes: `Scheduled via group poll: ${poll.title}`,
    additionalAttendees: rest.map((v) => ({ name: v.voterName, email: v.voterEmail })),
    now,
  });

  // Lock the booking row so another poll cannot attach it between the confirmed
  // check and this poll's attach. A booking that is no longer confirmed stays off the poll.
  const updated = await db.transaction(async (tx) => {
    await tx.execute(sql`select id from bookings where id = ${booking.id} for update`);
    const booked = await tx.query.bookings.findFirst({
      where: eq(schema.bookings.id, booking.id),
    });
    if (!booked || booked.status !== "confirmed") return undefined;
    const [row] = await tx.update(schema.polls)
      .set({ status: "finalized", winningOptionId: optionId, bookingId: booking.id })
      .where(and(eq(schema.polls.id, pollId), eq(schema.polls.status, "open")))
      .returning();
    return row;
  });
  if (!updated) {
    const current = await db.query.polls.findFirst({
      where: eq(schema.polls.id, pollId),
    });
    if (current?.status === "open") throw new SlotTakenError();

    // Unwind only a booking this call created and that no poll references.
    // The booking row stays locked until the claim commits, so another poll
    // cannot attach it between the reference check and the cancellation claim.
    if (cancelBookingFn && booking.reused !== true) {
      const claimed = await db.transaction(async (tx) => {
        await tx.execute(sql`select id from bookings where id = ${booking.id} for update`);
        const referenced = await tx.query.polls.findFirst({
          where: eq(schema.polls.bookingId, booking.id),
        });
        if (referenced) return false;
        const [cancelled] = await tx.update(schema.bookings)
          .set({ status: "cancelled" })
          .where(and(eq(schema.bookings.id, booking.id), eq(schema.bookings.status, "confirmed")))
          .returning({ id: schema.bookings.id });
        return !!cancelled;
      });
      if (claimed) {
        try {
          await cancelBookingFn(booking.cancelToken);
        } catch (err) {
          console.error(`[poll ${pollId}] failed to cancel booking ${booking.id} after poll closed`, err);
          throw err;
        }
      }
    }
    throw new PollClosedError();
  }
  return updated;
}

export async function cancelPoll(db: Db, userId: string, pollId: string): Promise<PollRow> {
  const poll = await db.query.polls.findFirst({
    where: and(eq(schema.polls.id, pollId), eq(schema.polls.createdBy, userId)),
  });
  if (!poll) throw new NotFoundError("poll");
  if (poll.status !== "open") throw new PollClosedError();
  const [updated] = await db.update(schema.polls)
    .set({ status: "cancelled" })
    .where(and(eq(schema.polls.id, pollId), eq(schema.polls.status, "open")))
    .returning();
  if (!updated) throw new PollClosedError();
  return updated;
}
