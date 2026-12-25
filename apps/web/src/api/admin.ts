import type {
  BookingPolicy,
  DailyWindow,
  DateOverride,
  RoutingRule,
  RoutingFallback,
  ResolvedBranding,
  BrandingOverridesInput,
} from "@cadence/shared";
import type { IntakeQuestion, WorkflowStep } from "./types.js";
import type { PastBooking } from "./outcomes.js";

export interface Me { id: string; email: string; name: string; slug: string; authProvider?: string; }

export interface EventType {
  id: string; slug: string; title: string; description?: string | null; policy: BookingPolicy;
  durationMinutes: number; bufferBefore: number; bufferAfter: number; minNotice: number;
  granularity: number; maxPerDay: number | null; redirectUrl: string | null;
  capacity: number | null; location: { type: string; value?: string };
  questions: IntakeQuestion[];
  workflows: WorkflowStep[];
  /** Slugs of everyone hosting this event type, owner included. */
  hostSlugs?: string[];
}

export interface EventTypeInput {
  slug: string; title: string; description?: string; policy: BookingPolicy;
  durationMinutes: number; bufferBefore: number; bufferAfter: number; minNotice: number;
  granularity: number; maxPerDay: number | null; redirectUrl: string | null;
  capacity: number | null; location: { type: string; value?: string };
  questions: IntakeQuestion[];
  workflows: WorkflowStep[];
  /** Slugs of hosts to attach in addition to the owner (ROUND_ROBIN/COLLECTIVE only). */
  hostSlugs: string[];
}

/** A staff user, as listed by `GET /v1/admin/users` — the hosts picker's options. */
export interface StaffUser { id: string; slug: string; displayName: string; }

export interface AvailabilityData {
  timezone: string; weekly: DailyWindow[]; overrides: DateOverride[];
}

export type PollStatus = "open" | "finalized" | "cancelled";

export interface PollListItem {
  id: string; eventTypeId: string; title: string; status: PollStatus;
  winningOptionId: string | null; bookingId: string | null; createdAt: string;
  optionCount: number; voterCount: number;
}

export interface PollVote { name: string; email: string; response: "yes" | "no" | "maybe"; }

export interface PollOptionDetail { id: string; start: string; end: string; votes: PollVote[]; }

export interface PollDetailData {
  id: string; eventTypeId: string; title: string; status: PollStatus;
  winningOptionId: string | null; bookingId: string | null; createdAt: string;
  options: PollOptionDetail[];
}

export interface CreatePollInput {
  eventTypeId: string; title: string; options: { start: string; end: string }[];
}

export interface CreatedPoll {
  id: string; eventTypeId: string; title: string; status: PollStatus;
  options: { id: string; start: string; end: string }[];
}

/** A routing form as returned by the admin API (includes the owner-only rules/fallback). */
export interface RoutingForm {
  id: string; slug: string; title: string;
  questions: IntakeQuestion[];
  rules: RoutingRule[];
  fallback: RoutingFallback | null;
}

export interface RoutingFormInput {
  slug: string; title: string;
  questions: IntakeQuestion[];
  rules: RoutingRule[];
  fallback: RoutingFallback | null;
}

/** Booking totals by status over the analytics range (mirrors the API's `AnalyticsTotals`). */
export interface AnalyticsTotals {
  created: number; confirmed: number; cancelled: number; completed: number; no_show: number;
}
export interface AnalyticsDayCount { day: string; count: number; }
export interface AnalyticsEventTypeCount { eventTypeId: string; title: string; count: number; }
export interface AnalyticsHostCount { hostId: string; name: string; count: number; }

/** The `GET /v1/admin/analytics` response — small owner-scoped aggregates. */
export interface Analytics {
  range: { from: string; to: string };
  totals: AnalyticsTotals;
  byDay: AnalyticsDayCount[];
  byEventType: AnalyticsEventTypeCount[];
  byHost: AnalyticsHostCount[];
  cancellationRate: number | null;
  noShowRate: number | null;
  pollConversion: number | null;
  pageViews: number;
  viewConversion: number | null;
}

/** A connected calendar as returned by `GET /v1/admin/calendars` — never the tokens. */
export interface Calendar {
  id: string; provider: string; externalId: string; isPrimary: boolean;
}

/** The `GET /v1/admin/calendars` response: the host's connected calendars plus
 *  whether Google OAuth is configured server-side (gates the connect button)
 *  and whether Zoom S2S OAuth is (drives the location "(not configured)" hint). */
export interface CalendarsData {
  calendars: Calendar[];
  googleConfigured: boolean;
  zoomConfigured: boolean;
}

/** The body for `POST /v1/admin/calendars/caldav` — an app-password credential
 *  POST (no OAuth redirect). `calendarUrl` is optional (server picks the first). */
export interface CaldavConnectInput {
  serverUrl: string; username: string; appPassword: string; calendarUrl?: string;
}

export class UnauthorizedError extends Error {
  constructor() { super("unauthorized"); this.name = "UnauthorizedError"; }
}

export interface AdminApiClient {
  me(): Promise<Me>;
  listEventTypes(): Promise<EventType[]>;
  listUsers(): Promise<StaffUser[]>;
  createEventType(input: EventTypeInput): Promise<EventType>;
  updateEventType(id: string, input: EventTypeInput): Promise<EventType>;
  getAvailability(): Promise<AvailabilityData | null>;
  saveAvailability(input: AvailabilityData): Promise<void>;
  listPolls(): Promise<PollListItem[]>;
  getPoll(id: string): Promise<PollDetailData>;
  createPoll(input: CreatePollInput): Promise<CreatedPoll>;
  finalizePoll(id: string, optionId: string): Promise<void>;
  cancelPoll(id: string): Promise<void>;
  listRoutingForms(): Promise<RoutingForm[]>;
  getRoutingForm(id: string): Promise<RoutingForm>;
  createRoutingForm(input: RoutingFormInput): Promise<RoutingForm>;
  updateRoutingForm(id: string, input: RoutingFormInput): Promise<RoutingForm>;
  getAnalytics(from: string, to: string): Promise<Analytics>;
  listPastBookings(): Promise<PastBooking[]>;
  listCalendars(): Promise<CalendarsData>;
  disconnectCalendar(id: string): Promise<void>;
  setPrimaryCalendar(id: string): Promise<void>;
  /** Connect a CalDAV calendar via app password. Resolves on success; rejects with
   *  Error("caldav_connect_failed") when the server can't validate the credentials. */
  connectCaldav(input: CaldavConnectInput): Promise<Calendar>;
  /** The server route a "Connect Google Calendar" button navigates to (302s to Google). */
  googleConnectUrl(): string;
  getBranding(): Promise<ResolvedBranding>;
  saveBranding(input: BrandingOverridesInput): Promise<ResolvedBranding>;
  resetBranding(): Promise<ResolvedBranding>;
}

export function httpAdminClient(baseUrl = ""): AdminApiClient {
  const json = async (res: Response) => {
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(`request failed: ${res.status}`);
    return res.status === 204 ? undefined : res.json();
  };
  // Poll mutations need the server's error code ("slot_taken", "no_yes_votes",
  // "poll_closed") so the detail page can show a specific inline message.
  const jsonWithCode = async (res: Response) => {
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { error?: unknown } | null;
      const code = body && typeof body.error === "string" ? body.error : null;
      throw new Error(code ?? `request failed: ${res.status}`);
    }
    return res.status === 204 ? undefined : res.json();
  };
  const post = (path: string, body?: unknown) => fetch(`${baseUrl}${path}`, {
    method: "POST", credentials: "include",
    ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  return {
    async me() { return json(await fetch(`${baseUrl}/v1/auth/me`, { credentials: "include" })); },
    async listEventTypes() { return (await json(await fetch(`${baseUrl}/v1/admin/event-types`, { credentials: "include" }))).eventTypes; },
    async listUsers() { return (await json(await fetch(`${baseUrl}/v1/admin/users`, { credentials: "include" }))).users; },
    async createEventType(input) {
      return json(await fetch(`${baseUrl}/v1/admin/event-types`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }));
    },
    async updateEventType(id, input) {
      return json(await fetch(`${baseUrl}/v1/admin/event-types/${id}`, { method: "PUT", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }));
    },
    async getAvailability() { return (await json(await fetch(`${baseUrl}/v1/admin/availability`, { credentials: "include" }))).availability; },
    async saveAvailability(input) {
      await json(await fetch(`${baseUrl}/v1/admin/availability`, { method: "PUT", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }));
    },
    async listPolls() { return (await json(await fetch(`${baseUrl}/v1/admin/polls`, { credentials: "include" }))).polls; },
    async getPoll(id) { return json(await fetch(`${baseUrl}/v1/admin/polls/${id}`, { credentials: "include" })); },
    async createPoll(input) { return json(await post("/v1/admin/polls", input)); },
    async finalizePoll(id, optionId) { await jsonWithCode(await post(`/v1/admin/polls/${id}/finalize`, { optionId })); },
    async cancelPoll(id) { await jsonWithCode(await post(`/v1/admin/polls/${id}/cancel`)); },
    async listRoutingForms() { return (await json(await fetch(`${baseUrl}/v1/admin/routing-forms`, { credentials: "include" }))).routingForms; },
    async getRoutingForm(id) { return json(await fetch(`${baseUrl}/v1/admin/routing-forms/${id}`, { credentials: "include" })); },
    async createRoutingForm(input) {
      return json(await fetch(`${baseUrl}/v1/admin/routing-forms`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }));
    },
    async updateRoutingForm(id, input) {
      return json(await fetch(`${baseUrl}/v1/admin/routing-forms/${id}`, { method: "PUT", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }));
    },
    async getAnalytics(from, to) {
      const qs = new URLSearchParams({ from, to }).toString();
      return json(await fetch(`${baseUrl}/v1/admin/analytics?${qs}`, { credentials: "include" }));
    },
    async listPastBookings() {
      return (await json(await fetch(`${baseUrl}/v1/admin/bookings/past`, { credentials: "include" }))).bookings;
    },
    async listCalendars() { return json(await fetch(`${baseUrl}/v1/admin/calendars`, { credentials: "include" })); },
    async disconnectCalendar(id) {
      await json(await fetch(`${baseUrl}/v1/admin/calendars/${id}`, { method: "DELETE", credentials: "include" }));
    },
    async setPrimaryCalendar(id) {
      await json(await fetch(`${baseUrl}/v1/admin/calendars/${id}/primary`, { method: "PATCH", credentials: "include" }));
    },
    async connectCaldav(input) {
      // jsonWithCode surfaces the server's "caldav_connect_failed" code so the form
      // can show a specific inline error. The app password is sent, never echoed back.
      return (await jsonWithCode(await post("/v1/admin/calendars/caldav", input))).calendar;
    },
    googleConnectUrl() { return `${baseUrl}/v1/admin/calendars/google/connect`; },
    async getBranding() {
      return json(await fetch(`${baseUrl}/v1/branding`, { credentials: "include" }));
    },
    async saveBranding(input) {
      return json(await fetch(`${baseUrl}/v1/admin/branding`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      }));
    },
    async resetBranding() {
      return json(await fetch(`${baseUrl}/v1/admin/branding`, {
        method: "DELETE",
        credentials: "include",
      }));
    },
  };
}
