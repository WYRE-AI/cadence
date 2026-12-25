import { Worker } from "bullmq";
import type { Redis } from "ioredis";
import { DateTime } from "luxon";
import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import { inviteeReminder, renderWorkflowEmail } from "@cadence/emails";
import type { EmailSender, EmailMessage, WorkflowStep } from "@cadence/shared";
import type { Db } from "./db.js";
import { REMINDERS_QUEUE, type ReminderJobData } from "./reminders.js";

type ReminderData = Extract<ReminderJobData, { offsetMin: number }>;
type WorkflowJobData = Extract<ReminderJobData, { kind: "workflow" }>;

function toMessage(
  rendered: { subject: string; html: string; text: string; ics?: string },
  to: string,
): EmailMessage {
  return {
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    ...(rendered.ics
      ? {
          attachments: [
            {
              filename: "invite.ics",
              content: rendered.ics,
              contentType: "text/calendar; method=REQUEST",
            },
          ],
        }
      : {}),
  };
}

/** Idempotent, state-revalidating reminder handler. Safe to call even if the
 *  booking was cancelled/rescheduled after the job was queued. */
export async function handleReminderJob(
  db: Db,
  email: EmailSender,
  data: ReminderData,
  publicBaseUrl: string,
  refreshBrand?: () => Promise<void>,
): Promise<void> {
  if (refreshBrand) {
    try {
      await refreshBrand();
    } catch (err) {
      console.error(`[reminder ${data.bookingId}] branding refresh failed`, err);
    }
  }
  const booking = await db.query.bookings.findFirst({
    where: eq(schema.bookings.id, data.bookingId),
  });
  if (!booking) return;                                    // booking gone
  if (booking.status !== "confirmed") return;              // cancelled/rescheduled
  const sent = (booking.remindersSent as number[]) ?? [];
  if (sent.includes(data.offsetMin)) return;               // already sent (idempotent)

  const et = await db.query.eventTypes.findFirst({
    where: eq(schema.eventTypes.id, booking.eventTypeId),
  });
  if (!et) return;

  const hostIds = booking.hostIds as string[];
  const host = await db.query.users.findFirst({
    where: eq(schema.users.id, hostIds[0]!),
  });
  if (!host) return;

  // location is stored as { type, value? } jsonb — extract the display value if present
  const location = (et.location as { type: string; value?: string } | null)?.value;

  const rendered = inviteeReminder({
    eventTitle: et.title,
    // startUtc/endUtc are Drizzle timestamp columns — returned as Date objects
    start: booking.startUtc.toISOString(),
    end: booking.endUtc.toISOString(),
    timezone: booking.inviteeTimezone,
    host: { name: host.name, email: host.email },
    invitee: { name: booking.inviteeName, email: booking.inviteeEmail },
    bookingId: booking.id,
    publicBaseUrl,
    rescheduleToken: booking.rescheduleToken,
    cancelToken: booking.cancelToken,
    location,
  });

  await email.send(toMessage(rendered, booking.inviteeEmail));

  await db
    .update(schema.bookings)
    .set({ remindersSent: [...sent, data.offsetMin] })
    .where(eq(schema.bookings.id, booking.id));
}

/** Same date format render.ts uses for human-readable start times. */
function localTime(isoUtc: string, timezone: string): string {
  return DateTime.fromISO(isoUtc, { zone: "utc" })
    .setZone(timezone)
    .setLocale("en-US")
    .toFormat("cccc, LLLL d, yyyy 'at' h:mm a");
}

/** Idempotent, state-revalidating workflow-step handler. Re-validates that the
 *  booking is still confirmed AND the step still exists on the event type, so
 *  cancelling a booking or deleting a step disarms queued sends. */
export async function handleWorkflowJob(
  db: Db,
  email: EmailSender,
  data: WorkflowJobData,
  publicBaseUrl: string,
  refreshBrand?: () => Promise<void>,
): Promise<void> {
  if (refreshBrand) {
    try {
      await refreshBrand();
    } catch (err) {
      console.error(`[workflow ${data.bookingId}] branding refresh failed`, err);
    }
  }
  const booking = await db.query.bookings.findFirst({
    where: eq(schema.bookings.id, data.bookingId),
  });
  if (!booking) return;                                    // booking gone
  if (booking.status !== "confirmed") return;              // cancelled/rescheduled
  const sent = (booking.workflowsSent as string[]) ?? [];
  if (sent.includes(data.stepId)) return;                  // already sent (idempotent)

  const et = await db.query.eventTypes.findFirst({
    where: eq(schema.eventTypes.id, booking.eventTypeId),
  });
  if (!et) return;
  const step = ((et.workflows ?? []) as WorkflowStep[]).find((s) => s.id === data.stepId);
  if (!step) return;                                       // step deleted after scheduling

  const hostIds = booking.hostIds as string[];
  const host = await db.query.users.findFirst({
    where: eq(schema.users.id, hostIds[0]!),
  });
  if (!host) return;

  let to: string;
  let timezone: string;
  if (step.recipient === "host") {
    const sched = await db.query.availabilitySchedules.findFirst({
      where: eq(schema.availabilitySchedules.userId, host.id),
    });
    to = host.email;
    timezone = sched?.timezone ?? "UTC";
  } else {
    to = booking.inviteeEmail;
    timezone = booking.inviteeTimezone;
  }

  const rendered = renderWorkflowEmail(step.subject, step.body, {
    inviteeName: booking.inviteeName,
    hostName: host.name,
    eventTitle: et.title,
    // startUtc is a Drizzle timestamp column — returned as a Date object
    startTime: localTime(booking.startUtc.toISOString(), timezone),
    meetingUrl: booking.meetingUrl ?? undefined,
    rescheduleUrl: `${publicBaseUrl}/booking/${booking.rescheduleToken}/reschedule`,
    cancelUrl: `${publicBaseUrl}/booking/${booking.cancelToken}/cancel`,
  });

  await email.send(toMessage(rendered, to));

  await db
    .update(schema.bookings)
    .set({ workflowsSent: [...sent, data.stepId] })
    .where(eq(schema.bookings.id, booking.id));
}

/** Start an in-process BullMQ worker for the reminders queue.
 *  Called from server.ts (Task 8). Not unit-tested here. */
export function startReminderWorker(
  connection: Redis,
  db: Db,
  email: EmailSender,
  publicBaseUrl: string,
  refreshBrand?: () => Promise<void>,
): Worker<ReminderJobData> {
  return new Worker<ReminderJobData>(
    REMINDERS_QUEUE,
    async (job) => {
      if ("kind" in job.data) {
        await handleWorkflowJob(db, email, job.data, publicBaseUrl, refreshBrand);
      } else {
        await handleReminderJob(db, email, job.data, publicBaseUrl, refreshBrand);
      }
    },
    // BullMQ/ioredis minor-version type mismatch — same pattern as reminders.ts
    { connection: connection as never },
  );
}
