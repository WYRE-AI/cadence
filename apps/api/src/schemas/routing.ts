import { z } from "zod";
import { schemas } from "@cadence/shared";

export const routingFormInput = z.object({
  slug: z.string().min(1).regex(/^[a-z0-9-]+$/, "lowercase letters, numbers, hyphens"),
  title: z.string().min(1),
  questions: z.array(schemas.intakeQuestion).default([]),
  rules: z.array(schemas.routingRule).default([]),
  fallback: schemas.routingFallback.nullable().default(null),
});
export type RoutingFormInput = z.infer<typeof routingFormInput>;

/** Public evaluate payload: the visitor's answers to the form's questions. */
export const evaluateInput = z.object({
  answers: z.array(schemas.answerInput),
});
export type EvaluateInput = z.infer<typeof evaluateInput>;
