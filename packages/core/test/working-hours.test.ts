import { describe, it, expect } from "vitest";
import { DateTime } from "luxon";
import { expandFreeWindows } from "../src/working-hours.js";
import type { HostAvailability } from "@cadence/shared";

const host: HostAvailability = {
  hostId: "h1",
  timezone: "America/New_York",
  weekly: [
    { weekday: 1, startLocal: "09:00", endLocal: "17:00" }, // Monday
  ],
  overrides: [],
  busy: [],
};

describe("expandFreeWindows", () => {
  it("emits a host-local 9-5 window as the correct UTC interval (EDT = -4)", () => {
    // Monday 2026-06-01 is EDT. 09:00 EDT = 13:00 UTC, 17:00 EDT = 21:00 UTC.
    const out = expandFreeWindows(host, "2026-06-01T00:00Z", "2026-06-02T00:00Z");
    expect(out).toHaveLength(1);
    expect(out[0]!.start.toUTC().toISO()).toBe("2026-06-01T13:00:00.000Z");
    expect(out[0]!.end.toUTC().toISO()).toBe("2026-06-01T21:00:00.000Z");
  });

  it("honors a date override that blanks out the day (holiday)", () => {
    const withHoliday: HostAvailability = {
      ...host,
      overrides: [{ date: "2026-06-01", windows: [] }],
    };
    const out = expandFreeWindows(withHoliday, "2026-06-01T00:00Z", "2026-06-02T00:00Z");
    expect(out).toEqual([]);
  });

  it("subtracts busy blocks from the working window", () => {
    const busy: HostAvailability = {
      ...host,
      busy: [{ start: "2026-06-01T15:00:00.000Z", end: "2026-06-01T16:00:00.000Z" }],
    };
    const out = expandFreeWindows(busy, "2026-06-01T00:00Z", "2026-06-02T00:00Z");
    expect(out.map((i) => [i.start.toUTC().toISO(), i.end.toUTC().toISO()])).toEqual([
      ["2026-06-01T13:00:00.000Z", "2026-06-01T15:00:00.000Z"],
      ["2026-06-01T16:00:00.000Z", "2026-06-01T21:00:00.000Z"],
    ]);
  });
});

describe("expandFreeWindows DST", () => {
  it("uses EST (-5) offset for a January Monday", () => {
    const out = expandFreeWindows(host, "2026-01-05T00:00Z", "2026-01-06T00:00Z");
    // 2026-01-05 is a Monday in EST: 09:00 EST = 14:00 UTC.
    expect(out[0]!.start.toUTC().toISO()).toBe("2026-01-05T14:00:00.000Z");
  });
});
