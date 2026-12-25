import { z } from "zod";

/** Maximum span (inclusive) an analytics range may cover, in days — bounds scan cost. */
export const MAX_RANGE_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Validated analytics range. `from`/`to` are ISO date(-time) strings; both default
 * to the last 30 days when omitted. The refinement rejects an inverted range
 * (`from` after `to`) and an oversized one (span > {@link MAX_RANGE_DAYS}).
 */
export const analyticsQuery = z
  .object({
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .transform((q) => {
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * DAY_MS);
    return { from, to };
  })
  .refine((r) => r.from.getTime() <= r.to.getTime(), {
    message: "`from` must not be after `to`",
  })
  .refine((r) => r.to.getTime() - r.from.getTime() <= MAX_RANGE_DAYS * DAY_MS, {
    message: `range must not exceed ${MAX_RANGE_DAYS} days`,
  });

/** The resolved range passed to the analytics service. */
export type AnalyticsRange = z.infer<typeof analyticsQuery>;
