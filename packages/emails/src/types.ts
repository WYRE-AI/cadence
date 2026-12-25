export interface RenderInput {
  eventTitle: string;
  /** ISO UTC */
  start: string;
  end: string;
  /** IANA tz to display times in (invitee's tz) */
  timezone: string;
  host: { name: string; email: string };
  invitee: { name: string; email: string };
  /** booking id — used as the ics UID so reschedules update rather than duplicate */
  bookingId: string;
  /** absolute base URL, e.g. https://cadence.example.com */
  publicBaseUrl: string;
  rescheduleToken: string;
  cancelToken: string;
  location?: string;
  /** Online meeting join URL (e.g. Microsoft Teams), shown when present */
  meetingUrl?: string;
  /** Intake question answers, shown to the host */
  answers?: { question: string; answer: string }[];
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  ics?: string;
}
