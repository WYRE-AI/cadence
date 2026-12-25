import { DateTime } from "luxon";
import type { Client } from "@microsoft/microsoft-graph-client";
import type {
  CalendarProvider,
  CalendarEventInput,
  ExternalRef,
  FreeBusyQuery,
  BusyInterval,
} from "@cadence/shared";

/** Shape of a dateTime object returned by Graph (local time + zone name). */
interface GraphDateTime {
  dateTime: string;
  timeZone: string;
}

/** Shape of the getSchedule response we consume. */
interface GetScheduleResponse {
  value?: {
    scheduleItems?: { status: string; start: GraphDateTime; end: GraphDateTime }[];
  }[];
}

/** Graph returns dateTime like "2026-06-01T13:00:00.0000000" + a timeZone field. */
function graphToUtcIso(dt: GraphDateTime): string {
  return DateTime.fromISO(dt.dateTime, { zone: dt.timeZone }).toUTC().toISO()!;
}

export class GraphProvider implements CalendarProvider {
  readonly name = "m365";
  constructor(private readonly client: Client) {}

  async getFreeBusy(q: FreeBusyQuery): Promise<BusyInterval[]> {
    const res = (await this.client
      .api(`/users/${q.account.externalId}/calendar/getSchedule`)
      .post({
        schedules: [q.account.externalId],
        startTime: { dateTime: q.start, timeZone: "UTC" },
        endTime: { dateTime: q.end, timeZone: "UTC" },
        availabilityViewInterval: 15,
      })) as GetScheduleResponse;
    const items = res.value?.[0]?.scheduleItems ?? [];
    return items
      .filter((i) => i.status !== "free")
      .map((i) => ({ start: graphToUtcIso(i.start), end: graphToUtcIso(i.end) }));
  }

  async createEvent(e: CalendarEventInput): Promise<ExternalRef> {
    const res = (await this.client.api(`/users/${e.account.externalId}/events`).post({
      subject: e.subject,
      body: e.body ? { contentType: "text", content: e.body } : undefined,
      start: { dateTime: e.start, timeZone: "UTC" },
      end: { dateTime: e.end, timeZone: "UTC" },
      location: e.location ? { displayName: e.location } : undefined,
      attendees: [
        { emailAddress: { address: e.attendeeEmail, name: e.attendeeName }, type: "required" },
        ...(e.additionalAttendees ?? []).map((a) => ({
          emailAddress: { address: a.email, name: a.name },
          type: "required",
        })),
      ],
      ...(e.onlineMeeting ? { isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" } : {}),
    })) as { id: string; onlineMeeting?: { joinUrl?: string } };
    return {
      hostId: e.account.hostId,
      externalId: e.account.externalId,
      provider: this.name,
      eventId: res.id,
      ...(res.onlineMeeting?.joinUrl ? { joinUrl: res.onlineMeeting.joinUrl } : {}),
    };
  }

  async updateEvent(
    ref: ExternalRef,
    patch: Partial<Pick<CalendarEventInput, "start" | "end" | "subject">>,
  ): Promise<void> {
    const body: Record<string, unknown> = {};
    if (patch.subject !== undefined) body.subject = patch.subject;
    if (patch.start !== undefined) body.start = { dateTime: patch.start, timeZone: "UTC" };
    if (patch.end !== undefined) body.end = { dateTime: patch.end, timeZone: "UTC" };
    await this.client.api(`/users/${ref.externalId}/events/${ref.eventId}`).patch(body);
  }

  async deleteEvent(ref: ExternalRef): Promise<void> {
    await this.client.api(`/users/${ref.externalId}/events/${ref.eventId}`).delete();
  }
}
