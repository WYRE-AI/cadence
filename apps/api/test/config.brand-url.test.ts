import { describe, it, expect } from "vitest";
import { ZodError } from "zod";
import { loadConfig } from "../src/config.js";

describe("loadConfig brand URL scheme guard", () => {
  it("accepts empty brand URLs (defaults)", () => {
    const cfg = loadConfig({});
    expect(cfg.BRAND_LOGO_URL).toBe("");
    expect(cfg.BRAND_WEBSITE_URL).toBe("");
  });

  it("accepts https:// brand logo and website URLs", () => {
    const cfg = loadConfig({
      BRAND_LOGO_URL: "https://cdn.example.com/logo.png",
      BRAND_WEBSITE_URL: "https://example.com",
    });
    expect(cfg.BRAND_LOGO_URL).toBe("https://cdn.example.com/logo.png");
    expect(cfg.BRAND_WEBSITE_URL).toBe("https://example.com");
  });

  it("accepts http:// brand URLs", () => {
    const cfg = loadConfig({
      BRAND_LOGO_URL: "http://localhost:5173/mark.svg",
      BRAND_WEBSITE_URL: "http://localhost:3000",
    });
    expect(cfg.BRAND_LOGO_URL).toBe("http://localhost:5173/mark.svg");
    expect(cfg.BRAND_WEBSITE_URL).toBe("http://localhost:3000");
  });

  it("rejects javascript: BRAND_LOGO_URL", () => {
    expect(() => loadConfig({ BRAND_LOGO_URL: "javascript:alert(1)" })).toThrow(ZodError);
  });

  it("rejects data: BRAND_WEBSITE_URL", () => {
    expect(() =>
      loadConfig({ BRAND_WEBSITE_URL: "data:text/html,<script>alert(1)</script>" }),
    ).toThrow(ZodError);
  });

  it("rejects javascript: BRAND_WEBSITE_URL", () => {
    expect(() => loadConfig({ BRAND_WEBSITE_URL: "javascript:void(0)" })).toThrow(ZodError);
  });
});

describe("loadConfig Google Workspace domain allowlist", () => {
  it("throws when Workspace auth is enabled without GOOGLE_AUTH_ALLOWED_DOMAINS", () => {
    expect(() =>
      loadConfig({
        GOOGLE_AUTH_CLIENT_ID: "gid",
        GOOGLE_AUTH_CLIENT_SECRET: "gsecret",
      }),
    ).toThrow(/GOOGLE_AUTH_ALLOWED_DOMAINS/);
  });

  it("throws when the allowlist is only whitespace/commas", () => {
    expect(() =>
      loadConfig({
        GOOGLE_AUTH_CLIENT_ID: "gid",
        GOOGLE_AUTH_CLIENT_SECRET: "gsecret",
        GOOGLE_AUTH_ALLOWED_DOMAINS: " , , ",
      }),
    ).toThrow(/GOOGLE_AUTH_ALLOWED_DOMAINS/);
  });

  it("accepts Workspace auth when a domain allowlist is set", () => {
    const cfg = loadConfig({
      GOOGLE_AUTH_CLIENT_ID: "gid",
      GOOGLE_AUTH_CLIENT_SECRET: "gsecret",
      GOOGLE_AUTH_ALLOWED_DOMAINS: "acme.com",
    });
    expect(cfg.GOOGLE_AUTH_ALLOWED_DOMAINS).toBe("acme.com");
  });

  it("does not require an allowlist when Workspace auth is disabled", () => {
    expect(() => loadConfig({})).not.toThrow();
  });
});
