import { describe, it, expect } from "vitest";
import { isHttpUrl, normalizeHttpUrl } from "../src/brand-url.js";

describe("isHttpUrl", () => {
  it("accepts https and http absolute URLs", () => {
    expect(isHttpUrl("https://example.com/logo.png")).toBe(true);
    expect(isHttpUrl("http://localhost:3000/")).toBe(true);
  });

  it("rejects javascript: and data: schemes", () => {
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
  });

  it("rejects relative / unparseable values", () => {
    expect(isHttpUrl("/logo.png")).toBe(false);
    expect(isHttpUrl("not a url")).toBe(false);
  });
});

describe("normalizeHttpUrl", () => {
  it("returns empty string for empty / whitespace", () => {
    expect(normalizeHttpUrl("")).toBe("");
    expect(normalizeHttpUrl("   ")).toBe("");
    expect(normalizeHttpUrl(undefined)).toBe("");
    expect(normalizeHttpUrl(null)).toBe("");
  });

  it("returns the trimmed https URL when valid", () => {
    expect(normalizeHttpUrl("  https://cdn.example.com/mark.svg  ")).toBe(
      "https://cdn.example.com/mark.svg",
    );
  });

  it("returns null for javascript: / data: / other schemes", () => {
    expect(normalizeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeHttpUrl("data:image/png;base64,abc")).toBeNull();
    expect(normalizeHttpUrl("ftp://files.example.com/x")).toBeNull();
  });
});
