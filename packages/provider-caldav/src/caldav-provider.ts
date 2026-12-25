import { DAVClient } from "tsdav";
import type { DAVCalendar, DAVCalendarObject } from "tsdav";
import type {
  BusyInterval,
  CalendarEventInput,
  CalendarProvider,
  ExternalRef,
  FreeBusyQuery,
} from "@cadence/shared";

/**
 * The narrow slice of a tsdav DAV client this provider drives. Declaring it
 * explicitly (rather than depending on tsdav's full `DAVClient` surface) keeps
 * the contract tests honest: a fake only has to implement these four methods,
 * and no live CalDAV server is ever touched.
 */
export interface DavClientLike {
  /** Run the calendar-query report for a time range and return the matching objects (each `.data` is an iCal string). */
  fetchCalendarObjects(params: {
    calendar: DAVCalendar;
    timeRange?: { start: string; end: string };
  }): Promise<DAVCalendarObject[]>;
  /** PUT a new calendar object (the iCal VEVENT) to a fresh URL in the collection. */
  createCalendarObject(params: {
    calendar: DAVCalendar;
    iCalString: string;
    filename: string;
  }): Promise<Response>;
  /** Re-PUT an existing calendar object (used by updateEvent). */
  updateCalendarObject(params: { calendarObject: DAVCalendarObject }): Promise<Response>;
  /** DELETE a calendar object by url. */
  deleteCalendarObject(params: { calendarObject: DAVCalendarObject }): Promise<Response>;
}

export interface CalDavProviderOptions {
  /** Base CalDAV server URL (e.g. https://caldav.icloud.com, https://caldav.fastmail.com). */
  serverUrl: string;
  /** Account username (usually the email). */
  username: string;
  /** Provider app-specific password. Never logged, never returned. */
  appPassword: string;
  /** The calendar collection URL events live in / are queried against. */
  calendarUrl: string;
  /**
   * Injectable DAV client for tests. When omitted, a tsdav `DAVClient` is built
   * lazily from `{ serverUrl, username, appPassword }` with Basic auth.
   */
  davClient?: DavClientLike;
}

/**
 * Generic CalDAV calendar provider (iCloud / Fastmail / Nextcloud / generic).
 * Talks CalDAV via `tsdav`; the DAV client is injectable so the contract tests
 * run with a fake and zero live server access. Credentials are an app-password
 * envelope (no OAuth) — the password is held only to build the client and is
 * never logged or returned.
 *
 * `onlineMeeting` is unsupported: CalDAV has no native Meet/Teams, so created
 * events never carry a join URL.
 */
export class CalDavProvider implements CalendarProvider {
  readonly name = "caldav";
  private readonly serverUrl: string;
  private readonly username: string;
  private readonly appPassword: string;
  private readonly calendarUrl: string;
  private readonly injectedClient?: DavClientLike;
  private clientPromise?: Promise<DavClientLike>;

  constructor(opts: CalDavProviderOptions) {
    this.serverUrl = opts.serverUrl;
    this.username = opts.username;
    this.appPassword = opts.appPassword;
    this.calendarUrl = opts.calendarUrl;
    this.injectedClient = opts.davClient;
  }

  /** The DAVCalendar handle tsdav addresses the collection by (url is all that's needed). */
  private get calendar(): DAVCalendar {
    return { url: this.calendarUrl };
  }

  /**
   * Resolve the DAV client: the injected fake in tests, else a logged-in tsdav
   * `DAVClient` built (once) from the stored credentials with Basic auth.
   */
  private async client(): Promise<DavClientLike> {
    if (this.injectedClient) return this.injectedClient;
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const dav = new DAVClient({
          serverUrl: this.serverUrl,
          credentials: { username: this.username, password: this.appPassword },
          authMethod: "Basic",
          defaultAccountType: "caldav",
        });
        await dav.login();
        return dav;
      })();
    }
    return this.clientPromise;
  }

  async getFreeBusy(q: FreeBusyQuery): Promise<BusyInterval[]> {
    const client = await this.client();
    const objects = await client.fetchCalendarObjects({
      calendar: this.calendar,
      timeRange: { start: q.start, end: q.end },
    });
    const intervals: BusyInterval[] = [];
    for (const obj of objects) {
      if (typeof obj.data !== "string") continue;
      intervals.push(...parseBusyIntervals(obj.data));
    }
    return intervals;
  }

  async createEvent(e: CalendarEventInput): Promise<ExternalRef> {
    const client = await this.client();
    const uid = newUid();
    const iCalString = buildVevent({
      uid,
      summary: e.subject,
      start: e.start,
      end: e.end,
      description: e.body,
      location: e.location,
      attendees: [
        { name: e.attendeeName, email: e.attendeeEmail },
        ...(e.additionalAttendees ?? []),
      ],
    });
    const res = await client.createCalendarObject({
      calendar: this.calendar,
      iCalString,
      filename: `${uid}.ics`,
    });
    if (!res.ok) throw new Error(`createEvent failed: ${res.status}`);
    // onlineMeeting is intentionally ignored for CalDAV — no joinUrl.
    return {
      hostId: e.account.hostId,
      externalId: this.calendarUrl,
      provider: this.name,
      eventId: uid,
    };
  }

  async updateEvent(
    ref: ExternalRef,
    patch: Partial<Pick<CalendarEventInput, "start" | "end" | "subject">>,
  ): Promise<void> {
    const client = await this.client();
    const objectUrl = this.objectUrl(ref.eventId);
    const existing = await this.fetchObject(client, ref.eventId);
    const merged = mergeVeventFields(existing?.data, {
      uid: ref.eventId,
      summary: patch.subject,
      start: patch.start,
      end: patch.end,
    });
    const res = await client.updateCalendarObject({
      calendarObject: { url: objectUrl, etag: existing?.etag, data: merged },
    });
    if (!res.ok) throw new Error(`updateEvent failed: ${res.status}`);
  }

  async deleteEvent(ref: ExternalRef): Promise<void> {
    const client = await this.client();
    const res = await client.deleteCalendarObject({
      calendarObject: { url: this.objectUrl(ref.eventId) },
    });
    // 404 → the object is already gone; treat as success.
    if (res.ok || res.status === 404) return;
    throw new Error(`deleteEvent failed: ${res.status}`);
  }

  /** The object URL for an event id (`<calendarUrl>/<uid>.ics`). */
  private objectUrl(eventId: string): string {
    const base = this.calendarUrl.endsWith("/") ? this.calendarUrl : `${this.calendarUrl}/`;
    return `${base}${eventId}.ics`;
  }

  /** Best-effort re-read of an event's current iCal so updateEvent can merge fields. */
  private async fetchObject(
    client: DavClientLike,
    eventId: string,
  ): Promise<DAVCalendarObject | undefined> {
    const objects = await client.fetchCalendarObjects({ calendar: this.calendar });
    const url = this.objectUrl(eventId);
    return objects.find((o) => o.url === url || (o.data ?? "").includes(`UID:${eventId}`));
  }
}

/** A fresh, collision-resistant UID for a new calendar object. */
function newUid(): string {
  return globalThis.crypto.randomUUID();
}

interface VeventInput {
  uid: string;
  summary: string;
  start: string; // ISO UTC
  end: string; // ISO UTC
  description?: string;
  location?: string;
  attendees: { name: string; email: string }[];
}

/**
 * Serialize a minimal RFC 5545 VCALENDAR/VEVENT. DTSTART/DTEND are emitted as
 * UTC (`...Z`). The existing `@cadence/emails` ics builder forces a single
 * attendee + organizer + METHOD, so a small serializer here is cleaner.
 */
export function buildVevent(i: VeventInput): string {
  const stamp = fmtUtc(new Date().toISOString());
  const lines: (string | null)[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Cadence//EN",
    "BEGIN:VEVENT",
    `UID:${i.uid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${fmtUtc(i.start)}`,
    `DTEND:${fmtUtc(i.end)}`,
    `SUMMARY:${escapeText(i.summary)}`,
    i.description ? `DESCRIPTION:${escapeText(i.description)}` : null,
    i.location ? `LOCATION:${escapeText(i.location)}` : null,
    ...i.attendees.map(
      (a) => `ATTENDEE;ROLE=REQ-PARTICIPANT;CN=${escapeText(a.name)}:mailto:${a.email}`,
    ),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.filter((l): l is string => l !== null).join("\r\n");
}

/**
 * Apply a partial patch to an existing VEVENT iCal string, rewriting SUMMARY /
 * DTSTART / DTEND in place. When no prior iCal is available, synthesize a
 * minimal VEVENT from the patched fields so the re-PUT still carries them.
 */
function mergeVeventFields(
  existing: unknown,
  patch: { uid: string; summary?: string; start?: string; end?: string },
): string {
  if (typeof existing !== "string" || !existing.includes("BEGIN:VEVENT")) {
    return buildVevent({
      uid: patch.uid,
      summary: patch.summary ?? "",
      start: patch.start ?? new Date().toISOString(),
      end: patch.end ?? new Date().toISOString(),
      attendees: [],
    });
  }
  let out = existing;
  if (patch.summary !== undefined) out = replaceLine(out, "SUMMARY", escapeText(patch.summary));
  if (patch.start !== undefined) out = replaceLine(out, "DTSTART", fmtUtc(patch.start));
  if (patch.end !== undefined) out = replaceLine(out, "DTEND", fmtUtc(patch.end));
  return out;
}

/** Replace a `PROP:value` (or `PROP;params:value`) line's value in an iCal body. */
function replaceLine(ical: string, prop: string, value: string): string {
  const re = new RegExp(`^(${prop})(;[^:\\r\\n]*)?:.*$`, "m");
  if (re.test(ical)) return ical.replace(re, `${prop}:${value}`);
  // Property absent — insert it just after DTSTAMP (or UID) so it lands inside VEVENT.
  return ical.replace(/^(UID:.*)$/m, `$1\r\n${prop}:${value}`);
}

/**
 * Parse busy intervals out of a VEVENT or VFREEBUSY iCal block. VEVENTs yield a
 * single [DTSTART, DTEND]; VFREEBUSY yields one interval per FREEBUSY period.
 * All times are normalized to UTC ISO strings.
 */
export function parseBusyIntervals(ical: string): BusyInterval[] {
  const out: BusyInterval[] = [];
  // VFREEBUSY periods: FREEBUSY[;params]:start/end[,start/end...]
  for (const fb of ical.matchAll(/^FREEBUSY([^:\r\n]*):(.+)$/gm)) {
    // FBTYPE=FREE means the period is AVAILABLE, not busy — skip it. An absent
    // FBTYPE defaults to BUSY (RFC 5545 §3.2.9), as do BUSY / BUSY-UNAVAILABLE /
    // BUSY-TENTATIVE, all of which we treat as busy.
    if (/FBTYPE=FREE\b/i.test(fb[1]!)) continue;
    for (const period of fb[2]!.split(",")) {
      const [s, e] = period.split("/");
      if (s && e) {
        const start = icalToIso(s.trim());
        const end = icalToIso(e.trim());
        if (start && end) out.push({ start, end });
      }
    }
  }
  // VEVENT blocks: a DTSTART + DTEND pair each.
  for (const block of ical.split("BEGIN:VEVENT").slice(1)) {
    const vevent = block.split("END:VEVENT")[0] ?? block;
    const start = propValue(vevent, "DTSTART");
    const end = propValue(vevent, "DTEND");
    if (start && end) {
      const s = icalToIso(start);
      const e = icalToIso(end);
      if (s && e) out.push({ start: s, end: e });
    }
  }
  return out;
}

/** Read a property's raw value from an iCal block (`PROP[;params]:value`). */
function propValue(ical: string, prop: string): string | undefined {
  const m = ical.match(new RegExp(`^${prop}(?:;[^:\\r\\n]*)?:(.+)$`, "m"));
  return m?.[1]?.trim();
}

/**
 * Convert an iCal date-time value to a UTC ISO string. Handles the two forms we
 * emit/expect: `YYYYMMDDTHHMMSSZ` (UTC) and `YYYYMMDDTHHMMSS` (treated as UTC,
 * the common case for free/busy reports). Date-only values become midnight UTC.
 */
function icalToIso(value: string): string | undefined {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?Z?$/);
  if (!m) {
    // Already an ISO string? Pass through if Date can parse it.
    const t = Date.parse(value);
    return Number.isNaN(t) ? undefined : new Date(t).toISOString();
  }
  const [, y, mo, d, hh = "00", mm = "00", ss = "00"] = m;
  return new Date(Date.UTC(+y!, +mo! - 1, +d!, +hh, +mm, +ss)).toISOString();
}

/** Format an ISO UTC instant as an iCal UTC date-time (`YYYYMMDDTHHMMSSZ`). */
function fmtUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Escape RFC 5545 text-value special characters. */
function escapeText(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}
