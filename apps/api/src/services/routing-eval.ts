import type { RoutingRule, RoutingDestination, RoutingFallback } from "@cadence/shared";

/**
 * Pure routing-rule evaluation. No DB, no I/O.
 *
 * Returns the destination of the first rule whose EVERY condition matches
 * (AND semantics: `answers[c.questionId] === c.equals`). If no rule matches,
 * returns the fallback, or `null` when there is no fallback.
 *
 * Order matters: rules are evaluated top-to-bottom and the first match wins,
 * even if a later rule would also match.
 */
export function evaluateRules(
  rules: RoutingRule[],
  fallback: RoutingFallback | null,
  answers: Record<string, string>,
): RoutingDestination | RoutingFallback | null {
  for (const rule of rules) {
    if (rule.conditions.every((c) => answers[c.questionId] === c.equals)) {
      return rule.destination;
    }
  }
  return fallback ?? null;
}
