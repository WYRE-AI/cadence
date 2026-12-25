import { CalendarIcon, CheckIcon } from "../../components/icons.js";
import { formatSlotTime, formatDayHeading } from "../../lib/time.js";
import { DateTime } from "luxon";
import { useSetOutcome, type PastBooking, type SetOutcomeFn } from "../../api/outcomes.js";

export interface PastBookingsProps {
  /** Past confirmed bookings the host can mark completed / no-show. */
  bookings: PastBooking[];
  /** Display timezone for the booking start time. */
  timezone: string;
  /** Injectable client fn (defaults to the real PATCH call). */
  setOutcomeFn?: SetOutcomeFn;
}

function formatStart(startUtc: string, tz: string): string {
  const day = DateTime.fromISO(startUtc, { zone: "utc" }).setZone(tz).toISODate()!;
  return `${formatDayHeading(day)} · ${formatSlotTime(startUtc, tz)}`;
}

/**
 * A self-contained "Recent past bookings" section: each past confirmed booking
 * gets a "Completed" and a "No-show" button that record the outcome via
 * `PATCH /v1/admin/bookings/:id/outcome`. A marked row drops out of the list
 * (after the analytics/bookings queries are invalidated). Takes bookings as a
 * prop so it can be embedded in the analytics page or tested in isolation.
 */
export function PastBookings({ bookings, timezone, setOutcomeFn }: PastBookingsProps) {
  const mark = useSetOutcome(setOutcomeFn);

  if (bookings.length === 0) {
    return (
      <div className="empty">
        <span className="empty-icon"><CalendarIcon size={24} /></span>
        <h3>No past bookings to review</h3>
        <p>Once a confirmed booking's time has passed, mark it completed or no-show here.</p>
      </div>
    );
  }

  return (
    <div className="list">
      {bookings.map((b) => (
        <div key={b.id} className="list-row">
          <div className="grow">
            <div className="row-title">{b.eventTypeTitle}</div>
            <div className="row-sub">{b.inviteeName} · {formatStart(b.startUtc, timezone)}</div>
          </div>
          <div className="row" style={{ gap: "var(--s-2)" }}>
            <button
              className="btn-secondary"
              disabled={mark.isPending}
              onClick={() => mark.mutate({ id: b.id, outcome: "completed" })}
            >
              <CheckIcon size={16} /> Completed
            </button>
            <button
              className="btn-ghost-danger"
              disabled={mark.isPending}
              onClick={() => mark.mutate({ id: b.id, outcome: "no_show" })}
            >
              No-show
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
