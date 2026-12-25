import { describe, it, expect, beforeEach } from "vitest";
import { configureEmailBrand, getEmailBrand, resetEmailBrand } from "../src/brand.js";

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
});
