/**
 * Port for a conferencing backend that mints standalone meeting links (e.g. Zoom),
 * decoupled from `CalendarProvider` — used when the meeting location is not
 * something the host's calendar can conjure natively. Pure interface — no I/O
 * assumptions beyond async.
 *
 * Deliberately create-only for this phase: cancellations just cancel the calendar
 * event and let the orphaned meeting expire unused (delete/update join the port
 * when a real need shows up).
 */
export interface MeetingLinkProvider {
  createMeeting(input: {
    /** email of the assigned host — the meeting is created as this user */
    hostEmail: string;
    subject: string;
    /** meeting start, UTC ISO */
    startIso: string;
    durationMinutes: number;
  }): Promise<{ joinUrl: string; externalId: string }>;
}
