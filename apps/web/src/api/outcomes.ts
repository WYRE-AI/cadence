import { useMutation, useQueryClient } from "@tanstack/react-query";
import { UnauthorizedError } from "./admin.js";

/** A booking outcome a host can record for a past confirmed booking.
 *  Re-exported from the shared package so web callers have a single source. */
export type { BookingOutcome } from "@cadence/shared";
import type { BookingOutcome } from "@cadence/shared";

/**
 * A past confirmed booking as shown in the mark-outcome list. Matches the API's
 * `GET /v1/admin/bookings/past` row shape (see apps/api/src/services/outcomes.ts).
 */
export interface PastBooking {
  id: string;
  eventTypeTitle: string;
  inviteeName: string;
  startUtc: string;
}

/**
 * Record a booking outcome via `PATCH /v1/admin/bookings/:id/outcome`.
 * Lives in its own module (rather than the shared admin.ts client) to avoid
 * colliding with concurrent edits to that file. Returns nothing on success (204).
 */
export async function setOutcome(id: string, outcome: BookingOutcome, baseUrl = ""): Promise<void> {
  const res = await fetch(`${baseUrl}/v1/admin/bookings/${id}/outcome`, {
    method: "PATCH",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ outcome }),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) throw new Error(`request failed: ${res.status}`);
}

/** The shape of the client fn so callers (and tests) can inject a fake. */
export type SetOutcomeFn = (id: string, outcome: BookingOutcome) => Promise<void>;

/**
 * Mutation for recording a booking outcome. Invalidates the analytics and
 * bookings queries on success so the dashboard and any list refetch.
 */
export function useSetOutcome(setOutcomeFn: SetOutcomeFn = (id, outcome) => setOutcome(id, outcome)) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; outcome: BookingOutcome }) => setOutcomeFn(vars.id, vars.outcome),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "analytics"] });
      void qc.invalidateQueries({ queryKey: ["admin", "past-bookings"] });
    },
  });
}
