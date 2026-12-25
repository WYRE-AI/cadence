import { describe, it, expect } from "vitest";
import { computeSlots } from "../src/engine.js";
import type { ComputeSlotsInput, HostAvailability } from "@cadence/shared";

const host: HostAvailability = {
  hostId: "h1", timezone: "UTC",
  weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }],
  overrides: [], busy: [],
};

const input: ComputeSlotsInput = {
  hosts: [host], policy: "GROUP",
  duration: 60, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 60,
  rangeStart: "2026-06-01T00:00:00.000Z", rangeEnd: "2026-06-02T00:00:00.000Z",
  now: "2026-05-01T00:00:00.000Z",
  capacity: 10,
};

describe("computeSlots GROUP", () => {
  it("reports remaining capacity per slot", () => {
    const out = computeSlots({ ...input, bookedCounts: { "2026-06-01T09:00:00.000Z": 3 } });
    const nine = out.find((s) => s.start === "2026-06-01T09:00:00.000Z")!;
    expect(nine.remaining).toBe(7);
    const ten = out.find((s) => s.start === "2026-06-01T10:00:00.000Z")!;
    expect(ten.remaining).toBe(10);
  });

  it("drops a slot that is at capacity", () => {
    const out = computeSlots({ ...input, bookedCounts: { "2026-06-01T09:00:00.000Z": 10 } });
    expect(out.map((s) => s.start)).toEqual(["2026-06-01T10:00:00.000Z"]);
  });
});
