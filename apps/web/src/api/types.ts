import type { Slot, IntakeQuestion, WorkflowStep, PublicRoutingForm, RoutingResult } from "@cadence/shared";
export type { Slot, IntakeQuestion, WorkflowStep, PublicRoutingForm, RoutingResult };

export interface AvailabilityResponse {
  slots: Slot[];
}

export interface PublicEventType {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  durationMinutes: number;
  location: { type?: string };
  questions: IntakeQuestion[];
  redirectUrl: string | null;
}

/** A confirmed booking resolved by its reschedule token — drives the reschedule
 *  page (load the event type's availability, show the current time). Mirrors the
 *  server's allowlist: no tokens, ownerId, or invitee PII. */
export interface BookingForReschedule {
  eventTypeId: string;
  eventSlug: string;
  userSlug: string;
  title: string;
  durationMinutes: number;
  start: string;
  end: string;
}

export interface CreateBookingRequest {
  eventTypeId: string;
  start: string;
  end: string;
  inviteeName: string;
  inviteeEmail: string;
  inviteeTimezone: string;
  notes?: string;
  answers?: { questionId: string; answer: string }[];
}

export interface BookingResult {
  id: string;
  rescheduleToken: string;
  cancelToken: string;
  hostIds: string[];
}

export type PollResponse = "yes" | "no" | "maybe";

export interface PollVoteSummary {
  name: string;
  response: string;
}

export interface PollOption {
  id: string;
  start: string;
  end: string;
  votes: PollVoteSummary[];
}

/** Invitee-facing poll — mirrors the server's PublicPoll (no voter emails). */
export interface PublicPoll {
  id: string;
  title: string;
  status: string; // 'open' | 'finalized' | 'cancelled'
  eventType: { title: string; durationMinutes: number; location: { type?: string } };
  options: PollOption[];
  winningOptionId: string | null;
}

export interface BallotRequest {
  voterName: string;
  voterEmail: string;
  votes: { optionId: string; response: PollResponse }[];
}
