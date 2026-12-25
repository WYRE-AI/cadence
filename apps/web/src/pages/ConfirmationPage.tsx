import type { BookingResult } from "../api/types.js";
import { PublicShell } from "../components/PublicShell.js";
import { CheckIcon } from "../components/icons.js";

export interface ConfirmationProps {
  result: BookingResult;
  whenLabel: string;
  baseUrl?: string;
}

export function ConfirmationPage({ result, whenLabel, baseUrl = "" }: ConfirmationProps) {
  return (
    <PublicShell>
      <div className="page-narrow">
        <div className="card card-pad-lg" style={{ textAlign: "center" }}>
          <span
            className="empty-icon"
            aria-hidden
            style={{ width: 48, height: 48, marginBottom: "var(--s-4)" }}
          >
            <CheckIcon size={24} />
          </span>
          <h1 style={{ marginBottom: "var(--s-2)" }}>You're booked!</h1>
          <p className="muted" style={{ marginBottom: "var(--s-6)" }}>
            Your meeting is confirmed. A calendar invite is on its way.
          </p>

          <dl className="dl" style={{ textAlign: "left", marginBottom: "var(--s-6)" }}>
            <dt>When</dt>
            <dd>{whenLabel}</dd>
          </dl>

          <p className="muted" style={{ margin: 0, fontSize: 14 }}>
            Need to make a change?{" "}
            <a href={`${baseUrl}/booking/${result.rescheduleToken}/reschedule`}>Reschedule</a>{" or "}
            <a href={`${baseUrl}/booking/${result.cancelToken}/cancel`}>Cancel</a>.
          </p>
        </div>
      </div>
    </PublicShell>
  );
}
