import { z } from "zod";
import { schemas } from "@cadence/shared";

const localTime = z.string().regex(/^\d{2}:\d{2}$/, "expected HH:MM");

export const eventTypeInput = z.object({
  slug: z.string().min(1).regex(/^[a-z0-9-]+$/, "lowercase letters, numbers, hyphens"),
  title: z.string().min(1),
  description: z.string().optional(),
  policy: z.enum(["ONE_ON_ONE", "ROUND_ROBIN", "COLLECTIVE", "GROUP"]),
  durationMinutes: z.number().int().positive(),
  bufferBefore: z.number().int().min(0).default(0),
  bufferAfter: z.number().int().min(0).default(0),
  minNotice: z.number().int().min(0).default(0),
  granularity: z.number().int().positive().default(30),
  capacity: z.number().int().positive().nullable().default(null),
  maxPerDay: z.number().int().positive().nullable().default(null),
  redirectUrl: z.string().url().refine((u) => u.startsWith("https://"), "must be https").nullable().default(null),
  location: z.object({
    type: z.enum(["phone", "in-person", "teams", "google_meet", "zoom"]),
    value: z.string().optional(),
  }),
  questions: z.array(schemas.intakeQuestion).default([]),
  workflows: z.array(schemas.workflowStep).max(10).default([]),
  /** Slugs of users to attach as hosts IN ADDITION to the owner (owner is always a host). */
  hostSlugs: z.array(z.string()).max(10).optional(),
}).superRefine((val, ctx) => {
  if (val.policy === "GROUP" && val.capacity == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["capacity"], message: "capacity is required for GROUP events" });
  }
  if ((val.policy === "ONE_ON_ONE" || val.policy === "GROUP") && (val.hostSlugs?.length ?? 0) > 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["hostSlugs"], message: "additional hosts are only supported for ROUND_ROBIN and COLLECTIVE events" });
  }
  // Duplicate step ids would collapse to one BullMQ jobId and silently never send.
  if (new Set(val.workflows.map((w) => w.id)).size !== val.workflows.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["workflows"], message: "workflow step ids must be unique" });
  }
});
export type EventTypeInput = z.infer<typeof eventTypeInput>;

export const availabilityInput = z.object({
  timezone: z.string().min(1),
  weekly: z.array(z.object({
    weekday: z.number().int().min(0).max(6),
    startLocal: localTime,
    endLocal: localTime,
  })),
  overrides: z.array(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    windows: z.array(z.object({ startLocal: localTime, endLocal: localTime })),
  })).default([]),
});
export type AvailabilityInput = z.infer<typeof availabilityInput>;
