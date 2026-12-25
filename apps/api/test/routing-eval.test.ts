import { describe, it, expect } from "vitest";
import type { RoutingRule, RoutingFallback } from "@cadence/shared";
import { evaluateRules } from "../src/services/routing-eval.js";

const fallbackUrl: RoutingFallback = { url: "https://example.com/oops" };

describe("evaluateRules", () => {
  it("returns the destination of the first matching rule (first-match wins over a later match)", () => {
    const rules: RoutingRule[] = [
      { id: "r1", conditions: [{ questionId: "q1", equals: "yes" }], destination: { eventTypeId: "et-first" } },
      { id: "r2", conditions: [{ questionId: "q1", equals: "yes" }], destination: { eventTypeId: "et-second" } },
    ];
    expect(evaluateRules(rules, fallbackUrl, { q1: "yes" })).toEqual({ eventTypeId: "et-first" });
  });

  it("requires EVERY condition to match (AND semantics: one failing condition skips the rule)", () => {
    const rules: RoutingRule[] = [
      {
        id: "r1",
        conditions: [
          { questionId: "q1", equals: "yes" },
          { questionId: "q2", equals: "enterprise" },
        ],
        destination: { eventTypeId: "et-enterprise" },
      },
      {
        id: "r2",
        conditions: [{ questionId: "q1", equals: "yes" }],
        destination: { eventTypeId: "et-general" },
      },
    ];
    // q2 fails on r1 -> skip r1, fall through to r2 which matches
    expect(evaluateRules(rules, fallbackUrl, { q1: "yes", q2: "smb" })).toEqual({ eventTypeId: "et-general" });
    // both conditions of r1 match -> r1 wins
    expect(evaluateRules(rules, fallbackUrl, { q1: "yes", q2: "enterprise" })).toEqual({ eventTypeId: "et-enterprise" });
  });

  it("treats a missing answer as a non-match (undefined !== equals)", () => {
    const rules: RoutingRule[] = [
      { id: "r1", conditions: [{ questionId: "q1", equals: "yes" }], destination: { eventTypeId: "et-1" } },
    ];
    expect(evaluateRules(rules, fallbackUrl, {})).toEqual(fallbackUrl);
  });

  it("falls back when no rule matches", () => {
    const rules: RoutingRule[] = [
      { id: "r1", conditions: [{ questionId: "q1", equals: "yes" }], destination: { eventTypeId: "et-1" } },
    ];
    const fallbackMessage: RoutingFallback = { message: "Not a fit right now." };
    expect(evaluateRules(rules, fallbackMessage, { q1: "no" })).toEqual(fallbackMessage);
  });

  it("returns null when no rule matches and there is no fallback", () => {
    const rules: RoutingRule[] = [
      { id: "r1", conditions: [{ questionId: "q1", equals: "yes" }], destination: { eventTypeId: "et-1" } },
    ];
    expect(evaluateRules(rules, null, { q1: "no" })).toBeNull();
  });

  it("returns the fallback when the rules list is empty", () => {
    expect(evaluateRules([], fallbackUrl, { q1: "yes" })).toEqual(fallbackUrl);
  });

  it("returns null when rules are empty and there is no fallback", () => {
    expect(evaluateRules([], null, {})).toBeNull();
  });

  it("matches a url destination", () => {
    const rules: RoutingRule[] = [
      { id: "r1", conditions: [{ questionId: "q1", equals: "partner" }], destination: { url: "https://partners.example.com" } },
    ];
    expect(evaluateRules(rules, null, { q1: "partner" })).toEqual({ url: "https://partners.example.com" });
  });

  it("treats a rule with no conditions as an unconditional match (vacuous AND)", () => {
    const rules: RoutingRule[] = [
      { id: "catch-all", conditions: [], destination: { eventTypeId: "et-default" } },
    ];
    expect(evaluateRules(rules, fallbackUrl, {})).toEqual({ eventTypeId: "et-default" });
  });
});
