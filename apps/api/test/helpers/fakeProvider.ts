import type { CalendarProvider, BusyInterval, ExternalRef, CalendarEventInput, FreeBusyQuery } from "@cadence/shared";

/** In-memory provider for tests: configurable busy per hostId; records created events. */
export class FakeProvider implements CalendarProvider {
  readonly name = "fake";
  created: ExternalRef[] = [];
  /** full inputs passed to createEvent, in call order (incl. additionalAttendees) */
  createdInputs: CalendarEventInput[] = [];
  constructor(private busyByHost: Record<string, BusyInterval[]> = {}) {}
  async getFreeBusy(q: FreeBusyQuery): Promise<BusyInterval[]> {
    return this.busyByHost[q.account.hostId] ?? [];
  }
  async createEvent(e: CalendarEventInput): Promise<ExternalRef> {
    this.createdInputs.push(e);
    const ref: ExternalRef = {
      hostId: e.account.hostId,
      externalId: e.account.externalId,
      provider: this.name,
      eventId: `evt-${this.created.length + 1}`,
      ...(e.onlineMeeting ? { joinUrl: "https://teams.example/join/" + (this.created.length) } : {}),
    };
    this.created.push(ref);
    return ref;
  }
  async updateEvent(): Promise<void> {}
  async deleteEvent(): Promise<void> {}
}
