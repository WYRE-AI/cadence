import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { BrandProvider, DEFAULT_FAVICON, useBrand } from "../src/lib/brand.js";
import { PublicShell } from "../src/components/PublicShell.js";

function branding(over: {
  brandName: string;
  logoUrl?: string;
  websiteUrl?: string;
}) {
  return {
    brandName: over.brandName,
    tagline: "",
    logoUrl: over.logoUrl ?? "",
    websiteUrl: over.websiteUrl ?? "",
    supportEmail: "cadence@example.com",
    primaryColor: "#EDE947",
    accentColor: "#00C9DB",
    footerText: "",
    hasOverrides: true,
  };
}

function Probe() {
  const brand = useBrand();
  return <p>{brand.websiteUrl || brand.brandName}</p>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.getElementById("cadence-brand-website")?.remove();
  document.title = "Cadence";
});

describe("BrandProvider", () => {
  it("reloads branding when a visible page regains focus", async () => {
    const responses = [
      branding({ brandName: "Old", websiteUrl: "https://old.example" }),
      branding({ brandName: "New", websiteUrl: "https://new.example" }),
    ];
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = responses[Math.min(calls, responses.length - 1)]!;
        calls += 1;
        return { ok: true, json: async () => body };
      }),
    );

    render(
      <BrandProvider>
        <Probe />
      </BrandProvider>,
    );
    expect(await screen.findByText("https://old.example")).toBeTruthy();

    window.dispatchEvent(new Event("focus"));
    await waitFor(() => {
      expect(screen.getByText("https://new.example")).toBeTruthy();
    });
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("clears a previous logo, favicon, and website link when branding resets to empty", async () => {
    const responses = [
      branding({
        brandName: "Acme",
        logoUrl: "https://cdn.example.com/logo.png",
        websiteUrl: "https://acme.example",
      }),
      branding({ brandName: "Cadence", logoUrl: "", websiteUrl: "" }),
    ];
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = responses[Math.min(calls, responses.length - 1)]!;
        calls += 1;
        return { ok: true, json: async () => body };
      }),
    );

    render(
      <BrandProvider>
        <PublicShell>
          <p>booking</p>
        </PublicShell>
      </BrandProvider>,
    );

    await waitFor(() => {
      expect(document.querySelector('img[src="https://cdn.example.com/logo.png"]')).toBeTruthy();
    });
    expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe(
      "https://cdn.example.com/logo.png",
    );
    expect(document.getElementById("cadence-brand-website")?.getAttribute("href")).toBe(
      "https://acme.example",
    );
    expect(document.querySelector("a.brand")?.getAttribute("href")).toBe("https://acme.example");

    window.dispatchEvent(new Event("focus"));
    await waitFor(() => {
      expect(document.querySelector('img[src="https://cdn.example.com/logo.png"]')).toBeNull();
    });
    expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe(DEFAULT_FAVICON);
    expect(document.getElementById("cadence-brand-website")).toBeNull();
    expect(document.querySelector("a.brand")?.getAttribute("href")).toBe("/");
    expect(document.querySelector(".public-foot a")).toBeNull();
    expect(document.title).toBe("Cadence");
  });
});
