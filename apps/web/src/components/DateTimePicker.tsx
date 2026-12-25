import { useEffect, useMemo, useState } from "react";
import { DateTime } from "luxon";
import type { Slot } from "@cadence/shared";
import type { ApiClient } from "../api/client.js";
import { useAvailability } from "../api/queries.js";
import { groupSlotsByDay, formatSlotTime } from "../lib/time.js";
import { MonthCalendar } from "./MonthCalendar.js";
import { Spinner } from "./Spinner.js";

export interface DateTimePickerProps {
  api: ApiClient;
  eventTypeId: string;
  timezone: string;
  selected: Slot | null;
  onSelect: (slot: Slot) => void;
  /** Injectable clock for tests; defaults to the real wall clock. */
  now?: () => Date;
}

/** Soft cap so month paging isn't infinite — ~12 months ahead of now. */
const MAX_MONTHS_AHEAD = 12;
/** How far the initial auto-advance will scan forward for the first month with
 *  openings before giving up (each step is one availability/free-busy lookup, so
 *  keep it small — a fully-booked host shouldn't trigger a dozen calendar calls). */
const AUTO_ADVANCE_MONTHS = 3;

export function DateTimePicker({ api, eventTypeId, timezone, selected, onSelect, now = () => new Date() }: DateTimePickerProps) {
  // The "now" boundary is captured ONCE on mount. The default now() returns a
  // new instant every call, so deriving the query range from a live now() each
  // render would give an unstable react-query key → an infinite refetch loop.
  const [nowMonth] = useState(() => DateTime.fromJSDate(now()).setZone(timezone).startOf("month"));
  const [nowInstant] = useState(() => DateTime.fromJSDate(now()).setZone(timezone));

  // visibleMonth is the only thing that changes the query range → stable key.
  const [visibleMonth, setVisibleMonth] = useState(() => nowMonth);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  // On first load, scan forward to the first month with openings so a fully-booked
  // current month doesn't render as an empty (looks-broken) picker. Turned off the
  // moment we find availability, exhaust the scan, or the user navigates manually.
  const [autoAdvancing, setAutoAdvancing] = useState(true);
  const stopAutoAdvance = () => setAutoAdvancing(false);

  const { rangeStart, rangeEnd } = useMemo(() => {
    const startOfMonth = visibleMonth.startOf("month");
    const start = startOfMonth < nowInstant ? nowInstant : startOfMonth;
    return {
      rangeStart: start.toUTC().toISO()!,
      rangeEnd: startOfMonth.plus({ months: 1 }).toUTC().toISO()!,
    };
  }, [visibleMonth, nowInstant]);

  const availability = useAvailability(api, { eventTypeId, rangeStart, rangeEnd });
  const slots = availability.data?.slots;

  const days = useMemo(() => (slots ? groupSlotsByDay(slots, timezone) : []), [slots, timezone]);
  const availableDays = useMemo(() => new Set(days.map((d) => d.date)), [days]);

  const monthKey = visibleMonth.toFormat("yyyy-LL");
  const autoScanCap = nowMonth.plus({ months: AUTO_ADVANCE_MONTHS });
  // When a month's data lands: while auto-advancing, hop forward to the first month
  // that has openings (then stop); otherwise auto-select the first open day when the
  // current selection is unset or no longer falls inside the visible month.
  useEffect(() => {
    if (!slots) return;
    if (autoAdvancing) {
      if (days.length === 0) {
        if (visibleMonth.startOf("month") < autoScanCap) {
          setVisibleMonth((m) => m.plus({ months: 1 }).startOf("month")); // scan forward
        } else {
          stopAutoAdvance(); // nothing within the scan window — settle on the current month
          setVisibleMonth(nowMonth);
        }
        return;
      }
      stopAutoAdvance(); // found a month with openings
    }
    const stillInMonth = selectedDay && selectedDay.startsWith(monthKey) && availableDays.has(selectedDay);
    if (!stillInMonth) {
      setSelectedDay(days.length > 0 ? days[0]!.date : null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots, monthKey]);

  const minDay = nowMonth < visibleMonth ? visibleMonth.startOf("month").toISODate()! : nowInstant.toISODate()!;
  const canGoPrev = visibleMonth.startOf("month") > nowMonth;
  const canGoNext = visibleMonth.startOf("month") < nowMonth.plus({ months: MAX_MONTHS_AHEAD });

  const selectedSlots = selectedDay ? (days.find((d) => d.date === selectedDay)?.slots ?? []) : [];

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 220px)",
        gap: "var(--s-8)",
        alignItems: "start",
      }}
      className="datetime-picker"
    >
      <MonthCalendar
        month={visibleMonth}
        availableDays={availableDays}
        selectedDay={selectedDay}
        minDay={minDay}
        onSelectDay={setSelectedDay}
        onPrevMonth={() => { stopAutoAdvance(); setVisibleMonth((m) => m.minus({ months: 1 }).startOf("month")); }}
        onNextMonth={() => { stopAutoAdvance(); setVisibleMonth((m) => m.plus({ months: 1 }).startOf("month")); }}
        canGoPrev={canGoPrev}
        canGoNext={canGoNext}
      />

      <div className="datetime-times">
        {(availability.isLoading || (autoAdvancing && !availability.isError && availableDays.size === 0)) && <Spinner />}
        {availability.isError && <p className="error" style={{ margin: 0 }}>Could not load availability. Please refresh.</p>}
        {!autoAdvancing && availability.data && availableDays.size === 0 && (
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>
            No openings in {visibleMonth.setLocale("en-US").toFormat("LLLL")} — try ›
          </p>
        )}
        {availability.data && availableDays.size > 0 && selectedSlots.length > 0 && (
          <div className="stack-4">
            <div className="faint" style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              {selectedDay && DateTime.fromISO(selectedDay).setLocale("en-US").toFormat("cccc, LLLL d")}
            </div>
            <div className="stack-2">
              {selectedSlots.map((slot) => (
                <button
                  key={slot.start}
                  type="button"
                  className="btn-slot"
                  style={{ marginBottom: 0 }}
                  aria-pressed={selected?.start === slot.start}
                  onClick={() => onSelect(slot)}
                >
                  {formatSlotTime(slot.start, timezone)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
