import { Resend } from "resend";
import type { EmailSender, EmailMessage } from "@cadence/shared";

export interface ResendOptions {
  apiKey: string;
  from: string;
  replyTo?: string;
}

/** EmailSender backed by Resend.
 *
 *  Resend is an OPTIONAL integration (the deploy Bicep omits `RESEND_API_KEY`
 *  when none is provided). The `resend` SDK throws "Missing API key" from its
 *  constructor on an empty key, which would crash the whole API at boot — so we
 *  only construct the client when a key is present and otherwise degrade to a
 *  no-op sender (with a loud startup warning). Notification callers are already
 *  best-effort, so disabled email never blocks a booking. */
export class ResendEmailSender implements EmailSender {
  private readonly resend: Resend | null;
  constructor(private readonly opts: ResendOptions) {
    this.resend = opts.apiKey ? new Resend(opts.apiKey) : null;
    if (!this.resend) {
      // eslint-disable-next-line no-console
      console.warn("[email] RESEND_API_KEY is not set — email notifications are DISABLED");
    }
  }
  async send(m: EmailMessage): Promise<void> {
    if (!this.resend) {
      // Static message only — never log the recipient/subject (PII). The
      // construction-time warning already flags the misconfiguration.
      // eslint-disable-next-line no-console
      console.warn("[email] send skipped — RESEND_API_KEY not set");
      return;
    }
    const { error } = await this.resend.emails.send({
      from: this.opts.from,
      to: m.to,
      subject: m.subject,
      html: m.html,
      text: m.text,
      ...(this.opts.replyTo ? { replyTo: this.opts.replyTo } : {}),
      ...(m.attachments && m.attachments.length
        ? {
            attachments: m.attachments.map((a) => ({
              filename: a.filename,
              content: a.content,
              contentType: a.contentType,
            })),
          }
        : {}),
    });
    if (error) throw new Error(`resend send failed: ${error.message ?? String(error)}`);
  }
}
