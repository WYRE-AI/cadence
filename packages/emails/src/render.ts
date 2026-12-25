import { DateTime } from "luxon";
import { getEmailBrand } from "./brand.js";
import { buildIcs } from "./ics.js";
import type { RenderInput, RenderedEmail } from "./types.js";

// ---------------------------------------------------------------------------
// Brand tokens (inline-only — email clients can't load custom fonts or <style>)
// ---------------------------------------------------------------------------

const FONT = "Arial, Helvetica, sans-serif";
const PAGE_BG = "#F4F5F6";
const CARD_BG = "#ffffff";
const CTA_TEXT = "#1A1D1F"; // dark — CTA label (never colored text)
const TEXT = "#333333";
const MUTED = "#666666";
const BORDER = "#E6E8EB";

function brandColors(): { accent: string; primary: string } {
  const brand = getEmailBrand();
  return {
    accent: brand.accentColor || "#00C9DB",
    primary: brand.primaryColor || "#EDE947",
  };
}

function hexRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9A-Fa-f]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a: string, b: string): number {
  const ra = hexRgb(a);
  const rb = hexRgb(b);
  if (!ra || !rb) return 21;
  const l1 = relativeLuminance(ra);
  const l2 = relativeLuminance(rb);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** Label color for a filled CTA so dark brand primaries stay readable. */
function ctaLabelColor(background: string): string {
  return contrastRatio(background, CTA_TEXT) >= 4.5 ? CTA_TEXT : "#FFFFFF";
}

/** Accent used as text on the white card; fall back to body text if contrast is low. */
function accentTextColor(accent: string): string {
  return contrastRatio(accent, CARD_BG) >= 4.5 ? accent : TEXT;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Escape user-supplied text before interpolating into HTML email bodies.
 *  Invitee name/email and event title/location are attacker-controlled (anyone
 *  with a booking link), so every HTML interpolation must be escaped to prevent
 *  HTML-injection / phishing in the email rendered for the host. (.text bodies
 *  are plain text and need no escaping; reschedule/cancel URLs use
 *  server-generated tokens, not user input.) */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function localTime(isoUtc: string, timezone: string): string {
  return DateTime.fromISO(isoUtc, { zone: "utc" })
    .setZone(timezone)
    .setLocale("en-US")
    .toFormat("cccc, LLLL d, yyyy 'at' h:mm a");
}

function rescheduleUrl(i: RenderInput): string {
  return `${i.publicBaseUrl}/booking/${i.rescheduleToken}/reschedule`;
}

function cancelUrl(i: RenderInput): string {
  return `${i.publicBaseUrl}/booking/${i.cancelToken}/cancel`;
}

function requestIcs(i: RenderInput): string {
  return buildIcs({
    uid: i.bookingId,
    start: i.start,
    end: i.end,
    summary: i.eventTitle,
    location: i.location,
    organizer: i.host,
    attendee: i.invitee,
    method: "REQUEST",
  });
}

function cancelIcs(i: RenderInput): string {
  return buildIcs({
    uid: i.bookingId,
    start: i.start,
    end: i.end,
    summary: i.eventTitle,
    location: i.location,
    organizer: i.host,
    attendee: i.invitee,
    method: "CANCEL",
  });
}

/** One label/value row in the details table. `valueHtml` is already-escaped /
 *  trusted markup (callers escape user data before passing it in). */
function detailRow(label: string, valueHtml: string): string {
  return `<tr>
            <td style="padding:10px 16px 10px 0;font-family:${FONT};font-size:13px;color:${MUTED};white-space:nowrap;vertical-align:top;border-bottom:1px solid ${BORDER};">${label}</td>
            <td style="padding:10px 0;font-family:${FONT};font-size:15px;color:${TEXT};vertical-align:top;border-bottom:1px solid ${BORDER};">${valueHtml}</td>
          </tr>`;
}

/** A clean What / When / Who / Where details block as an email-safe table. */
function detailsTable(rows: string[]): string {
  const { accent } = brandColors();
  return `<table cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;border-top:2px solid ${accent};margin:0 0 24px 0;">
          ${rows.join("\n          ")}
        </table>`;
}

/** Primary CTA — brand primary background, dark label. */
function primaryButton(href: string, label: string): string {
  const { primary } = brandColors();
  const labelColor = ctaLabelColor(primary);
  return `<a href="${href}" style="display:inline-block;background:${primary};color:${labelColor};font-family:${FONT};font-size:14px;font-weight:700;text-decoration:none;padding:12px 24px;border-radius:3px;">${label}</a>`;
}

/** Plain accent text link (used for Cancel). */
function plainLink(href: string, label: string): string {
  const { accent } = brandColors();
  const color = accentTextColor(accent);
  return `<a href="${href}" style="color:${color};font-family:${FONT};font-size:14px;text-decoration:underline;">${label}</a>`;
}

/** Branded inline-styled HTML shell: optional logo header, headline, card, footer. */
function shell(title: string, headline: string, bodyHtml: string): string {
  const brand = getEmailBrand();
  const { accent } = brandColors();
  const headlineColor = accentTextColor(accent);
  const logo = brand.logoUrl
    ? `<img src="${escapeHtml(brand.logoUrl)}" width="28" height="28" alt="${escapeHtml(brand.name)}" style="display:inline-block;vertical-align:middle;border:0;" />
            <span style="display:inline-block;vertical-align:middle;font-family:${FONT};font-size:20px;font-weight:700;color:${TEXT};padding-left:8px;">${escapeHtml(brand.name)}</span>`
    : `<span style="display:inline-block;vertical-align:middle;font-family:${FONT};font-size:20px;font-weight:700;color:${TEXT};">${escapeHtml(brand.name)}</span>`;
  const footer = brand.websiteUrl
    ? `Scheduling by <a href="${escapeHtml(brand.websiteUrl)}" style="color:${MUTED};text-decoration:underline;">${escapeHtml(brand.footerLabel || brand.name)}</a>`
    : `Scheduling by ${escapeHtml(brand.footerLabel || brand.name)}`;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${PAGE_BG};font-family:${FONT};color:${TEXT};">
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAGE_BG};">
    <tr><td align="center" style="padding:32px 16px;">
      <table width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;">
        <tr>
          <td align="center" style="padding:0 0 20px 0;">
            ${logo}
          </td>
        </tr>
        <tr>
          <td style="background:${CARD_BG};border:1px solid ${BORDER};border-radius:4px;padding:32px;">
            <h1 style="margin:0 0 24px 0;font-family:${FONT};font-size:22px;font-weight:700;color:${headlineColor};">${headline}</h1>
            ${bodyHtml}
          </td>
        </tr>
        <tr>
          <td align="center" style="padding:24px 8px 0 8px;font-family:${FONT};font-size:12px;color:${MUTED};">
            ${footer}
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/** Details rows shared by invitee emails (Who = host). */
function inviteeDetailRows(i: RenderInput, when: string): string[] {
  const rows = [
    detailRow("What", escapeHtml(i.eventTitle)),
    detailRow("When", when),
    detailRow("Who", `${escapeHtml(i.host.name)} <span style="color:${MUTED};">(${escapeHtml(i.host.email)})</span>`),
  ];
  if (i.meetingUrl) {
    rows.push(
      detailRow(
        "Where",
        `<a href="${escapeHtml(i.meetingUrl)}" style="color:${accentTextColor(brandColors().accent)};font-weight:700;text-decoration:none;">Join the meeting</a>`,
      ),
    );
  } else if (i.location) {
    rows.push(detailRow("Where", escapeHtml(i.location)));
  }
  return rows;
}

/** Reschedule (primary yellow CTA) + Cancel (plain link) action row. */
function inviteeActions(reschedule: string, cancel: string, rescheduleLabel: string): string {
  return `<table cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="padding:0 16px 0 0;">${primaryButton(reschedule, rescheduleLabel)}</td>
      <td style="vertical-align:middle;">${plainLink(cancel, "Cancel")}</td>
    </tr></table>`;
}

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

export function inviteeConfirmation(i: RenderInput): RenderedEmail {
  const when = localTime(i.start, i.timezone);
  const reschedule = rescheduleUrl(i);
  const cancel = cancelUrl(i);

  const subject = `Confirmed: ${i.eventTitle} with ${i.host.name}`;

  const text = [
    `You're booked!`,
    ``,
    `Event: ${i.eventTitle}`,
    `When:  ${when}`,
    `Host:  ${i.host.name} (${i.host.email})`,
    i.location ? `Where: ${i.location}` : null,
    i.meetingUrl ? `Join the meeting: ${i.meetingUrl}` : null,
    ``,
    `Reschedule: ${reschedule}`,
    `Cancel:     ${cancel}`,
  ].filter((l): l is string => l !== null).join("\n");

  const html = shell(
    subject,
    "You're booked",
    `${detailsTable(inviteeDetailRows(i, when))}
    <p style="margin:0 0 16px 0;font-family:${FONT};font-size:14px;color:${MUTED};">Need to make a change?</p>
    ${inviteeActions(reschedule, cancel, "Reschedule")}`,
  );

  return { subject, html, text, ics: requestIcs(i) };
}

export function inviteeReminder(i: RenderInput): RenderedEmail {
  const when = localTime(i.start, i.timezone);
  const reschedule = rescheduleUrl(i);
  const cancel = cancelUrl(i);

  const subject = `Reminder: ${i.eventTitle} with ${i.host.name}`;

  const text = [
    `This is a reminder about your upcoming booking.`,
    ``,
    `Event: ${i.eventTitle}`,
    `When:  ${when}`,
    `Host:  ${i.host.name} (${i.host.email})`,
    i.location ? `Where: ${i.location}` : null,
    i.meetingUrl ? `Join the meeting: ${i.meetingUrl}` : null,
    ``,
    `Reschedule: ${reschedule}`,
    `Cancel:     ${cancel}`,
  ].filter((l): l is string => l !== null).join("\n");

  const html = shell(
    subject,
    `Reminder: ${escapeHtml(i.eventTitle)}`,
    `${detailsTable(inviteeDetailRows(i, when))}
    <p style="margin:0 0 16px 0;font-family:${FONT};font-size:14px;color:${MUTED};">Need to make a change?</p>
    ${inviteeActions(reschedule, cancel, "Reschedule")}`,
  );

  return { subject, html, text };
}

export function inviteeReschedule(i: RenderInput): RenderedEmail {
  const when = localTime(i.start, i.timezone);
  const reschedule = rescheduleUrl(i);
  const cancel = cancelUrl(i);

  const subject = `Rescheduled: ${i.eventTitle} with ${i.host.name}`;

  const text = [
    `Your booking has been rescheduled.`,
    ``,
    `Event: ${i.eventTitle}`,
    `When:  ${when}`,
    `Host:  ${i.host.name} (${i.host.email})`,
    i.location ? `Where: ${i.location}` : null,
    i.meetingUrl ? `Join the meeting: ${i.meetingUrl}` : null,
    ``,
    `Reschedule: ${reschedule}`,
    `Cancel:     ${cancel}`,
  ].filter((l): l is string => l !== null).join("\n");

  const html = shell(
    subject,
    "Booking rescheduled",
    `<p style="margin:0 0 24px 0;font-family:${FONT};font-size:15px;color:${TEXT};">Here are your updated details.</p>
    ${detailsTable(inviteeDetailRows(i, when))}
    <p style="margin:0 0 16px 0;font-family:${FONT};font-size:14px;color:${MUTED};">Need to make another change?</p>
    ${inviteeActions(reschedule, cancel, "Reschedule again")}`,
  );

  return { subject, html, text, ics: requestIcs(i) };
}

export function inviteeCancel(i: RenderInput): RenderedEmail {
  const when = localTime(i.start, i.timezone);

  const subject = `Cancelled: ${i.eventTitle} with ${i.host.name}`;

  const text = [
    `Your booking has been cancelled.`,
    ``,
    `Event: ${i.eventTitle}`,
    `When:  ${when}`,
    `Host:  ${i.host.name} (${i.host.email})`,
  ].join("\n");

  const html = shell(
    subject,
    "Booking cancelled",
    `<p style="margin:0 0 24px 0;font-family:${FONT};font-size:15px;color:${TEXT};">This booking has been cancelled.</p>
    ${detailsTable([
      detailRow("What", escapeHtml(i.eventTitle)),
      detailRow("When", when),
      detailRow("Who", `${escapeHtml(i.host.name)} <span style="color:${MUTED};">(${escapeHtml(i.host.email)})</span>`),
    ])}`,
  );

  return { subject, html, text, ics: cancelIcs(i) };
}

export function hostNewBooking(i: RenderInput): RenderedEmail {
  const when = localTime(i.start, i.timezone);

  const subject = `New booking: ${i.eventTitle} with ${i.invitee.name}`;

  const text = [
    `You have a new booking!`,
    ``,
    `Event:   ${i.eventTitle}`,
    `When:    ${when}`,
    `Invitee: ${i.invitee.name} (${i.invitee.email})`,
    i.location ? `Where: ${i.location}` : null,
    i.meetingUrl ? `Join the meeting: ${i.meetingUrl}` : null,
    i.answers?.length
      ? `\nAnswers:\n${i.answers.map((a) => `${a.question}: ${a.answer}`).join("\n")}`
      : null,
  ].filter((l): l is string => l !== null).join("\n");

  const hostRows = [
    detailRow("What", escapeHtml(i.eventTitle)),
    detailRow("When", when),
    detailRow("Who", `${escapeHtml(i.invitee.name)} <span style="color:${MUTED};">(${escapeHtml(i.invitee.email)})</span>`),
  ];
  if (i.meetingUrl) {
    hostRows.push(
      detailRow(
        "Where",
        `<a href="${escapeHtml(i.meetingUrl)}" style="color:${accentTextColor(brandColors().accent)};font-weight:700;text-decoration:none;">Join the meeting</a>`,
      ),
    );
  } else if (i.location) {
    hostRows.push(detailRow("Where", escapeHtml(i.location)));
  }

  const answersHtml = i.answers?.length
    ? `<h2 style="font-family:${FONT};font-size:14px;font-weight:700;color:${TEXT};text-transform:uppercase;letter-spacing:0.04em;margin:24px 0 12px 0;">Answers</h2>
    ${i.answers.map((a) => `<p style="margin:0 0 12px 0;font-family:${FONT};font-size:15px;color:${TEXT};"><strong style="color:${MUTED};">${escapeHtml(a.question)}</strong><br/>${escapeHtml(a.answer)}</p>`).join("\n    ")}`
    : "";

  const html = shell(
    subject,
    "New booking",
    `${detailsTable(hostRows)}
    ${answersHtml}`,
  );

  return { subject, html, text, ics: requestIcs(i) };
}

export function hostCancel(i: RenderInput): RenderedEmail {
  const when = localTime(i.start, i.timezone);

  const subject = `Booking cancelled: ${i.eventTitle} with ${i.invitee.name}`;

  const text = [
    `A booking has been cancelled.`,
    ``,
    `Event:   ${i.eventTitle}`,
    `When:    ${when}`,
    `Invitee: ${i.invitee.name} (${i.invitee.email})`,
  ].join("\n");

  const html = shell(
    subject,
    "Booking cancelled",
    `<p style="margin:0 0 24px 0;font-family:${FONT};font-size:15px;color:${TEXT};">This booking has been cancelled.</p>
    ${detailsTable([
      detailRow("What", escapeHtml(i.eventTitle)),
      detailRow("When", when),
      detailRow("Who", `${escapeHtml(i.invitee.name)} <span style="color:${MUTED};">(${escapeHtml(i.invitee.email)})</span>`),
    ])}`,
  );

  return { subject, html, text, ics: cancelIcs(i) };
}
