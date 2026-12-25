import { describe, it, expect } from "vitest";
import { DateTime } from "luxon";
import { merge, subtract, intersect, type Interval } from "../src/intervals.js";

const iv = (s: string, e: string): Interval => ({
  start: DateTime.fromISO(s, { zone: "utc" }),
  end: DateTime.fromISO(e, { zone: "utc" }),
});
const show = (xs: Interval[]) =>
  xs.map((x) => [x.start.toISO(), x.end.toISO()]);

describe("merge", () => {
  it("combines overlapping and adjacent intervals", () => {
    const out = merge([
      iv("2026-06-01T09:00Z", "2026-06-01T10:00Z"),
      iv("2026-06-01T09:30Z", "2026-06-01T11:00Z"),
      iv("2026-06-01T11:00Z", "2026-06-01T12:00Z"),
    ]);
    expect(show(out)).toEqual([
      ["2026-06-01T09:00:00.000Z", "2026-06-01T12:00:00.000Z"],
    ]);
  });

  it("leaves disjoint intervals separate and sorted", () => {
    const out = merge([
      iv("2026-06-01T13:00Z", "2026-06-01T14:00Z"),
      iv("2026-06-01T09:00Z", "2026-06-01T10:00Z"),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]!.start.toISO()).toBe("2026-06-01T09:00:00.000Z");
  });
});

describe("subtract", () => {
  it("removes a busy block from the middle of a free window", () => {
    const out = subtract(
      [iv("2026-06-01T09:00Z", "2026-06-01T17:00Z")],
      [iv("2026-06-01T12:00Z", "2026-06-01T13:00Z")],
    );
    expect(show(out)).toEqual([
      ["2026-06-01T09:00:00.000Z", "2026-06-01T12:00:00.000Z"],
      ["2026-06-01T13:00:00.000Z", "2026-06-01T17:00:00.000Z"],
    ]);
  });

  it("drops a window fully covered by a busy block", () => {
    const out = subtract(
      [iv("2026-06-01T12:00Z", "2026-06-01T13:00Z")],
      [iv("2026-06-01T11:00Z", "2026-06-01T14:00Z")],
    );
    expect(out).toEqual([]);
  });

  it("handles unsorted and overlapping holes correctly", () => {
    // Free window: 09:00-17:00
    // Holes (out of order, overlapping): 13:00-14:30 and 12:00-13:30
    // Merged holes: 12:00-14:30
    // Expected result: 09:00-12:00 and 14:30-17:00
    const out = subtract(
      [iv("2026-06-01T09:00Z", "2026-06-01T17:00Z")],
      [
        iv("2026-06-01T13:00Z", "2026-06-01T14:30Z"),
        iv("2026-06-01T12:00Z", "2026-06-01T13:30Z"),
      ],
    );
    expect(show(out)).toEqual([
      ["2026-06-01T09:00:00.000Z", "2026-06-01T12:00:00.000Z"],
      ["2026-06-01T14:30:00.000Z", "2026-06-01T17:00:00.000Z"],
    ]);
  });
});

describe("intersect", () => {
  it("returns only time both sets share", () => {
    const out = intersect(
      [iv("2026-06-01T09:00Z", "2026-06-01T12:00Z")],
      [iv("2026-06-01T11:00Z", "2026-06-01T15:00Z")],
    );
    expect(show(out)).toEqual([
      ["2026-06-01T11:00:00.000Z", "2026-06-01T12:00:00.000Z"],
    ]);
  });
});
