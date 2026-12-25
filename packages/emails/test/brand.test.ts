import { describe, it, expect, beforeEach } from "vitest";
import { configureEmailBrand, getEmailBrand, resetEmailBrand } from "../src/brand.js";
import { inviteeConfirmation } from "../src/render.js";
import type { RenderInput } from "../src/types.js";

const renderInput: RenderInput = {
  eventTitle: "Intro Call",
  start: "2026-06-01T13:00:00.000Z",
  end: "2026-06-01T13:30:00.000Z",
  timezone: "UTC",
  host: { name: "Alice", email: "alice@example.com" },
  invitee: { name: "Dana", email: "dana@example.com" },
  bookingId: "booking-123",
  publicBaseUrl: "https://cadence.example.com",
  rescheduleToken: "r".repeat(32),
  cancelToken: "c".repeat(32),
};

describe("configureEmailBrand color and URL sanitization", () => {
  beforeEach(() => {
    resetEmailBrand();
  });

  it("keeps valid #RRGGBB colors", () => {
    configureEmailBrand({ primaryColor: "#112233", accentColor: "#AABBCC" });
    expect(getEmailBrand().primaryColor).toBe("#112233");
    expect(getEmailBrand().accentColor).toBe("#AABBCC");
  });

  it("falls back when a color is not #RRGGBB (CSS injection guard)", () => {
    configureEmailBrand({
      primaryColor: "red; } body { background: url(javascript:alert(1))",
      accentColor: "#fff",
    });
    expect(getEmailBrand().primaryColor).toBe("#EDE947");
    expect(getEmailBrand().accentColor).toBe("#00C9DB");
  });

  it("strips javascript: logo URLs", () => {
    configureEmailBrand({ logoUrl: "javascript:alert(1)" });
    expect(getEmailBrand().logoUrl).toBe("");
  });

  it("uses a light CTA label on a dark primary color", () => {
    configureEmailBrand({ primaryColor: "#000000" });
    const html = inviteeConfirmation(renderInput).html;
    expect(html).toContain("background:#000000");
    expect(html).toContain("color:#FFFFFF");
  });

  it("does not use a light accent as text on the white card", () => {
    configureEmailBrand({ accentColor: "#FFFFFF" });
    const html = inviteeConfirmation(renderInput).html;
    expect(html).toContain("color:#333333");
    expect(html).not.toMatch(/<h1[^>]*color:#FFFFFF/i);
  });
});
