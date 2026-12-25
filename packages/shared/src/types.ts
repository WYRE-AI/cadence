/** All instants are ISO-8601 UTC strings at type boundaries. */
export type IsoUtc = string;

export type BookingPolicy =
  | "ONE_ON_ONE"
  | "ROUND_ROBIN"
  | "COLLECTIVE"
  | "GROUP";

/**
 * Allowed values for the free-text `bookings.status` column.
 * `confirmed`/`cancelled` are set by the booking lifecycle; `completed`/`no_show`
 * are outcome statuses a host marks on a past booking (see migration 0011).
 */
export type BookingStatus = "confirmed" | "cancelled" | "completed" | "no_show";

/** The runtime-checkable set of allowed booking statuses. */
export const BOOKING_STATUSES: readonly BookingStatus[] = [
  "confirmed",
  "cancelled",
  "completed",
  "no_show",
] as const;

/** Outcome statuses a host can mark on a past `confirmed` booking. */
export type BookingOutcome = "completed" | "no_show";

/** A busy block on a host's calendar (UTC). */
export interface BusyInterval {
  start: IsoUtc;
  end: IsoUtc;
}

/** One day's working window, expressed in the host's local timezone. */
export interface DailyWindow {
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  /** "09:00" local */
  startLocal: string;
  /** "17:00" local */
  endLocal: string;
}

/** A specific-date override (holiday = empty windows; special hours = windows). */
export interface DateOverride {
  /** "2026-12-25" */
  date: string;
  windows: { startLocal: string; endLocal: string }[];
}

export interface HostAvailability {
  hostId: string;
  /** IANA tz, e.g. "America/New_York" */
  timezone: string;
  weekly: DailyWindow[];
  overrides: DateOverride[];
  busy: BusyInterval[];
}

export interface ComputeSlotsInput {
  hosts: HostAvailability[];
  policy: BookingPolicy;
  /** minutes */
  duration: number;
  bufferBefore: number;
  bufferAfter: number;
  /** earliest bookable lead time, minutes from `now` */
  minNotice: number;
  /** slot step in minutes (e.g. 15) */
  granularity: number;
  /** inclusive UTC range to search */
  rangeStart: IsoUtc;
  rangeEnd: IsoUtc;
  /** "now" for minNotice math (injected for deterministic tests) */
  now: IsoUtc;
  /** GROUP only: capacity per slot, and existing booking counts keyed by slot start */
  capacity?: number;
  bookedCounts?: Record<IsoUtc, number>;
  /** ROUND_ROBIN only: prior assignment counts per hostId, for fairness */
  assignmentCounts?: Record<string, number>;
}

export interface Slot {
  start: IsoUtc;
  end: IsoUtc;
  /** host(s) the slot resolves to (one for 1:1/round-robin/group, many for collective) */
  hostIds: string[];
  /** GROUP only: remaining capacity */
  remaining?: number;
}

export type IntakeQuestionType = "text" | "textarea" | "select";

/** A custom intake question shown on the booking form. */
export interface IntakeQuestion {
  id: string;
  label: string;
  type: IntakeQuestionType;
  required: boolean;
  /** select only */
  options?: string[];
}

/** An invitee's answer to a single intake question. */
export interface AnswerInput {
  questionId: string;
  answer: string;
}

export type WorkflowRecipient = "invitee" | "host";

/** A timed, token-templated workflow email attached to an event type. */
export interface WorkflowStep {
  id: string;
  /** minutes relative to booking start: negative = before, positive = after */
  offsetMin: number;
  recipient: WorkflowRecipient;
  subject: string;
  body: string;
}

/** One condition in a routing rule: an answer must equal a value. */
export interface RoutingCondition {
  questionId: string;
  equals: string;
}

/** Where a matched routing rule sends the visitor (one of the form owner's event types, or an external URL). */
export type RoutingDestination = { eventTypeId: string } | { url: string };

/** An ordered routing rule: all conditions (AND) must match for the destination to win. */
export interface RoutingRule {
  id: string;
  conditions: RoutingCondition[];
  destination: RoutingDestination;
}

/** What happens when no rule matches: redirect to a URL, or show a "not a fit" message. */
export type RoutingFallback = { url: string } | { message: string };

/** The server-resolved outcome of evaluating a routing form against a visitor's answers. */
export type RoutingResult =
  | { kind: "event-type"; eventTypeId: string; slug: string }
  | { kind: "url"; url: string }
  | { kind: "message"; text: string };

/** The public (rules-free) shape of a routing form sent to the client. */
export interface PublicRoutingForm {
  id: string;
  slug: string;
  title: string;
  questions: IntakeQuestion[];
}
