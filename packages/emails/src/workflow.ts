import { getEmailBrand } from "./brand.js";

export interface WorkflowTokens {
  inviteeName: string;
  hostName: string;
  eventTitle: string;
  /** pre-formatted in the recipient's tz */
  startTime: string;
  meetingUrl?: string;
  rescheduleUrl?: string;
  cancelUrl?: string;
}

export interface RenderedWorkflowEmail {
  subject: string;
  html: string;
  text: string;
}

/** The only token names that interpolate; anything else renders as "". */
const TOKEN_KEYS: ReadonlySet<string> = new Set([
  "inviteeName",
  "hostName",
  "eventTitle",
  "startTime",
  "meetingUrl",
  "rescheduleUrl",
  "cancelUrl",
]);

const TOKEN_RE = /\{\{\s*(\w+)\s*\}\}/g;

/** Escape user-supplied text before interpolating into HTML email bodies.
 *  Mirrors render.ts: token values (invitee name, event title, …) and the
 *  host-authored body template are both escaped — workflow emails never
 *  author HTML. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function tokenValue(tokens: WorkflowTokens, name: string): string {
  if (!TOKEN_KEYS.has(name)) return "";
  const value = tokens[name as keyof WorkflowTokens];
  return value ?? "";
}

function interpolate(
  template: string,
  tokens: WorkflowTokens,
  transform: (value: string) => string = (v) => v,
): string {
  return template.replace(TOKEN_RE, (_, name: string) =>
    transform(tokenValue(tokens, name)),
  );
}

/** Minimal inline-styled HTML shell (mirrors render.ts's shell). */
function shell(title: string, bodyHtml: string): string {
  const brand = getEmailBrand();
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:Arial,sans-serif;color:#1A1D1F;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
    <tr><td align="center" style="padding:32px 16px;">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr>
          <td style="padding:0 0 24px 0;border-bottom:2px solid #00C9DB;">
            <span style="font-size:22px;font-weight:700;color:#00C9DB;">${escapeHtml(brand.name)}</span>
          </td>
        </tr>
        <tr><td style="padding:32px 0;">
          ${bodyHtml}
        </td></tr>
        <tr>
          <td style="padding:24px 0 0 0;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;">
            Powered by ${escapeHtml(brand.name)}
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/** Render a host-authored workflow email: `{{token}}` interpolation, plain
 *  text verbatim, HTML escaped (template AND values) with blank-line
 *  paragraphs and single-newline `<br/>`s. */
export function renderWorkflowEmail(
  subject: string,
  body: string,
  tokens: WorkflowTokens,
): RenderedWorkflowEmail {
  const renderedSubject = interpolate(subject, tokens);
  const text = interpolate(body, tokens);

  // Escape the body template first, then substitute escaped values, so
  // neither the template nor any token value can author HTML.
  const escapedBody = interpolate(escapeHtml(body), tokens, escapeHtml);
  const paragraphs = escapedBody
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map(
      (p) =>
        `<p style="margin:0 0 16px 0;color:#1A1D1F;">${p.replace(/\n/g, "<br/>")}</p>`,
    )
    .join("\n    ");

  return {
    subject: renderedSubject,
    html: shell(renderedSubject, paragraphs),
    text,
  };
}
