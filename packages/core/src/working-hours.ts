import { DateTime } from "luxon";
import type { HostAvailability, IsoUtc } from "@cadence/shared";
import { subtract, type Interval } from "./intervals.js";

function toUtcInterval(
  dayLocal: DateTime,
  startLocal: string,
  endLocal: string,
): Interval {
  const [sh, sm] = startLocal.split(":").map(Number) as [number, number];
  const [eh, em] = endLocal.split(":").map(Number) as [number, number];
  return {
    start: dayLocal.set({ hour: sh, minute: sm, second: 0, millisecond: 0 }).toUTC(),
    end: dayLocal.set({ hour: eh, minute: em, second: 0, millisecond: 0 }).toUTC(),
  };
}

/** Concrete UTC free windows for a host across [rangeStart, rangeEnd). */
export function expandFreeWindows(
  host: HostAvailability,
  rangeStart: IsoUtc,
  rangeEnd: IsoUtc,
): Interval[] {
  const start = DateTime.fromISO(rangeStart, { zone: "utc" });
  const end = DateTime.fromISO(rangeEnd, { zone: "utc" });
  const overrides = new Map(host.overrides.map((o) => [o.date, o.windows]));

  const windows: Interval[] = [];
  // Iterate calendar days in the host's tz so weekday/override keys are local.
  let cursor = start.setZone(host.timezone).startOf("day");
  const localEnd = end.setZone(host.timezone);
  while (cursor < localEnd) {
    const dateKey = cursor.toISODate()!;
    const override = overrides.get(dateKey);
    const dayWindows = override
      ? override
      : host.weekly
          .filter((w) => w.weekday === cursor.weekday % 7)
          .map((w) => ({ startLocal: w.startLocal, endLocal: w.endLocal }));
    for (const w of dayWindows) {
      windows.push(toUtcInterval(cursor, w.startLocal, w.endLocal));
    }
    cursor = cursor.plus({ days: 1 });
  }

  const busy: Interval[] = host.busy.map((b) => ({
    start: DateTime.fromISO(b.start, { zone: "utc" }),
    end: DateTime.fromISO(b.end, { zone: "utc" }),
  }));
  return subtract(windows, busy);
}
