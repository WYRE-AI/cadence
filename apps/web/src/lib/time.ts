import { DateTime } from "luxon";
import type { Slot } from "@cadence/shared";

export interface DayGroup {
  /** local date key "YYYY-MM-DD" */
  date: string;
  slots: Slot[];
}

export function defaultTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function groupSlotsByDay(slots: Slot[], tz: string): DayGroup[] {
  const byDay = new Map<string, Slot[]>();
  for (const s of [...slots].sort((a, b) => a.start.localeCompare(b.start))) {
    const dateKey = DateTime.fromISO(s.start, { zone: "utc" }).setZone(tz).toISODate()!;
    const arr = byDay.get(dateKey) ?? [];
    arr.push(s);
    byDay.set(dateKey, arr);
  }
  return [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, slots]) => ({ date, slots }));
}

export function formatSlotTime(startUtc: string, tz: string): string {
  return DateTime.fromISO(startUtc, { zone: "utc" })
    .setZone(tz)
    .setLocale("en-US")
    .toFormat("h:mm a");
}

export function formatDayHeading(dateKey: string): string {
  return DateTime.fromISO(dateKey).setLocale("en-US").toFormat("cccc, LLLL d");
}
