import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Dashboard } from "../src/pages/admin/Dashboard.js";
import type { AdminApiClient, EventType } from "../src/api/admin.js";

const ets: EventType[] = [
  { id: "1", slug: "intro", title: "Intro Call", policy: "ONE_ON_ONE", durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30, maxPerDay: null, redirectUrl: null, capacity: null, location: { type: "phone" }, questions: [], workflows: [] },
];
function api(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return { me: vi.fn(async () => ({ id: "u1", email: "alice@example.com", name: "Alice", slug: "alice" })), listEventTypes: vi.fn(async () => ets), listUsers: vi.fn(), createEventType: vi.fn(), updateEventType: vi.fn(), getAvailability: vi.fn(), saveAvailability: vi.fn(), listPolls: vi.fn(), getPoll: vi.fn(), createPoll: vi.fn(), finalizePoll: vi.fn(), cancelPoll: vi.fn(), listRoutingForms: vi.fn(), getRoutingForm: vi.fn(), createRoutingForm: vi.fn(), updateRoutingForm: vi.fn(), listCalendars: vi.fn(), disconnectCalendar: vi.fn(), setPrimaryCalendar: vi.fn(), connectCaldav: vi.fn(), googleConnectUrl: vi.fn(() => ""), getBranding: vi.fn(async () => ({ brandName: "Cadence", tagline: "", logoUrl: "", websiteUrl: "", supportEmail: "cadence@example.com", primaryColor: "#EDE947", accentColor: "#00C9DB", footerText: "", hasOverrides: false })), saveBranding: vi.fn(), resetBranding: vi.fn(), getAnalytics: vi.fn(), listPastBookings: vi.fn(), ...over };
}
function rnd(a: AdminApiClient) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><Dashboard api={a} onNew={() => {}} onEdit={() => {}} /></QueryClientProvider>);
}

describe("Dashboard", () => {
  it("lists my event types with the friendly /{userSlug}/{eventSlug} booking link", async () => {
    rnd(api());
    expect(await screen.findByText("Intro Call")).toBeInTheDocument();
    // The shared link uses the owner + event slugs, not the raw event-type id.
    const link = await screen.findByText(/\/alice\/intro$/);
    expect(link).toBeInTheDocument();
    expect(link.getAttribute("href")).toBe("/alice/intro");
  });

  it("falls back to the id link until the user's slug loads", async () => {
    rnd(api({ me: vi.fn((): Promise<never> => new Promise(() => {})) })); // me never resolves
    expect(await screen.findByText("Intro Call")).toBeInTheDocument();
    expect(screen.getByText(/\/1$/).getAttribute("href")).toBe("/1");
  });
});
