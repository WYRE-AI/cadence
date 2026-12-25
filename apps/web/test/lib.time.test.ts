import { describe, it, expect } from "vitest";
import { groupSlotsByDay, formatSlotTime, defaultTimezone } from "../src/lib/time.js";
import type { Slot } from "@cadence/shared";

const slot = (start: string, end: string): Slot => ({ start, end, hostIds: ["h1"] });

describe("groupSlotsByDay", () => {
  it("buckets slots by calendar day in the given tz, sorted", () => {
    const slots: Slot[] = [
      slot("2026-06-01T13:00:00.000Z", "2026-06-01T13:30:00.000Z"),
      slot("2026-06-01T14:00:00.000Z", "2026-06-01T14:30:00.000Z"),
      slot("2026-06-02T13:00:00.000Z", "2026-06-02T13:30:00.000Z"),
    ];
    const days = groupSlotsByDay(slots, "America/New_York");
    expect(days).toHaveLength(2);
    expect(days[0]!.date).toBe("2026-06-01");
    expect(days[0]!.slots).toHaveLength(2);
    expect(days[1]!.date).toBe("2026-06-02");
  });

  it("assigns a slot to the correct local day when UTC and local differ", () => {
    const days = groupSlotsByDay([slot("2026-06-02T02:00:00.000Z", "2026-06-02T02:30:00.000Z")], "America/New_York");
    expect(days[0]!.date).toBe("2026-06-01");
  });
});

describe("formatSlotTime", () => {
  it("formats a UTC slot start as local time in the given tz", () => {
    expect(formatSlotTime("2026-06-01T13:00:00.000Z", "America/New_York")).toBe("9:00 AM");
  });
});

describe("defaultTimezone", () => {
  it("returns a non-empty IANA string", () => {
    expect(defaultTimezone().length).toBeGreaterThan(0);
  });
});
