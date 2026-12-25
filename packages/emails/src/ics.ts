import { DateTime } from "luxon";

export interface IcsParty { name: string; email: string; }
export interface IcsInput {
  uid: string;
  start: string;  // ISO UTC
  end: string;    // ISO UTC
  summary: string;
  description?: string;
  location?: string;
  organizer: IcsParty;
  attendee: IcsParty;
  method: "REQUEST" | "CANCEL";
}

function fmt(iso: string): string {
  return DateTime.fromISO(iso, { zone: "utc" }).toFormat("yyyyLLdd'T'HHmmss'Z'");
}
function esc(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

export function buildIcs(i: IcsInput): string {
  const now = fmt(new Date().toISOString());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Cadence//EN",
    `METHOD:${i.method}`,
    "BEGIN:VEVENT",
    `UID:${i.uid}`,
    `DTSTAMP:${now}`,
    `DTSTART:${fmt(i.start)}`,
    `DTEND:${fmt(i.end)}`,
    `SUMMARY:${esc(i.summary)}`,
    i.description ? `DESCRIPTION:${esc(i.description)}` : null,
    i.location ? `LOCATION:${esc(i.location)}` : null,
    `ORGANIZER;CN=${esc(i.organizer.name)}:mailto:${i.organizer.email}`,
    `ATTENDEE;ROLE=REQ-PARTICIPANT;CN=${esc(i.attendee.name)}:mailto:${i.attendee.email}`,
    i.method === "CANCEL" ? "STATUS:CANCELLED" : "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter((l): l is string => l !== null);
  return lines.join("\r\n");
}
