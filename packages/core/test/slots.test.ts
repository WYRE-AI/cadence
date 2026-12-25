import { describe, it, expect } from "vitest";
import { DateTime } from "luxon";
import { sliceSlots } from "../src/slots.js";
import type { Interval } from "../src/intervals.js";

const iv = (s: string, e: string): Interval => ({
  start: DateTime.fromISO(s, { zone: "utc" }),
  end: DateTime.fromISO(e, { zone: "utc" }),
});

describe("sliceSlots", () => {
  it("produces 30-min slots stepped by 30 across a 2h window", () => {
    const out = sliceSlots([iv("2026-06-01T13:00Z", "2026-06-01T15:00Z")], {
      duration: 30,
      granularity: 30,
      minStart: DateTime.fromISO("2026-06-01T00:00Z", { zone: "utc" }),
    });
    expect(out.map((s) => s.start.toUTC().toISO())).toEqual([
      "2026-06-01T13:00:00.000Z",
      "2026-06-01T13:30:00.000Z",
      "2026-06-01T14:00:00.000Z",
      "2026-06-01T14:30:00.000Z",
    ]);
  });

  it("excludes slots that start before minStart (minNotice floor)", () => {
    const out = sliceSlots([iv("2026-06-01T13:00Z", "2026-06-01T14:00Z")], {
      duration: 30,
      granularity: 30,
      minStart: DateTime.fromISO("2026-06-01T13:30Z", { zone: "utc" }),
    });
    expect(out.map((s) => s.start.toUTC().toISO())).toEqual([
      "2026-06-01T13:30:00.000Z",
    ]);
  });

  it("does not emit a slot that would run past the window end", () => {
    const out = sliceSlots([iv("2026-06-01T13:00Z", "2026-06-01T13:45Z")], {
      duration: 30,
      granularity: 15,
      minStart: DateTime.fromISO("2026-06-01T00:00Z", { zone: "utc" }),
    });
    expect(out.map((s) => s.start.toUTC().toISO())).toEqual([
      "2026-06-01T13:00:00.000Z",
      "2026-06-01T13:15:00.000Z",
    ]);
  });
});
