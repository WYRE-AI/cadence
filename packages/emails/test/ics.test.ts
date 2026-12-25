import { describe, it, expect } from "vitest";
import { buildIcs } from "../src/ics.js";

const base = {
  uid: "booking-123",
  start: "2026-06-01T13:00:00.000Z",
  end: "2026-06-01T13:30:00.000Z",
  summary: "Intro Call",
  organizer: { name: "Alice", email: "alice@example.com" },
  attendee: { name: "Dana", email: "dana@example.com" },
};

describe("buildIcs", () => {
  it("builds a VEVENT REQUEST with UTC times, organizer, attendee, stable UID", () => {
    const ics = buildIcs({ ...base, method: "REQUEST" });
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("METHOD:REQUEST");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("UID:booking-123");
    expect(ics).toContain("DTSTART:20260601T130000Z");
    expect(ics).toContain("DTEND:20260601T133000Z");
    expect(ics).toContain("SUMMARY:Intro Call");
    expect(ics).toMatch(/ORGANIZER;CN=Alice:mailto:alice@example\.com/);
    expect(ics).toMatch(/ATTENDEE;[^:]*CN=Dana[^:]*:mailto:dana@example\.com/);
    expect(ics).toContain("END:VEVENT");
    expect(ics).toContain("END:VCALENDAR");
  });

  it("builds a CANCEL with STATUS:CANCELLED", () => {
    const ics = buildIcs({ ...base, method: "CANCEL" });
    expect(ics).toContain("METHOD:CANCEL");
    expect(ics).toContain("STATUS:CANCELLED");
  });

  it("escapes special characters in text fields per RFC5545", () => {
    const ics = buildIcs({ ...base, method: "REQUEST", summary: "Intro; with, chars\nand newline" });
    // commas and semicolons backslash-escaped, newline -> \n literal
    expect(ics).toContain("SUMMARY:Intro\\; with\\, chars\\nand newline");
  });
});
