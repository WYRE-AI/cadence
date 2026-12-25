import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { ConnectionOptions } from "bullmq";
import type { ReminderScheduler } from "@cadence/shared";

export type ReminderJobData =
  | { bookingId: string; offsetMin: number }                       // legacy reminder
  | { kind: "workflow"; bookingId: string; stepId: string };

export const REMINDERS_QUEUE = "reminders";

/** ReminderScheduler backed by BullMQ. jobId = booking:<id>:<offset> (reminders)
 *  or booking:<id>:wf:<stepId> (workflow steps) for precise dedupe + removal so a
 *  booking's jobs can be cancelled exactly via the shared booking:<id>: prefix. */
export class BullMqReminderScheduler implements ReminderScheduler {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly queue: Queue<ReminderJobData, any, string>;
  constructor(connection: Redis) {
    // Cast to ConnectionOptions: ioredis patch-version mismatch between the project
    // and BullMQ's bundled copy causes a structural type error; the runtime objects
    // are fully compatible.
    this.queue = new Queue<ReminderJobData>(REMINDERS_QUEUE, {
      connection: connection as unknown as ConnectionOptions,
    });
  }

  async schedule(bookingId: string, offsetMin: number, runAt: string): Promise<void> {
    const delay = Math.max(0, new Date(runAt).getTime() - Date.now());
    await this.queue.add(
      "reminder",
      { bookingId, offsetMin },
      {
        jobId: `booking:${bookingId}:${offsetMin}`,
        delay,
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
  }

  async scheduleWorkflow(bookingId: string, stepId: string, runAt: string): Promise<void> {
    const delay = Math.max(0, new Date(runAt).getTime() - Date.now());
    await this.queue.add(
      "workflow",
      { kind: "workflow", bookingId, stepId },
      {
        jobId: `booking:${bookingId}:wf:${stepId}`,
        delay,
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
  }

  async cancelAll(bookingId: string): Promise<void> {
    // Remove all reminder jobs for this booking. We don't know offsets here, so
    // scan delayed/waiting jobs and remove those whose jobId is prefixed for this booking.
    const jobs = await this.queue.getJobs(["delayed", "waiting", "paused"]);
    await Promise.all(
      jobs
        .filter((j) => j.id?.startsWith(`booking:${bookingId}:`))
        .map((j) => j.remove()),
    );
  }
}
