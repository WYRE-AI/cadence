import { describe, it, expect } from "vitest";
import { eventTypeInput } from "../src/schemas/admin.js";

const et = {
  slug: "demo", title: "Request a demo", policy: "ROUND_ROBIN" as const,
  durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30,
  capacity: null, location: { type: "teams" }, questions: [], maxPerDay: null, redirectUrl: null,
  workflows: [],
};

describe("eventTypeInput hostSlugs", () => {
  it("accepts hostSlugs for a ROUND_ROBIN event", () => {
    expect(eventTypeInput.parse({ ...et, hostSlugs: ["bob"] }).hostSlugs).toEqual(["bob"]);
  });

  it("accepts hostSlugs for a COLLECTIVE event", () => {
    expect(eventTypeInput.parse({ ...et, policy: "COLLECTIVE", hostSlugs: ["bob", "sam"] }).hostSlugs).toEqual(["bob", "sam"]);
  });

  it("leaves hostSlugs undefined when omitted", () => {
    expect(eventTypeInput.parse(et).hostSlugs).toBeUndefined();
  });

  it("rejects non-empty hostSlugs for a ONE_ON_ONE event with a clear message", () => {
    const res = eventTypeInput.safeParse({ ...et, policy: "ONE_ON_ONE", hostSlugs: ["bob"] });
    expect(res.success).toBe(false);
    if (!res.success) {
      const issue = res.error.issues.find((i) => i.path[0] === "hostSlugs");
      expect(issue?.message).toMatch(/only supported for ROUND_ROBIN and COLLECTIVE/);
    }
  });

  it("rejects non-empty hostSlugs for a GROUP event", () => {
    const res = eventTypeInput.safeParse({ ...et, policy: "GROUP", capacity: 5, hostSlugs: ["bob"] });
    expect(res.success).toBe(false);
  });

  it("accepts empty hostSlugs for a ONE_ON_ONE event", () => {
    expect(eventTypeInput.safeParse({ ...et, policy: "ONE_ON_ONE", hostSlugs: [] }).success).toBe(true);
  });

  it("rejects more than 10 hostSlugs", () => {
    const hostSlugs = Array.from({ length: 11 }, (_, i) => `host-${i}`);
    expect(eventTypeInput.safeParse({ ...et, hostSlugs }).success).toBe(false);
  });
});
