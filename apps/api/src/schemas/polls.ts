import { z } from "zod";

export const createPollInput = z.object({
  eventTypeId: z.string().uuid(),
  title: z.string().min(1),
  options: z.array(z.object({ start: z.string().datetime(), end: z.string().datetime() })).min(2).max(20),
});
export type CreatePollInput = z.infer<typeof createPollInput>;

export const ballotInput = z.object({
  voterName: z.string().min(1),
  voterEmail: z.string().email(),
  votes: z.array(z.object({ optionId: z.string().uuid(), response: z.enum(["yes", "no", "maybe"]) })).min(1),
});
export type BallotInput = z.infer<typeof ballotInput>;

export const finalizeInput = z.object({ optionId: z.string().uuid() });
export type FinalizeInput = z.infer<typeof finalizeInput>;
