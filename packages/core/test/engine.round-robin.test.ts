import { describe, it, expect } from "vitest";
import { computeSlots } from "../src/engine.js";
import type { ComputeSlotsInput, HostAvailability } from "@cadence/shared";

const h1: HostAvailability = {
  hostId: "h1", timezone: "UTC",
  weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }],
  overrides: [], busy: [],
};
const h2: HostAvailability = {
  hostId: "h2", timezone: "UTC",
  weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "11:00" }],
  overrides: [], busy: [],
};
const h3: HostAvailability = {
  hostId: "h3", timezone: "UTC",
  weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "12:00" }],
  overrides: [], busy: [],
};

const input: ComputeSlotsInput = {
  hosts: [h1, h2], policy: "ROUND_ROBIN",
  duration: 60, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 60,
  rangeStart: "2026-06-01T00:00:00.000Z", rangeEnd: "2026-06-02T00:00:00.000Z",
  now: "2026-05-01T00:00:00.000Z",
};

describe("computeSlots ROUND_ROBIN", () => {
  it("offers each distinct time once and alternates the assigned host", () => {
    const out = computeSlots(input);
    expect(out.map((s) => s.start)).toEqual([
      "2026-06-01T09:00:00.000Z",
      "2026-06-01T10:00:00.000Z",
    ]);
    // both hosts free for both slots; fairness alternates assignment
    expect(out.map((s) => s.hostIds[0])).toEqual(["h1", "h2"]);
  });

  it("seeds fairness from prior assignmentCounts (h1 already busier)", () => {
    const out = computeSlots({ ...input, assignmentCounts: { h1: 5, h2: 0 } });
    expect(out.map((s) => s.hostIds[0])).toEqual(["h2", "h2"]);
  });

  it("falls back to the only free host when the other is busy", () => {
    const busyH1 = { ...h1, busy: [{ start: "2026-06-01T09:00:00.000Z", end: "2026-06-01T10:00:00.000Z" }] };
    const out = computeSlots({ ...input, hosts: [busyH1, h2] });
    expect(out.find((s) => s.start === "2026-06-01T09:00:00.000Z")!.hostIds).toEqual(["h2"]);
  });

  it("distributes fairly across three hosts with equal availability", () => {
    // h1, h2, h3 all free 09:00-12:00 UTC on Monday → 3 slots at 09, 10, 11
    const threeHostInput: ComputeSlotsInput = {
      hosts: [
        { ...h1, weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "12:00" }] },
        { ...h2, weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "12:00" }] },
        h3,
      ],
      policy: "ROUND_ROBIN",
      duration: 60, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 60,
      rangeStart: "2026-06-01T00:00:00.000Z", rangeEnd: "2026-06-02T00:00:00.000Z",
      now: "2026-05-01T00:00:00.000Z",
    };
    const out = computeSlots(threeHostInput);
    // Three slots, one per host
    expect(out).toHaveLength(3);
    const assigned = out.map((s) => s.hostIds[0]);
    expect(assigned).toContain("h1");
    expect(assigned).toContain("h2");
    expect(assigned).toContain("h3");
    // Each host gets exactly one slot (fair distribution)
    expect(new Set(assigned).size).toBe(3);
    // Result is chronological
    expect(out[0]!.start).toBe("2026-06-01T09:00:00.000Z");
    expect(out[1]!.start).toBe("2026-06-01T10:00:00.000Z");
    expect(out[2]!.start).toBe("2026-06-01T11:00:00.000Z");
  });
});
