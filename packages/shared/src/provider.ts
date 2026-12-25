import type { BusyInterval, IsoUtc } from "./types.js";

/** Identifies a calendar account to act against (provider-specific id + the host it belongs to). */
export interface ProviderAccount {
  /** the host (staff user) this account belongs to */
  hostId: string;
  /** provider's own account/calendar identifier (e.g. Graph user id or "me") */
  externalId: string;
  /** an access token valid for this call (the API layer refreshes/decrypts before calling) */
  accessToken: string;
}

export interface FreeBusyQuery {
  account: ProviderAccount;
  /** inclusive UTC window */
  start: IsoUtc;
  end: IsoUtc;
}

export interface CalendarEventInput {
  account: ProviderAccount;
  subject: string;
  /** UTC */
  start: IsoUtc;
  end: IsoUtc;
  /** invitee email — added as an attendee */
  attendeeEmail: string;
  attendeeName: string;
  /** extra required attendees beyond the primary invitee — e.g. group-poll yes-voters */
  additionalAttendees?: { name: string; email: string }[];
  body?: string;
  /** request a provider online meeting (e.g. Microsoft Teams) for this event */
  onlineMeeting?: boolean;
  /** free-form location string (Teams link / phone / address) */
  location?: string;
}

/** Opaque reference to an event created in an external calendar. */
export interface ExternalRef {
  hostId: string;
  /** provider mailbox/user id this event lives in (e.g. Graph UPN) — needed to address it for update/delete */
  externalId: string;
  provider: string;
  /** provider's event id */
  eventId: string;
  /** online meeting join URL, when the created event has one */
  joinUrl?: string;
}

/**
 * Port for a calendar backend. Implemented by provider-graph (M365) now,
 * and google/caldav later. Pure interface — no I/O assumptions beyond async.
 */
export interface CalendarProvider {
  readonly name: string;
  getFreeBusy(q: FreeBusyQuery): Promise<BusyInterval[]>;
  createEvent(e: CalendarEventInput): Promise<ExternalRef>;
  updateEvent(ref: ExternalRef, patch: Partial<Pick<CalendarEventInput, "start" | "end" | "subject">>): Promise<void>;
  deleteEvent(ref: ExternalRef): Promise<void>;
}
