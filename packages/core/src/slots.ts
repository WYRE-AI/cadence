import { DateTime } from "luxon";
import type { Interval } from "./intervals.js";

export interface SliceOptions {
  duration: number;    // minutes
  granularity: number; // minutes
  minStart: DateTime;  // earliest allowed slot start (UTC)
}

export interface RawSlot {
  start: DateTime;
  end: DateTime;
}

export function sliceSlots(windows: Interval[], opts: SliceOptions): RawSlot[] {
  const { duration, granularity, minStart } = opts;
  const out: RawSlot[] = [];
  for (const w of windows) {
    let cursor = w.start < minStart ? alignUp(minStart, w.start, granularity) : w.start;
    while (true) {
      const end = cursor.plus({ minutes: duration });
      if (end > w.end) break;
      out.push({ start: cursor, end });
      cursor = cursor.plus({ minutes: granularity });
    }
  }
  return out;
}

/** Smallest time >= target on the grid anchored at `anchor`, step `step` minutes. */
function alignUp(target: DateTime, anchor: DateTime, step: number): DateTime {
  const diffMin = target.diff(anchor, "minutes").minutes;
  const steps = Math.ceil(diffMin / step);
  return anchor.plus({ minutes: steps * step });
}
