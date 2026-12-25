import { z } from "zod";

export const bookingPolicy = z.enum([
  "ONE_ON_ONE",
  "ROUND_ROBIN",
  "COLLECTIVE",
  "GROUP",
]);

const localTime = z.string().regex(/^\d{2}:\d{2}$/, "expected HH:MM");

export const dailyWindow = z.object({
  weekday: z.number().int().min(0).max(6),
  startLocal: localTime,
  endLocal: localTime,
});

export const busyInterval = z.object({
  start: z.string().datetime(),
  end: z.string().datetime(),
});

/**
 * Partial validation stub for the scalar fields of ComputeSlotsInput.
 *
 * NOTE: This schema intentionally omits the structured fields that exist on
 * the ComputeSlotsInput TypeScript type: `hosts`, `bookedCounts`, and
 * `assignmentCounts`. Fully modelling HostAvailability in Zod is Plan 2
 * scope, when the API layer is wired up. Until then this schema covers
 * edge/boundary validation of the scalar parameters only. A future author
 * adding API routes should extend this schema (or derive a new one) to
 * include those fields rather than relying on this stub for full input
 * validation.
 */
export const computeSlotsInput = z.object({
  policy: bookingPolicy,
  duration: z.number().int().positive(),
  bufferBefore: z.number().int().min(0),
  bufferAfter: z.number().int().min(0),
  minNotice: z.number().int().min(0),
  granularity: z.number().int().positive(),
  rangeStart: z.string().datetime(),
  rangeEnd: z.string().datetime(),
  now: z.string().datetime(),
  capacity: z.number().int().positive().optional(),
});

export const intakeQuestion = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    type: z.enum(["text", "textarea", "select"]),
    required: z.boolean(),
    options: z.array(z.string().min(1)).min(1).optional(),
  })
  .superRefine((q, ctx) => {
    if (q.type === "select" && !q.options?.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["options"],
        message: "select questions require options",
      });
    }
  });

export const answerInput = z.object({
  questionId: z.string().min(1),
  answer: z.string(),
});

export const workflowStep = z.object({
  id: z.string().min(1),
  offsetMin: z.number().int().min(-43200).max(43200),
  recipient: z.enum(["invitee", "host"]),
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(5000),
});

const httpsUrl = z
  .string()
  .url()
  .refine((u) => u.startsWith("https://"), {
    message: "url must be https",
  });

export const routingCondition = z.object({
  questionId: z.string().min(1),
  equals: z.string(),
});

// .strict() so a mixed-key destination (e.g. { eventTypeId, url }) is rejected at
// the admin boundary rather than silently persisting the stray field.
export const routingDestination = z.union([
  z.object({ eventTypeId: z.string().min(1) }).strict(),
  z.object({ url: httpsUrl }).strict(),
]);

export const routingRule = z.object({
  id: z.string().min(1),
  conditions: z.array(routingCondition),
  destination: routingDestination,
});

export const routingFallback = z.union([
  z.object({ url: httpsUrl }).strict(),
  z.object({ message: z.string().min(1) }).strict(),
]);
