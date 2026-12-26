import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { BrandingPage } from "../src/pages/admin/BrandingPage.js";
import type { AdminApiClient } from "../src/api/admin.js";
import { BrandProvider } from "../src/lib/brand.js";

function api(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return {
    me: vi.fn(),
    listEventTypes: vi.fn(),
    listUsers: vi.fn(),
    createEventType: vi.fn(),
    updateEventType: vi.fn(),
    getAvailability: vi.fn(),
    saveAvailability: vi.fn(),
    listPolls: vi.fn(),
    getPoll: vi.fn(),
    createPoll: vi.fn(),
    finalizePoll: vi.fn(),
    cancelPoll: vi.fn(),
    listRoutingForms: vi.fn(),
    getRoutingForm: vi.fn(),
    createRoutingForm: vi.fn(),
    updateRoutingForm: vi.fn(),
    listCalendars: vi.fn(),
    disconnectCalendar: vi.fn(),
    setPrimaryCalendar: vi.fn(),
    connectCaldav: vi.fn(),
    googleConnectUrl: vi.fn(() => ""),
    getBranding: vi.fn(async () => ({
      brandName: "SavedBrand",
      tagline: "",
      logoUrl: "https://cdn.example.com/logo.png",
      websiteUrl: "",
      supportEmail: "cadence@example.com",
      primaryColor: "#EDE947",
      accentColor: "#00C9DB",
      footerText: "",
      hasOverrides: true,
    })),
    saveBranding: vi.fn(),
    resetBranding: vi.fn(),
    getAnalytics: vi.fn(),
    listPastBookings: vi.fn(),
    ...over,
  } as unknown as AdminApiClient;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BrandingPage", () => {
  it("does not overwrite edits made before getBranding resolves", async () => {
    let resolveBranding: (v: Awaited<ReturnType<AdminApiClient["getBranding"]>>) => void = () => {};
    const pending = new Promise<Awaited<ReturnType<AdminApiClient["getBranding"]>>>((resolve) => {
      resolveBranding = resolve;
    });
    const client = api({ getBranding: vi.fn(() => pending) });
    render(
      <BrandProvider>
        <BrandingPage api={client} />
      </BrandProvider>,
    );
    const name = await screen.findByLabelText("Brand name");
    expect(name).toBeDisabled();
    resolveBranding({
      brandName: "SavedBrand",
      tagline: "",
      logoUrl: "",
      websiteUrl: "",
      supportEmail: "cadence@example.com",
      primaryColor: "#EDE947",
      accentColor: "#00C9DB",
      footerText: "",
      hasOverrides: true,
    });
    await waitFor(() => expect(name).not.toBeDisabled());
    await userEvent.clear(name);
    await userEvent.type(name, "Edited");
    expect(name).toHaveValue("Edited");
  });

  it("renders the fallback mark when the draft logo URL is cleared", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo) => {
        if (String(input).includes("/v1/branding")) {
          return {
            ok: true,
            json: async () => ({
              brandName: "SavedBrand",
              tagline: "",
              logoUrl: "https://cdn.example.com/logo.png",
              websiteUrl: "",
              supportEmail: "cadence@example.com",
              primaryColor: "#EDE947",
              accentColor: "#00C9DB",
              footerText: "",
              hasOverrides: true,
            }),
          };
        }
        return { ok: false, status: 404 };
      }),
    );
    const client = api();
    render(
      <BrandProvider>
        <BrandingPage api={client} />
      </BrandProvider>,
    );
    const logo = await screen.findByLabelText("Logo URL");
    await waitFor(() => expect(logo).not.toBeDisabled());
    await waitFor(() => {
      expect(document.querySelector('img[src="https://cdn.example.com/logo.png"]')).toBeTruthy();
    });
    await userEvent.clear(logo);
    await waitFor(() => {
      expect(document.querySelector('img[src="https://cdn.example.com/logo.png"]')).toBeNull();
    });
    expect(screen.getByRole("img", { name: "SavedBrand" })).toBeTruthy();
  });
});
