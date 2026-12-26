import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AnalyticsPage } from "../src/pages/admin/AnalyticsPage.js";
import type { AdminApiClient, Analytics } from "../src/api/admin.js";
import type { PastBooking } from "../src/api/outcomes.js";

const pastBookings: PastBooking[] = [
  { id: "b1", eventTypeTitle: "Strategy Session", inviteeName: "Pat Guest", startUtc: "2026-06-10T15:00:00.000Z" },
];

const payload: Analytics = {
  range: { from: "2026-05-17T00:00:00.000Z", to: "2026-06-16T00:00:00.000Z" },
  totals: { created: 12, confirmed: 9, cancelled: 2, completed: 4, no_show: 1 },
  byDay: [
    { day: "2026-06-14T00:00:00.000Z", count: 5 },
    { day: "2026-06-15T00:00:00.000Z", count: 7 },
  ],
  byEventType: [
    { eventTypeId: "et1", title: "Intro Call", count: 8 },
    { eventTypeId: "et2", title: "Deep Dive", count: 4 },
  ],
  byHost: [
    { hostId: "u1", name: "Ana Host", count: 7 },
    { hostId: "u2", name: "Bo Host", count: 5 },
  ],
  cancellationRate: 2 / 12,
  noShowRate: 1 / 5,
  pollConversion: 0.5,
  pageViews: 48,
  viewConversion: 12 / 48,
};

const empty: Analytics = {
  range: payload.range,
  totals: { created: 0, confirmed: 0, cancelled: 0, completed: 0, no_show: 0 },
  byDay: [], byEventType: [], byHost: [],
  cancellationRate: null, noShowRate: null, pollConversion: null,
  pageViews: 0, viewConversion: null,
};

function api(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return {
    me: vi.fn(), listEventTypes: vi.fn(), listUsers: vi.fn(), createEventType: vi.fn(), updateEventType: vi.fn(),
    getAvailability: vi.fn(), saveAvailability: vi.fn(),
    listPolls: vi.fn(), getPoll: vi.fn(), createPoll: vi.fn(), finalizePoll: vi.fn(), cancelPoll: vi.fn(),
    listRoutingForms: vi.fn(), getRoutingForm: vi.fn(), createRoutingForm: vi.fn(), updateRoutingForm: vi.fn(), listCalendars: vi.fn(), disconnectCalendar: vi.fn(), setPrimaryCalendar: vi.fn(), connectCaldav: vi.fn(), googleConnectUrl: vi.fn(() => ""), getBranding: vi.fn(async () => ({ brandName: "Cadence", tagline: "", logoUrl: "", websiteUrl: "", supportEmail: "cadence@example.com", primaryColor: "#EDE947", accentColor: "#00C9DB", footerText: "", hasOverrides: false })), saveBranding: vi.fn(), resetBranding: vi.fn(),
    getAnalytics: vi.fn(async () => payload),
    listPastBookings: vi.fn(async () => pastBookings),
    ...over,
  };
}

function rnd(a: AdminApiClient) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><AnalyticsPage api={a} /></QueryClientProvider>);
}

describe("AnalyticsPage", () => {
  it("renders the stat cards from the analytics payload", async () => {
    rnd(api());
    expect(await screen.findByText("Total bookings")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument(); // total
    expect(screen.getByText("Confirmed")).toBeInTheDocument();
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByText("No-show rate")).toBeInTheDocument();
    expect(screen.getByText("20%")).toBeInTheDocument(); // 1 / 5
    expect(screen.getByText("Poll conversion")).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument(); // 0.5
    expect(screen.getByText("View conversion")).toBeInTheDocument();
    expect(screen.getByText("25%")).toBeInTheDocument(); // 12 bookings / 48 views
  });

  it("renders bars for the by-day, by-event-type and by-host breakdowns", async () => {
    rnd(api());
    expect(await screen.findByText("By day")).toBeInTheDocument();
    expect(screen.getByText("By event type")).toBeInTheDocument();
    expect(screen.getByText("By host")).toBeInTheDocument();
    // Bar labels from each breakdown.
    expect(screen.getByText("Intro Call")).toBeInTheDocument();
    expect(screen.getByText("Deep Dive")).toBeInTheDocument();
    expect(screen.getByText("Ana Host")).toBeInTheDocument();
    expect(screen.getByText("Bo Host")).toBeInTheDocument();
  });

  it("shows an empty state when there are no bookings", async () => {
    rnd(api({ getAnalytics: vi.fn(async () => empty) }));
    expect(await screen.findByText(/no bookings yet/i)).toBeInTheDocument();
    expect(screen.queryByText("By day")).not.toBeInTheDocument();
  });

  it("renders the mark-outcome (past bookings) section", async () => {
    rnd(api());
    // Section heading always shown so hosts can mark outcomes.
    expect(await screen.findByRole("heading", { name: /mark outcomes/i })).toBeInTheDocument();
    // The past booking row appears with its event-type title and invitee.
    expect(await screen.findByText("Strategy Session")).toBeInTheDocument();
    expect(screen.getByText(/Pat Guest/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /completed/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /no-show/i })).toBeInTheDocument();
  });

  it("shows the past-bookings section even when there are no analytics", async () => {
    rnd(api({ getAnalytics: vi.fn(async () => empty) }));
    expect(await screen.findByRole("heading", { name: /mark outcomes/i })).toBeInTheDocument();
    expect(await screen.findByText("Strategy Session")).toBeInTheDocument();
  });

  it("re-queries with a new range when a preset is chosen", async () => {
    const getAnalytics = vi.fn((_from: string, _to: string) => Promise.resolve(payload));
    rnd(api({ getAnalytics }));
    await screen.findByText("Total bookings");

    // Default preset is 30 days — the initial call spans ~30 days.
    const firstCall = getAnalytics.mock.calls[0]!;
    expect(spanDays(firstCall[0], firstCall[1])).toBe(30);

    await userEvent.click(screen.getByRole("button", { name: /7 days/i }));

    await waitFor(() => {
      const last = getAnalytics.mock.calls.at(-1)!;
      expect(spanDays(last[0], last[1])).toBe(7);
    });
  });
});

function spanDays(from: string, to: string): number {
  return Math.round((new Date(to).getTime() - new Date(from).getTime()) / (24 * 60 * 60 * 1000));
}
