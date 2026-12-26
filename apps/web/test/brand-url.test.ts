import { describe, it, expect } from "vitest";
import { sanitizeBrandColor, sanitizeBrandUrl } from "../src/lib/brand.js";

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

describe("sanitizeBrandColor (#RRGGBB guard)", () => {
  it("keeps valid hex colors", () => {
    expect(sanitizeBrandColor("#EDE947", "#000000")).toBe("#EDE947");
    expect(sanitizeBrandColor(" #00C9DB ", "#000000")).toBe("#00C9DB");
  });

  it("falls back for non-hex / CSS-injection values", () => {
    expect(sanitizeBrandColor("red; } body {", "#EDE947")).toBe("#EDE947");
    expect(sanitizeBrandColor("#fff", "#EDE947")).toBe("#EDE947");
    expect(sanitizeBrandColor("javascript:alert(1)", "#00C9DB")).toBe("#00C9DB");
    expect(sanitizeBrandColor(undefined, "#00C9DB")).toBe("#00C9DB");
  });
});

