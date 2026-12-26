import { nanoid } from "nanoid";
import { and, eq, sql } from "drizzle-orm";
import { DateTime } from "luxon";
import * as schema from "@cadence/db";
import type { ExternalRef, Slot, EmailSender, ReminderScheduler, EmailMessage, IntakeQuestion, AnswerInput, WorkflowStep, MeetingLinkProvider } from "@cadence/shared";
import { inviteeConfirmation, inviteeCancel, inviteeReschedule, hostNewBooking, hostCancel } from "@cadence/emails";
import type { RenderedEmail } from "@cadence/emails";
import type { Db } from "../db.js";
import type { SlotHolder } from "../redis.js";
import { getAvailability, type ProviderResolver } from "./availability.js";
import { refreshBrandBounded } from "./brand-refresh.js";

type ResolvedProvider = Awaited<ReturnType<ProviderResolver>>;

/**
 * Resolve the provider for the calendar a specific event lives on. Prefers the
 * resolver's `resolveForRef` (provider-AWARE: routes by `ref.provider`/`externalId`
 * to the account the event was created on) and falls back to the host-keyed
 * `resolve(ref.hostId)` for plain function resolvers (e.g. the test doubles and
 * single-provider hosts) — behavior-identical in the single-provider case.
 */
function resolveForRef(resolve: ProviderResolver, ref: ExternalRef): Promise<ResolvedProvider> {
  const withRef = resolve as ProviderResolver & {
    resolveForRef?: (ref: ExternalRef) => Promise<ResolvedProvider>;
  };
  if (typeof withRef.resolveForRef === "function") return withRef.resolveForRef(ref);
  return resolve(ref.hostId);
}

export class SlotTakenError extends Error {
  constructor() { super("slot no longer available"); this.name = "SlotTakenError"; }
}

export class NotFoundError extends Error {
  constructor(entity = "booking") { super(`${entity} not found`); this.name = "NotFoundError"; }
}

export class InvalidAnswersError extends Error {
  constructor(public issues: { questionId: string; reason: string }[]) {
    super("invalid intake answers");
    this.name = "InvalidAnswersError";
  }
}

export interface CreateBookingInput {
  eventTypeId: string;
  start: string;
  end: string;
  inviteeName: string;
  inviteeEmail: string;
  inviteeTimezone: string;
  notes?: string;
  now: string;
  /** Invitee answers to the event type's intake questions. */
  answers?: AnswerInput[];
  /** extra required attendees beyond the primary invitee — e.g. group-poll yes-voters */
  additionalAttendees?: { name: string; email: string }[];
  /** Internal (reschedule): pre-validated rows persisted verbatim, skipping validation. */
  carryAnswers?: { question: string; answer: string }[];
}

export interface BookingResult {
  id: string;
  rescheduleToken: string;
  cancelToken: string;
  hostIds: string[];
  /** True when this call returned an already-confirmed booking (idempotent retry).
   *  Internal to the booking flow — strip before sending the result to clients. */
  reused?: boolean;
}

/** Drop the internal idempotency flag before a booking result leaves the API. */
export function publicBookingResult(result: BookingResult): Omit<BookingResult, "reused"> {
  const { reused: _reused, ...published } = result;
  return published;
}

export interface NotifyDeps {
  email: EmailSender;
  reminders: ReminderScheduler;
  publicBaseUrl: string;
  /** When true, createBooking/cancelBooking skip their own confirm/cancel EMAILS
   *  but still schedule/cancel reminders. Used by rescheduleBooking, which sends a
   *  single "rescheduled" email instead of a separate cancel + confirm pair. */
  suppressBookingEmails?: boolean;
  /** Reload DB branding into the email renderer before sending (multi-replica). */
  refreshBrand?: () => Promise<void>;
}

/** Branding reload is best-effort and must not skip reminder schedule/cancel. */
async function refreshBrandBestEffort(notify: NotifyDeps, label: string): Promise<void> {
  if (notify.suppressBookingEmails) return;
  await refreshBrandBounded(notify.refreshBrand, label);
}

const EXCLUSIVE = new Set(["ONE_ON_ONE", "ROUND_ROBIN", "COLLECTIVE"]);

/** Convert a rendered email + recipient into an EmailMessage. */
function toMessage(rendered: RenderedEmail, to: string): EmailMessage {
  return {
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    attachments: rendered.ics
      ? [{ filename: "invite.ics", content: rendered.ics, contentType: "text/calendar" }]
      : undefined,
  };
}

/** Extract the display value from a JSONB location field. */
function locationValue(loc: unknown): string | undefined {
  return (loc as { value?: string } | null)?.value;
}

/** Extract the type from a JSONB location field (e.g. "teams", "phone"). */
function locationType(loc: unknown): string | undefined {
  return (loc as { type?: string } | null)?.type;
}

/**
 * Location → conferencing dispatch.
 *
 * - `teams` / `google_meet`: ask each host's CALENDAR provider for its native
 *   online meeting (Graph mints a Teams link, Google mints a Meet link). The two
 *   types express intent, not a guarantee: a `google_meet` event whose resolved
 *   host calendar is m365/Graph gets a Teams link — the best available
 *   conferencing from the host's calendar — never an error.
 * - `zoom`: handled by the separate MeetingLinkProvider path in createBooking
 *   (one Zoom meeting per BOOKING, threaded into every host's calendar event).
 * - `phone` / `in-person`: no online meeting.
 */
function wantsCalendarOnlineMeeting(type: string | undefined): boolean {
  return type === "teams" || type === "google_meet";
}

/** Validate invitee answers against an event type's intake questions.
 *  Returns persistable rows snapshotting the question label; throws
 *  InvalidAnswersError listing ALL issues when any answer is invalid. */
function resolveAnswers(questions: IntakeQuestion[], answers: AnswerInput[]): { question: string; answer: string }[] {
  const byId = new Map(answers.map((a) => [a.questionId, a.answer]));
  const issues: { questionId: string; reason: string }[] = [];
  const rows: { question: string; answer: string }[] = [];
  for (const q of questions) {
    const answer = byId.get(q.id)?.trim();
    if (!answer) {
      if (q.required) issues.push({ questionId: q.id, reason: "required" });
      continue; // optional + unanswered: skip
    }
    if (q.type === "select" && !(q.options ?? []).includes(answer)) {
      issues.push({ questionId: q.id, reason: "not_an_option" });
      continue;
    }
    rows.push({ question: q.label, answer });
  }
  if (issues.length) throw new InvalidAnswersError(issues);
  return rows;
}

/** Compose the calendar event body: invitee notes plus a plain-text Q&A block. */
function composeEventBody(notes: string | undefined, answerRows: { question: string; answer: string }[]): string | undefined {
  if (!answerRows.length) return notes;
  const qa = answerRows.map((r) => `${r.question}\n${r.answer}`).join("\n\n");
  return notes ? `${notes}\n\n---\n${qa}` : qa;
}

/** Load a user row by id. Returns null if not found. */
async function loadUser(db: Db, userId: string): Promise<{ name: string; email: string } | null> {
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!user) return null;
  return { name: user.name, email: user.email };
}

/** The invitee's existing CONFIRMED booking for this exact (event type, slot), if any —
 *  the booking a double-submit / network retry should collapse into (see bookings_idem_uq). */
async function findExistingConfirmed(db: Db, input: CreateBookingInput) {
  return db.query.bookings.findFirst({
    where: and(
      eq(schema.bookings.eventTypeId, input.eventTypeId),
      eq(schema.bookings.startUtc, new Date(input.start)),
      eq(schema.bookings.inviteeEmail, input.inviteeEmail),
      eq(schema.bookings.status, "confirmed"),
    ),
  });
}

export async function createBooking(
  db: Db,
  holder: SlotHolder,
  resolve: ProviderResolver,
  input: CreateBookingInput,
  notify: NotifyDeps,
  /** Standalone conferencing (Zoom). Undefined = not configured: a `zoom`-location
   *  booking still succeeds, just without a meeting link (best-effort). */
  meetings?: MeetingLinkProvider,
): Promise<BookingResult> {
  const holdKey = `hold:${input.eventTypeId}:${input.start}`;
  const got = await holder.hold(holdKey, 120);
  if (!got) throw new SlotTakenError();
  try {
    const et = await db.query.eventTypes.findFirst({ where: eq(schema.eventTypes.id, input.eventTypeId) });
    if (!et) throw new Error("event type not found");

    // Idempotency: a double-submit / network retry of the same (event type, slot,
    // invitee) returns the original booking instead of duplicating. Checked before
    // the availability match — the original booking may have made the slot
    // unavailable, which would otherwise turn a harmless retry into a 409.
    const dup = await findExistingConfirmed(db, input);
    if (dup) {
      return {
        id: dup.id,
        rescheduleToken: dup.rescheduleToken,
        cancelToken: dup.cancelToken,
        hostIds: dup.hostIds as string[],
        reused: true,
      };
    }

    // Validate answers up front — must throw before any DB write.
    const answerRows = input.carryAnswers
      ?? resolveAnswers((et.questions ?? []) as IntakeQuestion[], input.answers ?? []);

    const slots = await getAvailability(db, resolve, {
      eventTypeId: input.eventTypeId,
      rangeStart: input.start,
      rangeEnd: input.end,
      now: input.now,
    });
    const match: Slot | undefined = slots.find((s) => s.start === input.start && s.end === input.end);
    if (!match) throw new SlotTakenError();

    const rescheduleToken = nanoid(32);
    const cancelToken = nanoid(32);
    const exclusive = EXCLUSIVE.has(et.policy);
    const locType = locationType(et.location);
    const wantsOnlineMeeting = wantsCalendarOnlineMeeting(locType);

    let result: { id: string };
    try {
      result = await db.transaction(async (tx) => {
        // GROUP capacity: the EXCLUDE constraint only guards exclusive policies, so
        // seat-counting is the only thing preventing over-capacity. Serialize
        // same-slot writers with a per-slot transaction-scoped advisory lock, then
        // count inside the lock — two racing bookings for the last seat resolve to
        // exactly one winner.
        if (et.policy === "GROUP") {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${et.id}|${input.start}`}, 0))`);
          const [row] = await tx.select({ n: sql<number>`count(*)::int` })
            .from(schema.bookings)
            .where(and(
              eq(schema.bookings.eventTypeId, et.id),
              eq(schema.bookings.startUtc, new Date(input.start)),
              eq(schema.bookings.status, "confirmed"),
            ));
          if ((row?.n ?? 0) >= (et.capacity ?? 1)) throw new SlotTakenError();
        }

        const [booking] = await tx.insert(schema.bookings).values({
          eventTypeId: et.id,
          startUtc: new Date(input.start),
          endUtc: new Date(input.end),
          inviteeName: input.inviteeName,
          inviteeEmail: input.inviteeEmail,
          inviteeTimezone: input.inviteeTimezone,
          notes: input.notes ?? null,
          hostIds: match.hostIds,
          additionalAttendees: input.additionalAttendees ?? [],
          externalRefs: [],
          rescheduleToken,
          cancelToken,
        }).returning({ id: schema.bookings.id });

        await tx.insert(schema.bookingHosts).values(
          match.hostIds.map((hostId) => ({
            bookingId: booking!.id,
            hostId,
            startUtc: new Date(input.start),
            endUtc: new Date(input.end),
            exclusive,
          })),
        );

        if (answerRows.length) {
          await tx.insert(schema.bookingAnswers).values(
            answerRows.map((r) => ({ bookingId: booking!.id, question: r.question, answer: r.answer })),
          );
        }
        return booking!;
      });
    } catch (err) {
      // Concurrent duplicate from the same invitee (both requests passed the
      // pre-check): the bookings_idem_uq index broke the tie — collapse the loser
      // into the winner's booking, same as the sequential retry path above.
      if (err instanceof Error && /bookings_idem_uq/.test(err.message)) {
        const winner = await findExistingConfirmed(db, input);
        if (winner) {
          return {
            id: winner.id,
            rescheduleToken: winner.rescheduleToken,
            cancelToken: winner.cancelToken,
            hostIds: winner.hostIds as string[],
            reused: true,
          };
        }
      }
      if (err instanceof Error && /no_overlap|exclusion/i.test(err.message)) throw new SlotTakenError();
      throw err;
    }

    // Zoom: mint ONE meeting per BOOKING (not per host) against the assigned
    // host's Zoom user, then thread the join URL into every host's calendar
    // event below. Best-effort, same contract as the host-calendar writes: a
    // Zoom outage — or Zoom simply not being configured — must not kill a
    // committed booking; it just goes out without a meeting link.
    let zoomJoinUrl: string | undefined;
    if (locType === "zoom" && meetings) {
      try {
        const assignedHostId = match.hostIds[0]!;
        const assigned = await loadUser(db, assignedHostId);
        if (!assigned) throw new Error(`host ${assignedHostId} not found`);
        const { joinUrl } = await meetings.createMeeting({
          hostEmail: assigned.email,
          subject: et.title,
          startIso: input.start,
          durationMinutes: Math.round((new Date(input.end).getTime() - new Date(input.start).getTime()) / 60_000),
        });
        zoomJoinUrl = joinUrl;
      } catch (err) {
        console.error(`[booking ${result.id}] zoom meeting creation failed after DB commit; booking exists without meeting link`, err);
      }
    }

    // The zoom join URL rides both the event's location field and its body, so
    // it shows up on every host's calendar regardless of provider rendering.
    const baseBody = composeEventBody(input.notes, answerRows);
    const eventBody = zoomJoinUrl
      ? [`Join Zoom meeting: ${zoomJoinUrl}`, baseBody].filter(Boolean).join("\n\n")
      : baseBody;

    const refs: ExternalRef[] = [];
    for (const hostId of match.hostIds) {
      const { provider, externalId, accessToken } = await resolve(hostId);
      try {
        const ref = await provider.createEvent({
          account: { hostId, externalId, accessToken },
          subject: et.title,
          start: input.start,
          end: input.end,
          attendeeEmail: input.inviteeEmail,
          attendeeName: input.inviteeName,
          additionalAttendees: input.additionalAttendees,
          body: eventBody,
          onlineMeeting: wantsOnlineMeeting,
          ...(zoomJoinUrl ? { location: zoomJoinUrl } : {}),
        });
        refs.push(ref);
      } catch (err) {
        // Best-effort: the booking is already committed, so a host-calendar
        // failure must NOT throw — that would 500 a committed booking and skip
        // the invitee's confirmation email + .ics below. Log loudly, keep only
        // the refs that succeeded, and continue. (Mirrors the best-effort
        // notifications block two lines down.)
        console.error(`[booking ${result.id}] calendar event creation failed for host ${hostId} after DB commit; booking exists without calendar event`, err);
      }
    }
    const meetingUrl = zoomJoinUrl ?? refs.find((r) => r.joinUrl)?.joinUrl ?? null;
    await db.update(schema.bookings).set({ externalRefs: refs, meetingUrl }).where(eq(schema.bookings.id, result.id));

    // Send notifications (best-effort — do not throw on failure)
    let queueWork: Promise<unknown> = Promise.resolve();
    try {
      const nowMs = DateTime.fromISO(input.now).toMillis();
      const startMs = DateTime.fromISO(input.start);
      // Queue reminder/workflow work before any branding read so a slow DB
      // refresh cannot leave a committed booking without queued jobs.
      queueWork = Promise.all([
        ...et.reminderOffsets
          .filter((offset) => startMs.minus({ minutes: offset }).toMillis() > nowMs)
          .map((offset) => notify.reminders.schedule(result.id, offset, startMs.minus({ minutes: offset }).toUTC().toISO()!)),
        // Workflow steps schedule even when suppressBookingEmails — that flag only
        // suppresses confirm/cancel emails; reminders already behave this way.
        ...((et.workflows ?? []) as WorkflowStep[])
          .filter((s) => startMs.plus({ minutes: s.offsetMin }).toMillis() > nowMs)
          .map((s) => notify.reminders.scheduleWorkflow(result.id, s.id, startMs.plus({ minutes: s.offsetMin }).toUTC().toISO()!)),
      ]).catch((err) => {
        console.error(`[booking ${result.id}] reminder scheduling failed (booking committed)`, err);
      });

      const hostUsers = await Promise.all(match.hostIds.map((id) => loadUser(db, id)));
      const primaryHost = hostUsers[0] ?? { name: "Host", email: "" };
      const location = locationValue(et.location);

      const ri = {
        eventTitle: et.title,
        start: input.start,
        end: input.end,
        timezone: input.inviteeTimezone,
        host: primaryHost,
        invitee: { name: input.inviteeName, email: input.inviteeEmail },
        bookingId: result.id,
        publicBaseUrl: notify.publicBaseUrl,
        rescheduleToken,
        cancelToken,
        location,
        meetingUrl: meetingUrl ?? undefined,
        answers: answerRows,
      };

      const emailSends = notify.suppressBookingEmails
        ? []
        : [
            notify.email.send(toMessage(inviteeConfirmation(ri), input.inviteeEmail)),
            ...hostUsers.flatMap((hu) =>
              hu ? [notify.email.send(toMessage(hostNewBooking({ ...ri, host: hu }), hu.email))] : [],
            ),
          ];

      // Render and send with the branding already loaded in this process. A
      // branding refresh must not sit in front of the confirmation: a crash
      // during that wait would leave a confirmed booking whose retry returns
      // the existing row without sending mail.
      await Promise.all([...emailSends, queueWork]);
      await refreshBrandBestEffort(notify, `[booking ${result.id}]`);
    } catch (err) {
      console.error(`[booking ${result.id}] notification delivery failed (booking committed)`, err);
      await queueWork.catch(() => {});
    }

    return { id: result.id, rescheduleToken, cancelToken, hostIds: match.hostIds };
  } finally {
    await holder.release(holdKey);
  }
}

export async function cancelBooking(
  db: Db,
  resolve: ProviderResolver,
  cancelToken: string,
  notify: NotifyDeps,
): Promise<void> {
  const booking = await db.query.bookings.findFirst({ where: eq(schema.bookings.cancelToken, cancelToken) });
  if (!booking) throw new NotFoundError();
  const deletions = await Promise.allSettled(
    (booking.externalRefs as ExternalRef[]).map(async (ref) => {
      // Resolve the provider for the calendar this event was actually created on
      // (ref.provider), not whatever the host's *primary* calendar is now — they
      // can differ once a host connects a second provider. Falls back to the
      // host-keyed resolve for single-provider hosts (behavior-identical).
      const { provider } = await resolveForRef(resolve, ref);
      return provider.deleteEvent(ref);
    }),
  );
  for (const outcome of deletions) {
    if (outcome.status === "rejected") {
      // Calendar deletion is best-effort. A provider outage must not leave the
      // booking confirmed with live reminders.
      console.error(
        `[booking ${booking.id}] calendar event deletion failed; cancelling the booking anyway`,
        outcome.reason,
      );
    }
  }
  await db.transaction(async (tx) => {
    await tx.delete(schema.bookingHosts).where(eq(schema.bookingHosts.bookingId, booking.id));
    await tx.update(schema.bookings).set({ status: "cancelled" }).where(eq(schema.bookings.id, booking.id));
  });

  // Drop queued reminders as soon as the row is cancelled, before branding or mail.
  const cancelWork = notify.reminders.cancelAll(booking.id).catch((err) => {
    console.error(`[booking ${booking.id}] reminder cancellation failed`, err);
  });

  // Send cancel notifications (best-effort)
  try {
    const [et, hostUser] = await Promise.all([
      db.query.eventTypes.findFirst({ where: eq(schema.eventTypes.id, booking.eventTypeId) }),
      (booking.hostIds as string[])[0] ? loadUser(db, (booking.hostIds as string[])[0]!) : Promise.resolve(null),
    ]);
    const host = hostUser ?? { name: "Host", email: "" };

    const ri = {
      eventTitle: et?.title ?? "Meeting",
      start: booking.startUtc.toISOString(),
      end: booking.endUtc.toISOString(),
      timezone: booking.inviteeTimezone,
      host,
      invitee: { name: booking.inviteeName, email: booking.inviteeEmail },
      bookingId: booking.id,
      publicBaseUrl: notify.publicBaseUrl,
      rescheduleToken: booking.rescheduleToken,
      cancelToken: booking.cancelToken,
      location: locationValue(et?.location),
    };

    await refreshBrandBestEffort(notify, `[booking ${booking.id}]`);
    const cancelEmails = notify.suppressBookingEmails
      ? []
      : [
          notify.email.send(toMessage(inviteeCancel(ri), booking.inviteeEmail)),
          host.email ? notify.email.send(toMessage(hostCancel(ri), host.email)) : Promise.resolve(),
        ];
    await Promise.all([...cancelEmails, cancelWork]);
  } catch (err) {
    console.error(`[booking ${booking.id}] cancel notification failed`, err);
    await cancelWork.catch(() => {});
  }
}

export interface RescheduleInput { start: string; end: string; now: string; }

export async function rescheduleBooking(
  db: Db,
  holder: SlotHolder,
  resolve: ProviderResolver,
  rescheduleToken: string,
  next: RescheduleInput,
  notify: NotifyDeps,
  /** Threaded to the replacement createBooking so a zoom-location reschedule gets a fresh link. */
  meetings?: MeetingLinkProvider,
): Promise<BookingResult> {
  const booking = await db.query.bookings.findFirst({ where: eq(schema.bookings.rescheduleToken, rescheduleToken) });
  if (!booking) throw new NotFoundError();
  // Carry the original intake answers over to the replacement booking verbatim
  // (they were validated at original create time; the questions may have changed since).
  const priorAnswers = await db.select().from(schema.bookingAnswers)
    .where(eq(schema.bookingAnswers.bookingId, booking.id));
  const carryAnswers = priorAnswers.map((a) => ({ question: a.question, answer: a.answer }));
  // Suppress the create/cancel confirmation+cancel emails on the internal calls;
  // reminders still flow (old cancelled, new scheduled). We send ONE "rescheduled"
  // email pair below instead of a confusing cancel + confirm for the same meeting.
  const silent: NotifyDeps = { ...notify, suppressBookingEmails: true };
  // Create the replacement FIRST. If the new slot is taken, this throws SlotTakenError
  // and the original booking is left untouched.
  const created = await createBooking(db, holder, resolve, {
    eventTypeId: booking.eventTypeId,
    start: next.start,
    end: next.end,
    inviteeName: booking.inviteeName,
    inviteeEmail: booking.inviteeEmail,
    inviteeTimezone: booking.inviteeTimezone,
    notes: booking.notes ?? undefined,
    now: next.now,
    carryAnswers,
    // Poll-created bookings carry extra attendees (yes-voters); without this the
    // replacement calendar event silently drops them.
    additionalAttendees: booking.additionalAttendees as { name: string; email: string }[],
  }, silent, meetings);
  // Replacement committed — tear down the original before any branding refresh.
  // Suppressed create/cancel calls skip the branding read, so a crash here cannot
  // leave both bookings confirmed while waiting on branding.
  await cancelBooking(db, resolve, booking.cancelToken, silent);

  // Send a single "rescheduled" notification (best-effort) referencing the NEW time.
  try {
    const [et, hostUser] = await Promise.all([
      db.query.eventTypes.findFirst({ where: eq(schema.eventTypes.id, booking.eventTypeId) }),
      created.hostIds[0] ? loadUser(db, created.hostIds[0]) : Promise.resolve(null),
    ]);
    const host = hostUser ?? { name: "Host", email: "" };
    const ri = {
      eventTitle: et?.title ?? "Meeting",
      start: next.start,
      end: next.end,
      timezone: booking.inviteeTimezone,
      host,
      invitee: { name: booking.inviteeName, email: booking.inviteeEmail },
      bookingId: created.id,
      publicBaseUrl: notify.publicBaseUrl,
      rescheduleToken: created.rescheduleToken,
      cancelToken: created.cancelToken,
      location: locationValue(et?.location),
      answers: carryAnswers,
    };
    await refreshBrandBestEffort(notify, `[booking ${created.id}]`);
    await Promise.all([
      notify.email.send(toMessage(inviteeReschedule(ri), booking.inviteeEmail)),
      host.email ? notify.email.send(toMessage(hostNewBooking(ri), host.email)) : Promise.resolve(),
    ]);
  } catch (err) {
    console.error(`[booking ${created.id}] reschedule notification failed`, err);
  }

  return created;
}
