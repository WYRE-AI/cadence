import { describe, it, expect } from "vitest";
import { sanitizeBrandUrl } from "../src/lib/brand.js";

describe("sanitizeBrandUrl (VITE_BRAND_* URL guard)", () => {
  it("keeps https:// and http:// URLs", () => {
    expect(sanitizeBrandUrl("https://cdn.example.com/logo.png")).toBe(
      "https://cdn.example.com/logo.png",
    );
    expect(sanitizeBrandUrl("http://localhost:5173/mark.svg")).toBe(
      "http://localhost:5173/mark.svg",
    );
  });

  it("falls back to empty for javascript: and data:", () => {
    expect(sanitizeBrandUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeBrandUrl("data:image/svg+xml,<svg></svg>")).toBe("");
  });

  it("treats empty / undefined as empty", () => {
    expect(sanitizeBrandUrl("")).toBe("");
    expect(sanitizeBrandUrl(undefined)).toBe("");
  });
});
