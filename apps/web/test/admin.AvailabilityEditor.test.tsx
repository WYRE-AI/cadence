import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AvailabilityEditor } from "../src/pages/admin/AvailabilityEditor.js";
import type { AdminApiClient } from "../src/api/admin.js";

function api(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return {
    me: vi.fn(), listEventTypes: vi.fn(), listUsers: vi.fn(), createEventType: vi.fn(), updateEventType: vi.fn(),
    getAvailability: vi.fn(async () => ({ timezone: "America/New_York", weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "17:00" }], overrides: [] })),
    saveAvailability: vi.fn(async () => undefined),
    listPolls: vi.fn(), getPoll: vi.fn(), createPoll: vi.fn(), finalizePoll: vi.fn(), cancelPoll: vi.fn(),
    listRoutingForms: vi.fn(), getRoutingForm: vi.fn(), createRoutingForm: vi.fn(), updateRoutingForm: vi.fn(), listCalendars: vi.fn(), disconnectCalendar: vi.fn(), setPrimaryCalendar: vi.fn(), connectCaldav: vi.fn(), googleConnectUrl: vi.fn(() => ""), getBranding: vi.fn(async () => ({ brandName: "Cadence", tagline: "", logoUrl: "", websiteUrl: "", supportEmail: "cadence@example.com", primaryColor: "#EDE947", accentColor: "#00C9DB", footerText: "", hasOverrides: false })), saveBranding: vi.fn(), resetBranding: vi.fn(), getAnalytics: vi.fn(), listPastBookings: vi.fn(), ...over,
  };
}
function rnd(a: AdminApiClient) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><AvailabilityEditor api={a} /></QueryClientProvider>);
}

describe("AvailabilityEditor", () => {
  it("loads current availability and saves edits", async () => {
    const a = api();
    rnd(a);
    await waitFor(() => expect((screen.getByLabelText(/enable Monday/i) as HTMLInputElement).checked).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: /save availability/i }));
    await waitFor(() => expect(a.saveAvailability).toHaveBeenCalledWith(expect.objectContaining({
      timezone: "America/New_York",
      weekly: expect.arrayContaining([{ weekday: 1, startLocal: "09:00", endLocal: "17:00" }]),
    })));
  });
});
