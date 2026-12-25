import { describe, it, expect } from "vitest";
import { computeSlots } from "../src/engine.js";
import type { ComputeSlotsInput, HostAvailability } from "@cadence/shared";

const h1: HostAvailability = {
  hostId: "h1",
  timezone: "UTC",
  weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "12:00" }],
  overrides: [],
  busy: [],
};
const h2: HostAvailability = {
  hostId: "h2",
  timezone: "UTC",
  weekly: [{ weekday: 1, startLocal: "10:00", endLocal: "14:00" }],
  overrides: [],
  busy: [],
};

const input: ComputeSlotsInput = {
  hosts: [h1, h2],
  policy: "COLLECTIVE",
  duration: 60,
  bufferBefore: 0,
  bufferAfter: 0,
  minNotice: 0,
  granularity: 60,
  rangeStart: "2026-06-01T00:00:00.000Z",
  rangeEnd: "2026-06-02T00:00:00.000Z",
  now: "2026-05-01T00:00:00.000Z",
};

describe("computeSlots COLLECTIVE", () => {
  it("only offers the overlap window (10:00-12:00 UTC) with both hosts", () => {
    const out = computeSlots(input);
    expect(out.map((s) => s.start)).toEqual([
      "2026-06-01T10:00:00.000Z",
      "2026-06-01T11:00:00.000Z",
    ]);
    expect(out[0]!.hostIds.sort()).toEqual(["h1", "h2"]);
  });

  it("offers nothing when a host's busy block kills the overlap", () => {
    const busyH2 = { ...h2, busy: [{ start: "2026-06-01T10:00:00.000Z", end: "2026-06-01T12:00:00.000Z" }] };
    const out = computeSlots({ ...input, hosts: [h1, busyH2] });
    expect(out).toEqual([]);
  });
});
