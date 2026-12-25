import type { ReminderScheduler } from "@cadence/shared";

export class MemoryReminderScheduler implements ReminderScheduler {
  scheduled: { bookingId: string; offsetMin: number; runAt: string }[] = [];
  scheduledWorkflows: { bookingId: string; stepId: string; runAt: string }[] = [];
  cancelled: string[] = [];
  async schedule(bookingId: string, offsetMin: number, runAt: string): Promise<void> {
    this.scheduled.push({ bookingId, offsetMin, runAt });
  }
  async scheduleWorkflow(bookingId: string, stepId: string, runAt: string): Promise<void> {
    this.scheduledWorkflows.push({ bookingId, stepId, runAt });
  }
  async cancelAll(bookingId: string): Promise<void> {
    this.cancelled.push(bookingId);
    this.scheduled = this.scheduled.filter((s) => s.bookingId !== bookingId);
    this.scheduledWorkflows = this.scheduledWorkflows.filter((s) => s.bookingId !== bookingId);
  }
}
