export interface EmailAttachment {
  filename: string;
  content: string;     // utf-8 or base64 (contentType decides)
  contentType: string; // e.g. "text/calendar; method=REQUEST"
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
}

/** Port: send one transactional email. Real impl wraps Resend; tests use a fake. */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** Port: schedule/cancel reminder jobs. Real impl wraps BullMQ; tests use a fake. */
export interface ReminderScheduler {
  /** schedule a reminder for `bookingId` at `runAt` (ISO UTC), tagged by `offsetMin`. */
  schedule(bookingId: string, offsetMin: number, runAt: string): Promise<void>;
  /** schedule a workflow step email for `bookingId` at `runAt` (ISO UTC), tagged by `stepId`. */
  scheduleWorkflow(bookingId: string, stepId: string, runAt: string): Promise<void>;
  /** cancel all reminder jobs for `bookingId`. */
  cancelAll(bookingId: string): Promise<void>;
}
