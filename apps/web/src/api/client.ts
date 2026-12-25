import type { AvailabilityResponse, BallotRequest, BookingForReschedule, CreateBookingRequest, BookingResult, PublicEventType, PublicPoll, PublicRoutingForm, RoutingResult } from "./types.js";

export class SlotTakenError extends Error {
  constructor() { super("slot_taken"); this.name = "SlotTakenError"; }
}

export class PollClosedError extends Error {
  constructor() { super("poll_closed"); this.name = "PollClosedError"; }
}

export interface ApiClient {
  getAvailability(params: { eventTypeId: string; rangeStart: string; rangeEnd: string }): Promise<AvailabilityResponse>;
  getEventType(id: string): Promise<PublicEventType>;
  getEventTypeBySlug(userSlug: string, eventSlug: string): Promise<PublicEventType>;
  getBooking(token: string): Promise<BookingForReschedule>;
  createBooking(body: CreateBookingRequest): Promise<BookingResult>;
  reschedule(token: string, body: { start: string; end: string }): Promise<BookingResult>;
  cancel(token: string): Promise<void>;
  getPoll(id: string): Promise<PublicPoll>;
  castBallot(id: string, ballot: BallotRequest): Promise<void>;
  getRoutingForm(userSlug: string, formSlug: string): Promise<PublicRoutingForm>;
  evaluateRoutingForm(userSlug: string, formSlug: string, answers: { questionId: string; answer: string }[]): Promise<RoutingResult>;
  /** Fire-and-forget page-view beacon for conversion analytics. Never throws. */
  recordView(eventTypeId: string): Promise<void>;
}

export function httpApiClient(baseUrl = ""): ApiClient {
  const json = async (res: Response) => {
    if (res.status === 409) throw new SlotTakenError();
    if (!res.ok) throw new Error(`request failed: ${res.status}`);
    return res.status === 204 ? undefined : res.json();
  };
  return {
    async getAvailability({ eventTypeId, rangeStart, rangeEnd }) {
      const q = new URLSearchParams({ eventTypeId, rangeStart, rangeEnd });
      return json(await fetch(`${baseUrl}/v1/availability?${q}`));
    },
    async getEventType(id) {
      return json(await fetch(`${baseUrl}/v1/event-types/${id}`));
    },
    async getEventTypeBySlug(userSlug, eventSlug) {
      return json(await fetch(`${baseUrl}/v1/event-types/by-slug/${userSlug}/${eventSlug}`));
    },
    async getBooking(token) {
      return json(await fetch(`${baseUrl}/v1/bookings/${token}`));
    },
    async createBooking(body) {
      return json(await fetch(`${baseUrl}/v1/bookings`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
    },
    async reschedule(token, body) {
      return json(await fetch(`${baseUrl}/v1/bookings/${token}/reschedule`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
    },
    async cancel(token) {
      await json(await fetch(`${baseUrl}/v1/bookings/${token}/cancel`, { method: "POST" }));
    },
    async getPoll(id) {
      return json(await fetch(`${baseUrl}/v1/polls/${id}`));
    },
    async castBallot(id, ballot) {
      const res = await fetch(`${baseUrl}/v1/polls/${id}/votes`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ballot),
      });
      if (res.status === 409) throw new PollClosedError(); // poll closed, not slot taken
      if (!res.ok) throw new Error(`request failed: ${res.status}`);
    },
    async getRoutingForm(userSlug, formSlug) {
      return json(await fetch(`${baseUrl}/v1/routing-forms/by-slug/${userSlug}/${formSlug}`));
    },
    async evaluateRoutingForm(userSlug, formSlug, answers) {
      return json(await fetch(`${baseUrl}/v1/routing-forms/by-slug/${userSlug}/${formSlug}/evaluate`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers }),
      }));
    },
    async recordView(eventTypeId) {
      // Analytics must never break booking: swallow all failures.
      await fetch(`${baseUrl}/v1/event-types/${eventTypeId}/views`, { method: "POST" }).catch(() => {});
    },
  };
}
