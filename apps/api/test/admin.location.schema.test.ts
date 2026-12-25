import { describe, it, expect } from "vitest";
import { eventTypeInput } from "../src/schemas/admin.js";

const et = {
  slug: "demo", title: "Request a demo", policy: "ONE_ON_ONE" as const,
  durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30,
  capacity: null, location: { type: "phone" }, questions: [], maxPerDay: null, redirectUrl: null,
  workflows: [],
};

describe("eventTypeInput location", () => {
  it.each(["phone", "in-person", "teams", "google_meet", "zoom"] as const)(
    "accepts location type %s", (type) => {
      expect(eventTypeInput.parse({ ...et, location: { type } }).location.type).toBe(type);
    },
  );

  it("accepts an optional location value", () => {
    const parsed = eventTypeInput.parse({ ...et, location: { type: "in-person", value: "HQ, 4th floor" } });
    expect(parsed.location.value).toBe("HQ, 4th floor");
  });

  it("rejects a location type outside the enum", () => {
    expect(eventTypeInput.safeParse({ ...et, location: { type: "skype" } }).success).toBe(false);
    expect(eventTypeInput.safeParse({ ...et, location: { type: "" } }).success).toBe(false);
  });

  it("rejects a missing location type", () => {
    expect(eventTypeInput.safeParse({ ...et, location: {} }).success).toBe(false);
  });
});
