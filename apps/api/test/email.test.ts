import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ResendEmailSender } from "../src/email.js";

const FROM = "cadence@example.com";

describe("ResendEmailSender without an API key (Resend optional)", () => {
  beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it("constructs without throwing when apiKey is empty (boot-tolerant)", () => {
    expect(() => new ResendEmailSender({ apiKey: "", from: FROM })).not.toThrow();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("RESEND_API_KEY is not set"),
    );
  });

  it("send() is a no-op (resolves, does not throw) when email is disabled", async () => {
    const sender = new ResendEmailSender({ apiKey: "", from: FROM });
    await expect(
      sender.send({ to: "a@b.com", subject: "Hi", html: "<p>Hi</p>", text: "Hi" }),
    ).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("send skipped"));
    // The recipient/subject must never appear in the log (PII).
    const logged = (console.warn as unknown as { mock: { calls: string[][] } }).mock.calls.flat().join(" ");
    expect(logged).not.toContain("a@b.com");
    expect(logged).not.toContain("Hi");
  });

  it("constructs a real Resend client when a key is present", () => {
    // A non-empty key must not warn that email is disabled.
    new ResendEmailSender({ apiKey: "re_test_123", from: FROM });
    expect(console.warn).not.toHaveBeenCalledWith(
      expect.stringContaining("RESEND_API_KEY is not set"),
    );
  });
});
