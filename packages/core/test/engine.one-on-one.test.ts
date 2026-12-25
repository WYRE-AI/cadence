import { describe, it, expect } from "vitest";
import { computeSlots } from "../src/engine.js";
import type { ComputeSlotsInput, HostAvailability } from "@cadence/shared";

const host: HostAvailability = {
  hostId: "h1",
  timezone: "America/New_York",
  weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }],
  overrides: [],
  busy: [{ start: "2026-06-01T13:30:00.000Z", end: "2026-06-01T14:00:00.000Z" }],
};

const base: ComputeSlotsInput = {
  hosts: [host],
  policy: "ONE_ON_ONE",
  duration: 30,
  bufferBefore: 0,
  bufferAfter: 0,
  minNotice: 0,
  granularity: 30,
  rangeStart: "2026-06-01T00:00:00.000Z",
  rangeEnd: "2026-06-02T00:00:00.000Z",
  now: "2026-05-01T00:00:00.000Z",
};

describe("computeSlots ONE_ON_ONE", () => {
  it("emits slots in the 9-11 EDT window minus the busy block", () => {
    // 09:00-11:00 EDT = 13:00-15:00 UTC; busy 13:30-14:00 removed.
    const out = computeSlots(base);
    expect(out.map((s) => s.start)).toEqual([
      "2026-06-01T13:00:00.000Z",
      "2026-06-01T14:00:00.000Z",
      "2026-06-01T14:30:00.000Z",
    ]);
    expect(out[0]!.hostIds).toEqual(["h1"]);
  });

  it("respects a buffer that widens the busy block", () => {
    const out = computeSlots({ ...base, bufferBefore: 30, bufferAfter: 0 });
    // busy 13:30-14:00 widened to 13:00-14:00 → 13:00 slot gone.
    expect(out.map((s) => s.start)).toEqual([
      "2026-06-01T14:00:00.000Z",
      "2026-06-01T14:30:00.000Z",
    ]);
  });

  it("applies minNotice relative to now", () => {
    const out = computeSlots({
      ...base,
      now: "2026-06-01T13:15:00.000Z",
      minNotice: 60, // earliest start 14:15
    });
    expect(out.map((s) => s.start)).toEqual(["2026-06-01T14:30:00.000Z"]);
  });
});
