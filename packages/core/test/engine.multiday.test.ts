import { describe, it, expect } from "vitest";
import { computeSlots } from "../src/engine.js";
import type { ComputeSlotsInput, HostAvailability } from "@cadence/shared";

// 2026-06-01 = Monday (Luxon weekday 1), 2026-06-02 = Tuesday (Luxon weekday 2)
const host: HostAvailability = {
  hostId: "h1",
  timezone: "UTC",
  weekly: [
    { weekday: 1, startLocal: "09:00", endLocal: "10:00" }, // Monday 09-10
    { weekday: 2, startLocal: "14:00", endLocal: "15:00" }, // Tuesday 14-15
  ],
  overrides: [],
  busy: [],
};

const base: ComputeSlotsInput = {
  hosts: [host],
  policy: "ONE_ON_ONE",
  duration: 60,
  bufferBefore: 0,
  bufferAfter: 0,
  minNotice: 0,
  granularity: 60,
  rangeStart: "2026-06-01T00:00:00.000Z",
  rangeEnd: "2026-06-03T00:00:00.000Z", // spans Mon + Tue
  now: "2026-05-01T00:00:00.000Z",
};

describe("computeSlots multi-day range", () => {
  it("produces slots for both days in chronological order", () => {
    const out = computeSlots(base);
    expect(out.map((s) => s.start)).toEqual([
      "2026-06-01T09:00:00.000Z", // Monday 09:00 UTC
      "2026-06-02T14:00:00.000Z", // Tuesday 14:00 UTC
    ]);
    expect(out.every((s) => s.hostIds[0] === "h1")).toBe(true);
  });
});
