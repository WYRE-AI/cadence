import { DateTime } from "luxon";

export interface MonthCalendarProps {
  /** Start of the visible month, in the viewer's timezone. */
  month: DateTime;
  /** ISO "yyyy-mm-dd" keys (viewer tz) that have ≥1 opening. */
  availableDays: Set<string>;
  /** Currently selected day key, or null. */
  selectedDay: string | null;
  /** Today's ISO date (viewer tz); days before this are disabled. */
  minDay: string;
  onSelectDay: (day: string) => void;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  canGoPrev: boolean;
  canGoNext: boolean;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function MonthCalendar({
  month,
  availableDays,
  selectedDay,
  minDay,
  onSelectDay,
  onPrevMonth,
  onNextMonth,
  canGoPrev,
  canGoNext,
}: MonthCalendarProps) {
  const start = month.startOf("month");
  const daysInMonth = start.daysInMonth ?? 30;
  // Sunday-first grid: luxon weekday is 1=Mon..7=Sun → Sunday becomes 0 blanks offset.
  const leadingBlanks = start.weekday % 7;

  const cells: { key: string; date: DateTime }[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const date = start.set({ day: d });
    cells.push({ key: date.toISODate()!, date });
  }

  return (
    <div>
      <div className="row-between" style={{ marginBottom: "var(--s-4)" }}>
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous month"
          disabled={!canGoPrev}
          onClick={onPrevMonth}
          style={{ opacity: canGoPrev ? 1 : 0.35 }}
        >
          ‹
        </button>
        <div style={{ fontFamily: "var(--font-heading)", fontWeight: 600, fontSize: 16, color: "var(--fg)" }}>
          {start.setLocale("en-US").toFormat("LLLL yyyy")}
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next month"
          disabled={!canGoNext}
          onClick={onNextMonth}
          style={{ opacity: canGoNext ? 1 : 0.35 }}
        >
          ›
        </button>
      </div>

      <div
        role="grid"
        style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "var(--s-1)" }}
      >
        {WEEKDAYS.map((label) => (
          <div
            key={label}
            role="columnheader"
            style={{
              textAlign: "center",
              fontSize: 11,
              fontWeight: 700,
              textTransform: "uppercase",
              letterSpacing: "0.04em",
              color: "var(--fg-faint)",
              padding: "var(--s-1) 0",
            }}
          >
            {label}
          </div>
        ))}

        {Array.from({ length: leadingBlanks }).map((_, i) => (
          <div key={`blank-${i}`} data-blank="true" aria-hidden="true" />
        ))}

        {cells.map(({ key, date }) => {
          const isPast = key < minDay;
          const isOpen = availableDays.has(key) && !isPast;
          const isSelected = selectedDay === key;
          const label = `${date.setLocale("en-US").toFormat("LLLL d, yyyy")}${isOpen ? "" : ", no openings"}`;
          return (
            <div key={key} role="gridcell" aria-label={label}>
              <button
                type="button"
                className="btn-slot"
                disabled={!isOpen}
                aria-pressed={isSelected}
                onClick={() => onSelectDay(key)}
                style={{
                  margin: 0,
                  padding: "10px 0",
                  fontFamily: "var(--font-body)",
                  opacity: isOpen ? 1 : 0.4,
                  cursor: isOpen ? "pointer" : "default",
                }}
              >
                {date.day}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
