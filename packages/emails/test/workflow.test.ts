import { describe, it, expect } from "vitest";
import { renderWorkflowEmail } from "../src/workflow.js";
import type { WorkflowTokens } from "../src/workflow.js";

const tokens: WorkflowTokens = {
  inviteeName: "Dana",
  hostName: "Alice",
  eventTitle: "Intro Call",
  startTime: "Monday, June 1, 2026 at 9:00 AM",
  meetingUrl: "https://meet.example.com/abc",
  rescheduleUrl: "https://cadence.example.com/booking/rrr/reschedule",
  cancelUrl: "https://cadence.example.com/booking/ccc/cancel",
};

describe("renderWorkflowEmail", () => {
  it("substitutes tokens in the body, including the whitespace variant", () => {
    const e = renderWorkflowEmail(
      "Hello",
      "Hi {{inviteeName}}, your {{ eventTitle }} starts at {{startTime}}.",
      tokens,
    );
    expect(e.text).toBe(
      "Hi Dana, your Intro Call starts at Monday, June 1, 2026 at 9:00 AM.",
    );
    expect(e.html).toContain("Hi Dana, your Intro Call starts at");
  });

  it("renders unknown tokens as empty string", () => {
    const e = renderWorkflowEmail("Hello", "Before {{notAToken}} after", tokens);
    expect(e.text).toBe("Before  after");
    expect(e.html).not.toContain("notAToken");
  });

  it("renders absent optional tokens as empty string", () => {
    const sparse: WorkflowTokens = {
      inviteeName: "Dana",
      hostName: "Alice",
      eventTitle: "Intro Call",
      startTime: "soon",
    };
    const e = renderWorkflowEmail("Hello", "Join: {{meetingUrl}}!", sparse);
    expect(e.text).toBe("Join: !");
  });

  it("escapes HTML injection via a token value in html but keeps it verbatim in text", () => {
    const evil: WorkflowTokens = { ...tokens, inviteeName: "<img src=x onerror=1>" };
    const e = renderWorkflowEmail("Hello", "Hi {{inviteeName}}", evil);
    expect(e.text).toBe("Hi <img src=x onerror=1>");
    expect(e.html).not.toContain("<img src=x onerror=1>");
    expect(e.html).toContain("&lt;img src=x onerror=1&gt;");
  });

  it("escapes HTML injection via the body template itself", () => {
    const e = renderWorkflowEmail(
      "Hello",
      'Click <script>alert("x")</script> here',
      tokens,
    );
    expect(e.text).toBe('Click <script>alert("x")</script> here');
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });

  it("splits blank-line-separated paragraphs into <p> and single newlines into <br/>", () => {
    const e = renderWorkflowEmail(
      "Hello",
      "First paragraph.\n\nSecond paragraph line one.\nLine two.",
      tokens,
    );
    expect(e.text).toBe("First paragraph.\n\nSecond paragraph line one.\nLine two.");
    const paragraphs = e.html.match(/<p[^>]*>/g) ?? [];
    expect(paragraphs.length).toBeGreaterThanOrEqual(2);
    expect(e.html).toContain("First paragraph.");
    expect(e.html).toContain("Second paragraph line one.<br/>Line two.");
  });

  it("interpolates the subject with raw values", () => {
    const e = renderWorkflowEmail(
      "Prep for {{eventTitle}} with {{hostName}}",
      "Body.",
      tokens,
    );
    expect(e.subject).toBe("Prep for Intro Call with Alice");
  });
});
