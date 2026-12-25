import { useEffect, useRef, useState } from "react";
import type { DailyWindow } from "@cadence/shared";
import { CopyIcon } from "./icons.js";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DEFAULT_START = "09:00";
const DEFAULT_END = "17:00";

export interface WeeklyHoursProps {
  value: DailyWindow[];
  onChange: (next: DailyWindow[]) => void;
}

const TIME_INPUT_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontVariantNumeric: "tabular-nums",
  fontSize: 14,
  padding: "7px 10px",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-md)",
  color: "var(--fg)",
  background: "var(--surface)",
};

/**
 * Popover anchored under a day's Copy button: a checkbox per *other* weekday
 * (default unchecked) plus Apply/Cancel. Closes on outside-click or Escape.
 * `onApply` receives the chosen target weekdays; the parent does the copy.
 */
function CopyMenu({ sourceLabel, sourceWeekday, onApply, onClose }: {
  sourceLabel: string;
  sourceWeekday: number;
  onApply: (targets: number[]) => void;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  function toggle(weekday: number) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(weekday)) next.delete(weekday);
      else next.add(weekday);
      return next;
    });
  }

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`Copy ${sourceLabel} hours to other days`}
      className="card"
      style={{
        position: "absolute", top: "calc(100% + 4px)", right: 0, zIndex: 20,
        width: 200, padding: "var(--s-3)", boxShadow: "var(--shadow-md)",
      }}
    >
      <div className="faint" style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "var(--s-2)" }}>
        Copy to
      </div>
      <div className="stack-2">
        {DAYS.map((label, weekday) =>
          weekday === sourceWeekday ? null : (
            <label key={weekday} className="row" style={{ gap: "var(--s-2)", fontSize: 14, color: "var(--fg)" }}>
              <input
                type="checkbox"
                aria-label={`copy to ${label}`}
                checked={checked.has(weekday)}
                onChange={() => toggle(weekday)}
                style={{ width: "auto" }}
              />
              {label}
            </label>
          ),
        )}
      </div>
      <div className="row" style={{ gap: "var(--s-2)", marginTop: "var(--s-3)" }}>
        <button type="button" className="btn-primary" disabled={checked.size === 0} onClick={() => onApply([...checked])}>
          Apply
        </button>
        <button type="button" className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function WeeklyHours({ value, onChange }: WeeklyHoursProps) {
  const byDay = new Map(value.map((w) => [w.weekday, w]));
  const [openCopyFor, setOpenCopyFor] = useState<number | null>(null);

  function setDay(weekday: number, window: DailyWindow | null) {
    const next = value.filter((w) => w.weekday !== weekday);
    if (window) next.push(window);
    next.sort((a, b) => a.weekday - b.weekday);
    onChange(next);
  }

  /** Copy the source day's window onto each checked target day (enabling it),
   *  overwriting any existing target window. Source + unchecked days are left
   *  untouched, and the whole change goes out as a single onChange. */
  function applyCopy(sourceWeekday: number, targets: number[]) {
    const src = byDay.get(sourceWeekday);
    setOpenCopyFor(null);
    if (!src || targets.length === 0) return;
    const targetSet = new Set(targets);
    const next = value.filter((w) => !targetSet.has(w.weekday)); // drop existing target windows (keeps source)
    for (const t of targets) {
      next.push({ weekday: t, startLocal: src.startLocal, endLocal: src.endLocal });
    }
    next.sort((a, b) => a.weekday - b.weekday);
    onChange(next);
  }

  return (
    <div className="stack-2">
      {DAYS.map((label, weekday) => {
        const win = byDay.get(weekday);
        const enabled = !!win;
        return (
          <div
            key={weekday}
            className="row"
            style={{
              gap: "var(--s-4)",
              padding: "var(--s-2) 0",
              borderBottom: weekday < DAYS.length - 1 ? "1px solid var(--border)" : undefined,
            }}
          >
            <label
              className="row"
              style={{ width: 160, gap: "var(--s-2)", fontWeight: 600, color: "var(--fg)" }}
            >
              <input
                type="checkbox"
                aria-label={`enable ${label}`}
                checked={enabled}
                onChange={(e) =>
                  setDay(
                    weekday,
                    e.target.checked
                      ? { weekday, startLocal: DEFAULT_START, endLocal: DEFAULT_END }
                      : null,
                  )
                }
              />
              {label}
            </label>
            {enabled && win ? (
              <div className="row" style={{ gap: "var(--s-2)" }}>
                <input
                  aria-label={`${label} start`}
                  type="time"
                  value={win.startLocal}
                  style={TIME_INPUT_STYLE}
                  onChange={(e) => setDay(weekday, { ...win, startLocal: e.target.value })}
                />
                <span className="muted">to</span>
                <input
                  aria-label={`${label} end`}
                  type="time"
                  value={win.endLocal}
                  style={TIME_INPUT_STYLE}
                  onChange={(e) => setDay(weekday, { ...win, endLocal: e.target.value })}
                />
              </div>
            ) : (
              <span className="faint" style={{ fontSize: 13 }}>
                Unavailable
              </span>
            )}
            {enabled && (
              <div style={{ position: "relative", marginLeft: "auto" }}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`copy ${label} hours`}
                  title={`Copy ${label}'s hours to other days`}
                  onClick={() => setOpenCopyFor(openCopyFor === weekday ? null : weekday)}
                >
                  <CopyIcon size={15} />
                </button>
                {openCopyFor === weekday && (
                  <CopyMenu
                    sourceLabel={label}
                    sourceWeekday={weekday}
                    onApply={(targets) => applyCopy(weekday, targets)}
                    onClose={() => setOpenCopyFor(null)}
                  />
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
