import { useEffect, useState } from "react";
import { DateTime } from "luxon";
import type { Slot } from "@cadence/shared";
import type { ApiClient } from "../api/client.js";
import { SlotTakenError } from "../api/client.js";
import { useCreateBooking, useEventType } from "../api/queries.js";
import { DateTimePicker } from "../components/DateTimePicker.js";
import { BookingForm, type BookingFormValues } from "../components/BookingForm.js";
import { PublicShell } from "../components/PublicShell.js";
import { ConfirmationPage } from "./ConfirmationPage.js";
import { ClockIcon } from "../components/icons.js";
import { formatDayHeading, formatSlotTime } from "../lib/time.js";
import type { BookingResult } from "../api/types.js";

export interface BookingPageProps {
  api: ApiClient;
  eventTypeId: string;
  timezone: string;
  now?: () => Date;
  onRedirect?: (url: string) => void;
}

export function BookingPage({ api, eventTypeId, timezone, now = () => new Date(), onRedirect = (url) => window.location.assign(url) }: BookingPageProps) {
  // The availability window now lives inside <DateTimePicker>, which fetches one
  // visible month at a time off STABLE state — keeping the react-query key stable
  // (the loop-safety discipline from the prior refetch-loop bug).
  const eventType = useEventType(api, eventTypeId);
  const createBooking = useCreateBooking(api);

  // Page-view beacon for conversion analytics — once per (api, eventTypeId)
  // mount, fire-and-forget (recordView never throws).
  useEffect(() => { void api.recordView(eventTypeId); }, [api, eventTypeId]);

  const [selected, setSelected] = useState<Slot | null>(null);
  const [result, setResult] = useState<BookingResult | null>(null);
  const [bookingError, setBookingError] = useState<string | null>(null);

  if (result && selected) {
    const whenLabel = `${formatDayHeading(DateTime.fromISO(selected.start, { zone: "utc" }).setZone(timezone).toISODate()!)} at ${formatSlotTime(selected.start, timezone)}`;
    return <ConfirmationPage result={result} whenLabel={whenLabel} />;
  }

  function submit(values: BookingFormValues) {
    if (!selected) return;
    setBookingError(null);
    createBooking.mutate(
      { eventTypeId, start: selected.start, end: selected.end, inviteeName: values.name, inviteeEmail: values.email, inviteeTimezone: timezone, notes: values.notes || undefined, answers: values.answers.length ? values.answers : undefined },
      {
        onSuccess: (res) => {
          const redirectUrl = eventType.data?.redirectUrl;
          if (redirectUrl) onRedirect(redirectUrl);
          else setResult(res);
        },
        onError: (err) => setBookingError(err instanceof SlotTakenError ? "That time is no longer available — please pick another." : "Something went wrong. Please try again."),
      },
    );
  }

  const event = eventType.data;
  const selectedWhen = selected
    ? `${formatDayHeading(DateTime.fromISO(selected.start, { zone: "utc" }).setZone(timezone).toISODate()!)}`
    : null;
  const locationLabel = event?.location?.type ? event.location.type.replace(/_/g, " ") : null;

  return (
    <PublicShell>
      {/* Widen for the calendar (two-pane) step; keep the form step narrow. */}
      <div className="page-narrow" style={selected ? undefined : { maxWidth: 800 }}>
        <div className="card card-pad-lg">
          <header className="stack-2" style={{ marginBottom: "var(--s-6)" }}>
            <h1 style={{ margin: 0 }}>{event?.title ?? "Book a meeting"}</h1>
            {event?.description && <p className="muted" style={{ margin: 0 }}>{event.description}</p>}
            <div className="row" style={{ gap: "var(--s-2)", flexWrap: "wrap" }}>
              {event && (
                <span className="chip"><ClockIcon size={13} /> {event.durationMinutes} min</span>
              )}
              {locationLabel && <span className="chip">{locationLabel}</span>}
              <span className="chip">Times in {timezone}</span>
            </div>
          </header>

          {!selected && (
            <DateTimePicker api={api} eventTypeId={eventTypeId} timezone={timezone} selected={selected} onSelect={setSelected} now={now} />
          )}

          {selected && (
            <div className="stack-4">
              <div className="card" style={{ background: "var(--surface-sunken)", padding: "var(--s-4)" }}>
                <div className="row-between">
                  <div>
                    <div className="faint" style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "var(--s-1)" }}>
                      Your selected time
                    </div>
                    <div style={{ fontWeight: 700, color: "var(--fg)" }}>{formatSlotTime(selected.start, timezone)}</div>
                    <div className="muted" style={{ fontSize: 14 }}>{selectedWhen}</div>
                  </div>
                  <button type="button" className="btn-secondary" onClick={() => setSelected(null)}>
                    Change
                  </button>
                </div>
              </div>
              {bookingError && <p className="error" style={{ margin: 0 }}>{bookingError}</p>}
              <BookingForm onSubmit={submit} submitting={createBooking.isPending} questions={eventType.data?.questions} />
            </div>
          )}
        </div>
      </div>
    </PublicShell>
  );
}
