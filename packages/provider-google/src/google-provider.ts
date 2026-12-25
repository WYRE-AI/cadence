import type {
  CalendarProvider,
  CalendarEventInput,
  ExternalRef,
  FreeBusyQuery,
  BusyInterval,
} from "@cadence/shared";

const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3";

export interface GoogleProviderOptions {
  /** injectable fetch for tests; defaults to the global fetch */
  fetchImpl?: typeof fetch;
  /** returns a fresh Google access token for the account (the API layer refreshes/decrypts before calling) */
  getAccessToken: () => Promise<string>;
}

/** A single busy block from the Google freeBusy response. */
interface GoogleBusy {
  start: string;
  end: string;
}

/** The freeBusy response shape we consume. */
interface FreeBusyResponse {
  calendars?: Record<string, { busy?: GoogleBusy[] }>;
}

/** One entry point on a Google conferenceData (we look for the video link). */
interface GoogleEntryPoint {
  entryPointType?: string;
  uri?: string;
}

/** The fields of a Google event we read back after create. */
interface GoogleEventResponse {
  id: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: GoogleEntryPoint[] };
}

/**
 * Google Calendar provider. Talks to the two REST endpoints we need
 * (`POST /freeBusy` and `POST/PATCH/DELETE /calendars/{calendarId}/events`)
 * via raw `fetch` — no `googleapis` SDK. `fetchImpl` and `getAccessToken`
 * are injectable so the contract tests run with zero live Google access.
 */
export class GoogleProvider implements CalendarProvider {
  readonly name = "google";
  private readonly doFetch: typeof fetch;
  private readonly getAccessToken: () => Promise<string>;

  constructor(opts: GoogleProviderOptions) {
    this.doFetch = opts.fetchImpl ?? fetch;
    this.getAccessToken = opts.getAccessToken;
  }

  private async authHeaders(): Promise<Record<string, string>> {
    const token = await this.getAccessToken();
    return {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };
  }

  async getFreeBusy(q: FreeBusyQuery): Promise<BusyInterval[]> {
    const res = await this.doFetch(`${CALENDAR_BASE}/freeBusy`, {
      method: "POST",
      headers: await this.authHeaders(),
      body: JSON.stringify({
        timeMin: q.start,
        timeMax: q.end,
        items: [{ id: q.account.externalId }],
      }),
    });
    if (!res.ok) throw new Error(`freeBusy failed: ${res.status}`);
    const json = (await res.json()) as FreeBusyResponse;
    const busy = json.calendars?.[q.account.externalId]?.busy ?? [];
    return busy.map((b) => ({ start: b.start, end: b.end }));
  }

  async createEvent(e: CalendarEventInput): Promise<ExternalRef> {
    const calendarId = e.account.externalId;
    const body: Record<string, unknown> = {
      summary: e.subject,
      start: { dateTime: e.start, timeZone: "UTC" },
      end: { dateTime: e.end, timeZone: "UTC" },
      attendees: [
        { email: e.attendeeEmail, displayName: e.attendeeName },
        ...(e.additionalAttendees ?? []).map((a) => ({ email: a.email, displayName: a.name })),
      ],
      ...(e.body ? { description: e.body } : {}),
      ...(e.location ? { location: e.location } : {}),
      ...(e.onlineMeeting
        ? {
            conferenceData: {
              createRequest: {
                requestId: cryptoRandomId(),
                conferenceSolutionKey: { type: "hangoutsMeet" },
              },
            },
          }
        : {}),
    };
    const url = new URL(`${CALENDAR_BASE}/calendars/${encodeURIComponent(calendarId)}/events`);
    if (e.onlineMeeting) url.searchParams.set("conferenceDataVersion", "1");
    const res = await this.doFetch(url.toString(), {
      method: "POST",
      headers: await this.authHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`createEvent failed: ${res.status}`);
    const json = (await res.json()) as GoogleEventResponse;
    const joinUrl =
      json.hangoutLink ??
      json.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;
    return {
      hostId: e.account.hostId,
      externalId: calendarId,
      provider: this.name,
      eventId: json.id,
      ...(joinUrl ? { joinUrl } : {}),
    };
  }

  async updateEvent(
    ref: ExternalRef,
    patch: Partial<Pick<CalendarEventInput, "start" | "end" | "subject">>,
  ): Promise<void> {
    const body: Record<string, unknown> = {};
    if (patch.subject !== undefined) body.summary = patch.subject;
    if (patch.start !== undefined) body.start = { dateTime: patch.start, timeZone: "UTC" };
    if (patch.end !== undefined) body.end = { dateTime: patch.end, timeZone: "UTC" };
    const res = await this.doFetch(
      `${CALENDAR_BASE}/calendars/${encodeURIComponent(ref.externalId)}/events/${encodeURIComponent(ref.eventId)}`,
      { method: "PATCH", headers: await this.authHeaders(), body: JSON.stringify(body) },
    );
    if (!res.ok) throw new Error(`updateEvent failed: ${res.status}`);
  }

  async deleteEvent(ref: ExternalRef): Promise<void> {
    const res = await this.doFetch(
      `${CALENDAR_BASE}/calendars/${encodeURIComponent(ref.externalId)}/events/${encodeURIComponent(ref.eventId)}`,
      { method: "DELETE", headers: await this.authHeaders() },
    );
    // 404/410 → the event is already gone; treat as success.
    if (res.ok || res.status === 404 || res.status === 410) return;
    throw new Error(`deleteEvent failed: ${res.status}`);
  }
}

/** A unique id for the conferenceData createRequest (no live entropy needed for tests to assert presence). */
function cryptoRandomId(): string {
  return globalThis.crypto.randomUUID();
}
