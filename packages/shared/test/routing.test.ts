import { describe, it, expect } from "vitest";
import {
  routingCondition,
  routingDestination,
  routingRule,
  routingFallback,
} from "../src/schemas.js";

describe("routingCondition schema", () => {
  it("accepts a condition", () => {
    const c = { questionId: "q1", equals: "Enterprise" };
    expect(routingCondition.parse(c)).toEqual(c);
  });

  it("rejects an empty questionId", () => {
    const c = { questionId: "", equals: "Enterprise" };
    expect(routingCondition.safeParse(c).success).toBe(false);
  });
});

describe("routingDestination schema", () => {
  it("accepts an event-type destination", () => {
    const d = { eventTypeId: "et1" };
    expect(routingDestination.parse(d)).toEqual(d);
  });

  it("accepts an https url destination", () => {
    const d = { url: "https://example.com/contact" };
    expect(routingDestination.parse(d)).toEqual(d);
  });

  it("rejects a non-https url destination", () => {
    const d = { url: "http://example.com/contact" };
    expect(routingDestination.safeParse(d).success).toBe(false);
  });
});

describe("routingRule schema", () => {
  it("accepts a rule with conditions and a destination", () => {
    const r = {
      id: "r1",
      conditions: [{ questionId: "q1", equals: "Enterprise" }],
      destination: { eventTypeId: "et1" },
    };
    expect(routingRule.parse(r)).toEqual(r);
  });

  it("accepts a rule with no conditions", () => {
    const r = { id: "r2", conditions: [], destination: { url: "https://example.com" } };
    expect(routingRule.parse(r)).toEqual(r);
  });

  it("rejects an empty rule id", () => {
    const r = {
      id: "",
      conditions: [{ questionId: "q1", equals: "Enterprise" }],
      destination: { eventTypeId: "et1" },
    };
    expect(routingRule.safeParse(r).success).toBe(false);
  });
});

describe("routingFallback schema", () => {
  it("accepts an https url fallback", () => {
    const f = { url: "https://example.com/not-a-fit" };
    expect(routingFallback.parse(f)).toEqual(f);
  });

  it("accepts a message fallback", () => {
    const f = { message: "Sorry, we are not a fit." };
    expect(routingFallback.parse(f)).toEqual(f);
  });

  it("rejects an empty message fallback", () => {
    const f = { message: "" };
    expect(routingFallback.safeParse(f).success).toBe(false);
  });

  it("rejects a non-https url fallback", () => {
    const f = { url: "http://example.com/not-a-fit" };
    expect(routingFallback.safeParse(f).success).toBe(false);
  });
});
