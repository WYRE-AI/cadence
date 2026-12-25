import { useState } from "react";
import { DateTime } from "luxon";
import type { Slot } from "@cadence/shared";
import type { ApiClient } from "../api/client.js";
import { SlotTakenError } from "../api/client.js";
import { useBooking, useCancel, useReschedule } from "../api/queries.js";
import { DateTimePicker } from "../components/DateTimePicker.js";
import { PublicShell } from "../components/PublicShell.js";
import { Spinner } from "../components/Spinner.js";
import { CalendarIcon, CheckIcon, ClockIcon, TrashIcon } from "../components/icons.js";
import { defaultTimezone, formatDayHeading, formatSlotTime } from "../lib/time.js";

export interface ManageBookingPageProps {
  api: ApiClient;
  mode: "cancel" | "reschedule";
  token: string;
  /** Injectable clock, threaded to the reschedule picker for tests. */
  now?: () => Date;
}

function CardIcon({ tone, children }: { tone: "cyan" | "success" | "danger"; children: React.ReactNode }) {
  const bg = tone === "danger" ? "var(--danger-tint)" : tone === "success" ? "#E8F6EF" : "var(--cadence-cyan-tint)";
  const fg = tone === "danger" ? "var(--danger)" : tone === "success" ? "var(--success)" : "var(--cadence-cyan)";
  return (
    <div
      aria-hidden
      style={{
        width: 44, height: 44, borderRadius: "var(--r-lg)",
        background: bg, color: fg,
        display: "grid", placeItems: "center",
        marginBottom: "var(--s-4)",
      }}
    >
      {children}
    </div>
  );
}

/** Friendly card for a reschedule token that no longer resolves to a booking. */
function NotFoundCard() {
  return (
    <PublicShell>
      <div className="page-narrow">
        <div className="card card-pad-lg">
          <CardIcon tone="cyan"><CalendarIcon size={24} /></CardIcon>
          <h1 style={{ marginBottom: "var(--s-2)" }}>Booking not found</h1>
          <p className="muted" style={{ marginBottom: 0 }}>
            We couldn't find that booking — it may have been cancelled.
          </p>
        </div>
      </div>
    </PublicShell>
  );
}

function RescheduleMode({ api, token, now }: { api: ApiClient; token: string; now?: () => Date }) {
  const timezone = defaultTimezone();
  const booking = useBooking(api, token);
  const reschedule = useReschedule(api);
  const [selected, setSelected] = useState<Slot | null>(null);
  const [rescheduled, setRescheduled] = useState<Slot | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (booking.isLoading) {
    return (
      <PublicShell>
        <div className="page-narrow">
          <div className="card card-pad-lg"><Spinner /></div>
        </div>
      </PublicShell>
    );
  }

  if (booking.isError || !booking.data) {
    return <NotFoundCard />;
  }

  const event = booking.data;

  if (rescheduled) {
    const whenLabel = `${formatDayHeading(DateTime.fromISO(rescheduled.start, { zone: "utc" }).setZone(timezone).toISODate()!)} at ${formatSlotTime(rescheduled.start, timezone)}`;
    return (
      <PublicShell>
        <div className="page-narrow">
          <div className="card card-pad-lg">
            <CardIcon tone="success"><CheckIcon size={24} /></CardIcon>
            <h1 style={{ marginBottom: "var(--s-2)" }}>Booking rescheduled</h1>
            <p className="muted" style={{ marginBottom: 0 }}>
              Your meeting is now booked for {whenLabel}.
            </p>
          </div>
        </div>
      </PublicShell>
    );
  }

  function confirm() {
    if (!selected) return;
    setError(null);
    const slot = selected;
    reschedule.mutate(
      { token, start: slot.start, end: slot.end },
      {
        onSuccess: () => setRescheduled(slot),
        onError: (err) => {
          if (err instanceof SlotTakenError) setError("That time was just taken — pick another.");
          else if (/404/.test(String(err))) setError("We couldn't find that booking — it may have been cancelled.");
          else setError("Something went wrong. Please try again.");
        },
      },
    );
  }

  const currentWhen = `${formatDayHeading(DateTime.fromISO(event.start, { zone: "utc" }).setZone(timezone).toISODate()!)} at ${formatSlotTime(event.start, timezone)}`;
  const selectedWhen = selected
    ? `${formatDayHeading(DateTime.fromISO(selected.start, { zone: "utc" }).setZone(timezone).toISODate()!)} at ${formatSlotTime(selected.start, timezone)}`
    : null;

  return (
    <PublicShell>
      {/* Widen for the calendar (two-pane) step, mirroring the booking flow. */}
      <div className="page-narrow" style={{ maxWidth: 800 }}>
        <div className="card card-pad-lg">
          <header className="stack-2" style={{ marginBottom: "var(--s-6)" }}>
            <h1 style={{ margin: 0 }}>Reschedule {event.title}</h1>
            <div className="row" style={{ gap: "var(--s-2)", flexWrap: "wrap" }}>
              <span className="chip"><ClockIcon size={13} /> {event.durationMinutes} min</span>
              <span className="chip">Times in {timezone}</span>
            </div>
            <p className="muted" style={{ margin: 0 }}>Currently booked for {currentWhen}.</p>
          </header>

          <DateTimePicker api={api} eventTypeId={event.eventTypeId} timezone={timezone} selected={selected} onSelect={setSelected} now={now} />

          {selected && (
            <div className="stack-4" style={{ marginTop: "var(--s-6)" }}>
              <div className="card" style={{ background: "var(--surface-sunken)", padding: "var(--s-4)" }}>
                <div className="row-between">
                  <div>
                    <div className="faint" style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "var(--s-1)" }}>
                      New time
                    </div>
                    <div style={{ fontWeight: 700, color: "var(--fg)" }}>{formatSlotTime(selected.start, timezone)}</div>
                    <div className="muted" style={{ fontSize: 14 }}>{selectedWhen}</div>
                  </div>
                  <button type="button" className="btn-secondary" onClick={() => setSelected(null)}>
                    Change
                  </button>
                </div>
              </div>
              {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
              <button type="button" className="btn-primary" disabled={reschedule.isPending} onClick={confirm}>
                Confirm new time
              </button>
            </div>
          )}
        </div>
      </div>
    </PublicShell>
  );
}

export function ManageBookingPage({ api, mode, token, now }: ManageBookingPageProps) {
  if (mode === "reschedule") {
    return <RescheduleMode api={api} token={token} now={now} />;
  }
  return <CancelMode api={api} token={token} />;
}

function CancelMode({ api, token }: { api: ApiClient; token: string }) {
  const cancel = useCancel(api);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (done) {
    return (
      <PublicShell>
        <div className="page-narrow">
          <div className="card card-pad-lg">
            <CardIcon tone="success"><CheckIcon size={24} /></CardIcon>
            <h1 style={{ marginBottom: "var(--s-2)" }}>Booking cancelled</h1>
            <p className="muted" style={{ marginBottom: 0 }}>
              Your meeting has been cancelled. Thanks for letting us know.
            </p>
          </div>
        </div>
      </PublicShell>
    );
  }

  function doCancel() {
    setError(null);
    cancel.mutate(token, {
      onSuccess: () => setDone(true),
      onError: (err) => setError(/404/.test(String(err)) ? "We couldn't find that booking — it may already be cancelled." : "Something went wrong. Please try again."),
    });
  }

  return (
    <PublicShell>
      <div className="page-narrow">
        <div className="card card-pad-lg">
          <CardIcon tone="danger"><TrashIcon size={22} /></CardIcon>
          <h1 style={{ marginBottom: "var(--s-2)" }}>Cancel booking</h1>
          <p className="muted">Are you sure you want to cancel this meeting? This can't be undone.</p>
          {error && <p className="error">{error}</p>}
          <button type="button" className="btn-ghost-danger" disabled={cancel.isPending} onClick={doCancel}>
            Cancel my booking
          </button>
        </div>
      </div>
    </PublicShell>
  );
}
