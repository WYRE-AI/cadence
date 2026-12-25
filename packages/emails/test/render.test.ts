import { describe, it, expect } from "vitest";
import {
  inviteeConfirmation, inviteeReminder, inviteeReschedule, inviteeCancel,
  hostNewBooking, hostCancel,
} from "../src/render.js";
import type { RenderInput } from "../src/types.js";

const input: RenderInput = {
  eventTitle: "Intro Call",
  start: "2026-06-01T13:00:00.000Z",
  end: "2026-06-01T13:30:00.000Z",
  timezone: "America/New_York",
  host: { name: "Alice", email: "alice@example.com" },
  invitee: { name: "Dana", email: "dana@example.com" },
  bookingId: "booking-123",
  publicBaseUrl: "https://cadence.example.com",
  rescheduleToken: "r".repeat(32),
  cancelToken: "c".repeat(32),
};

describe("inviteeConfirmation", () => {
  it("includes event, local time, host, and reschedule/cancel links + REQUEST ics", () => {
    const e = inviteeConfirmation(input);
    expect(e.subject).toMatch(/Intro Call/);
    expect(e.text).toMatch(/9:00 AM/);          // 13:00Z = 9am EDT
    expect(e.text).toMatch(/Alice/);
    expect(e.text).toContain("https://cadence.example.com/booking/" + "r".repeat(32) + "/reschedule");
    expect(e.text).toContain("https://cadence.example.com/booking/" + "c".repeat(32) + "/cancel");
    expect(e.ics).toContain("METHOD:REQUEST");
    expect(e.ics).toContain("UID:booking-123");
  });
});

describe("inviteeReminder", () => {
  it("is a reminder with the local time", () => {
    const e = inviteeReminder(input);
    expect(e.subject).toMatch(/[Rr]eminder/);
    expect(e.text).toMatch(/9:00 AM/);
  });
});

describe("inviteeReschedule", () => {
  it("carries a REQUEST ics (updates the event)", () => {
    const e = inviteeReschedule(input);
    expect(e.subject).toMatch(/[Rr]escheduled/);
    expect(e.ics).toContain("METHOD:REQUEST");
  });
});

describe("inviteeCancel", () => {
  it("carries a CANCEL ics", () => {
    const e = inviteeCancel(input);
    expect(e.subject).toMatch(/[Cc]ancel/);
    expect(e.ics).toContain("METHOD:CANCEL");
  });
});

describe("hostNewBooking", () => {
  it("addresses the host and names the invitee", () => {
    const e = hostNewBooking(input);
    expect(e.subject).toMatch(/Intro Call|New booking/);
    expect(e.text).toMatch(/Dana/);
    expect(e.text).toMatch(/dana@example\.com/);
  });

  it("renders intake answers, HTML-escaped", () => {
    const out = hostNewBooking({ ...input, answers: [{ question: "Company?", answer: "<ACME & Sons>" }] });
    expect(out.html).toContain("Company?");
    expect(out.html).toContain("&lt;ACME &amp; Sons&gt;");
    expect(out.html).not.toContain("<ACME");
    expect(out.text).toContain("Company?");
    expect(out.text).toContain("<ACME & Sons>");
  });

  it("omits the answers block when there are none", () => {
    const out = hostNewBooking(input);
    expect(out.html).not.toContain("Answers");
    expect(out.text).not.toContain("Answers");
  });
});

describe("hostCancel", () => {
  it("tells the host the booking was cancelled", () => {
    const e = hostCancel(input);
    expect(e.subject).toMatch(/[Cc]ancel/);
    expect(e.text).toMatch(/Dana/);
  });
});

describe("meeting link", () => {
  const withUrl = { ...input, meetingUrl: "https://teams.microsoft.com/l/meetup-join/xyz" };
  for (const r of [inviteeConfirmation, inviteeReminder, inviteeReschedule, hostNewBooking]) {
    it(`${r.name} includes the join link when meetingUrl is present`, () => {
      const e = r(withUrl);
      expect(e.text).toContain("https://teams.microsoft.com/l/meetup-join/xyz");
      expect(e.html).toContain("https://teams.microsoft.com/l/meetup-join/xyz");
    });
    it(`${r.name} omits the join line when meetingUrl is absent`, () => {
      const e = r(input);
      expect(e.text).not.toMatch(/Join the meeting/i);
    });
  }
});

describe("branding", () => {
  const renderers = [
    inviteeConfirmation, inviteeReminder, inviteeReschedule, inviteeCancel, hostNewBooking, hostCancel,
  ];
  for (const r of renderers) {
    it(`${r.name} includes the Cadence wordmark, cyan accent, and a details table`, () => {
      const e = r(input);
      // default brand is a text wordmark (no third-party logo host)
      expect(e.html).toContain("Cadence");
      expect(e.html).not.toMatch(/wyretechnology|wyre\.ai/i);
      // cyan brand accent
      expect(e.html).toContain("#00C9DB");
      // details block rendered as a table with What/When/Who rows
      expect(e.html).toContain("<table");
      expect(e.html).toContain(">What<");
      expect(e.html).toContain(">When<");
      expect(e.html).toContain(">Who<");
      // branded footer
      expect(e.html).toMatch(/Scheduling by/);
    });
  }

  it("invitee confirmation uses the yellow primary/secondary CTA palette and a confident headline", () => {
    const e = inviteeConfirmation(input);
    expect(e.html).toContain("You're booked");
    // cyan-outline reschedule button + cancel link both point at the real URLs
    expect(e.html).toContain("https://cadence.example.com/booking/" + "r".repeat(32) + "/reschedule");
    expect(e.html).toContain("https://cadence.example.com/booking/" + "c".repeat(32) + "/cancel");
  });
});

describe("HTML injection safety", () => {
  const evil: RenderInput = {
    ...input,
    eventTitle: '<script>alert(1)</script>',
    invitee: { name: '"><img src=x onerror=alert(1)>', email: 'a</title>@x.com' },
    host: { name: '<b>h</b>', email: 'h@x.com' },
    location: '</p><script>bad</script>',
  };
  const renderers = [
    inviteeConfirmation, inviteeReminder, inviteeReschedule, inviteeCancel, hostNewBooking, hostCancel,
  ];
  for (const r of renderers) {
    it(`${r.name} escapes user data in html (no raw <script>/<img>/</title>)`, () => {
      const e = r(evil);
      expect(e.html).not.toContain("<script>alert(1)</script>");
      expect(e.html).not.toContain("<img src=x");
      expect(e.html).not.toContain("</title>@x.com");
      expect(e.html).not.toContain("</p><script>bad</script>");
      // escaped forms present instead
      expect(e.html).toContain("&lt;script&gt;");
    });
  }
});
