import { describe, it, expect } from "vitest";
import { brandingOverridesInput, BRAND_HEX_COLOR } from "../src/branding.js";

describe("BRAND_HEX_COLOR", () => {
  it("accepts #RRGGBB only", () => {
    expect(BRAND_HEX_COLOR.test("#00C9DB")).toBe(true);
    expect(BRAND_HEX_COLOR.test("#fff")).toBe(false);
    expect(BRAND_HEX_COLOR.test("red; } body {")).toBe(false);
  });
});

describe("brandingOverridesInput", () => {
  it("rejects javascript: and data: URLs", () => {
    expect(brandingOverridesInput.safeParse({ logoUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(brandingOverridesInput.safeParse({ websiteUrl: "data:text/html,x" }).success).toBe(false);
  });

  it("rejects unsafe colors and overlong names", () => {
    expect(brandingOverridesInput.safeParse({ primaryColor: "red" }).success).toBe(false);
    expect(brandingOverridesInput.safeParse({ brandName: "x".repeat(81) }).success).toBe(false);
  });
});
