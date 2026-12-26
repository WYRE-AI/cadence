import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CalendarsPage } from "../src/pages/admin/CalendarsPage.js";
import type { AdminApiClient, CalendarsData } from "../src/api/admin.js";

function api(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return {
    me: vi.fn(), listEventTypes: vi.fn(), listUsers: vi.fn(), createEventType: vi.fn(), updateEventType: vi.fn(),
    getAvailability: vi.fn(), saveAvailability: vi.fn(), listPolls: vi.fn(), getPoll: vi.fn(),
    createPoll: vi.fn(), finalizePoll: vi.fn(), cancelPoll: vi.fn(), listRoutingForms: vi.fn(),
    getRoutingForm: vi.fn(), createRoutingForm: vi.fn(), updateRoutingForm: vi.fn(),
    getAnalytics: vi.fn(), listPastBookings: vi.fn(),
    listCalendars: vi.fn(), disconnectCalendar: vi.fn(), setPrimaryCalendar: vi.fn(),
    connectCaldav: vi.fn(),
    googleConnectUrl: vi.fn(() => "/v1/admin/calendars/google/connect"),
    getBranding: vi.fn(async () => ({
      brandName: "Cadence", tagline: "", logoUrl: "", websiteUrl: "",
      supportEmail: "cadence@example.com", primaryColor: "#EDE947", accentColor: "#00C9DB",
      footerText: "", hasOverrides: false,
    })),
    saveBranding: vi.fn(), resetBranding: vi.fn(),
    ...over,
  } as unknown as AdminApiClient;
}

function rnd(a: AdminApiClient) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><CalendarsPage api={a} /></QueryClientProvider>);
}

const connected: CalendarsData = {
  googleConfigured: true,
  zoomConfigured: false,
  calendars: [
    { id: "c1", provider: "m365", externalId: "host@example.com", isPrimary: true },
    { id: "c2", provider: "google", externalId: "host@gmail.com", isPrimary: false },
  ],
};

describe("CalendarsPage", () => {
  it("lists connected calendars and marks the primary", async () => {
    rnd(api({ listCalendars: vi.fn(async () => connected) }));
    expect(await screen.findByText("Microsoft 365")).toBeInTheDocument();
    expect(screen.getByText("Google Calendar")).toBeInTheDocument();
    expect(screen.getByText("Primary")).toBeInTheDocument();
  });

  it("set-primary and disconnect call the client", async () => {
    const setPrimaryCalendar = vi.fn(async () => {});
    const disconnectCalendar = vi.fn(async () => {});
    rnd(api({ listCalendars: vi.fn(async () => connected), setPrimaryCalendar, disconnectCalendar }));
    await screen.findByText("Google Calendar");
    await userEvent.click(screen.getByRole("button", { name: /make primary/i }));
    expect(setPrimaryCalendar).toHaveBeenCalledWith("c2");
    await userEvent.click(screen.getAllByRole("button", { name: /disconnect/i })[0]!);
    expect(disconnectCalendar).toHaveBeenCalled();
  });

  it("disables the connect button when Google is not configured", async () => {
    rnd(api({ listCalendars: vi.fn(async () => ({ googleConfigured: false, zoomConfigured: false, calendars: [] })) }));
    const btn = await screen.findByRole("button", { name: /connect google calendar/i });
    expect(btn).toBeDisabled();
  });

  it("submits the CalDAV form with the right payload and refetches on success", async () => {
    const connectCaldav = vi.fn(async () => ({ id: "c3", provider: "caldav", externalId: "https://dav/cal", isPrimary: false }));
    const listCalendars = vi.fn(async () => connected);
    rnd(api({ listCalendars, connectCaldav }));
    await screen.findByText("Google Calendar");

    await userEvent.click(screen.getByRole("button", { name: /add caldav calendar/i }));
    await userEvent.type(screen.getByLabelText(/server url/i), "https://caldav.icloud.com");
    await userEvent.type(screen.getByLabelText(/username/i), "host@icloud.com");
    await userEvent.type(screen.getByLabelText(/app password/i), "abcd-efgh-ijkl-mnop");
    await userEvent.click(screen.getByRole("button", { name: /^connect$/i }));

    expect(connectCaldav).toHaveBeenCalledWith({
      serverUrl: "https://caldav.icloud.com",
      username: "host@icloud.com",
      appPassword: "abcd-efgh-ijkl-mnop",
    });
    // Success refetches the list (initial load + invalidation) and clears the form.
    await waitFor(() => expect(listCalendars.mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.queryByLabelText(/server url/i)).not.toBeInTheDocument());
  });

  it("includes the optional calendar URL when provided", async () => {
    const connectCaldav = vi.fn(async () => ({ id: "c3", provider: "caldav", externalId: "https://dav/work", isPrimary: false }));
    rnd(api({ listCalendars: vi.fn(async () => connected), connectCaldav }));
    await screen.findByText("Google Calendar");

    await userEvent.click(screen.getByRole("button", { name: /add caldav calendar/i }));
    await userEvent.type(screen.getByLabelText(/server url/i), "https://caldav.fastmail.com");
    await userEvent.type(screen.getByLabelText(/username/i), "host@fastmail.com");
    await userEvent.type(screen.getByLabelText(/app password/i), "secret-pass");
    await userEvent.type(screen.getByLabelText(/calendar url/i), "https://dav/work");
    await userEvent.click(screen.getByRole("button", { name: /^connect$/i }));

    expect(connectCaldav).toHaveBeenCalledWith({
      serverUrl: "https://caldav.fastmail.com",
      username: "host@fastmail.com",
      appPassword: "secret-pass",
      calendarUrl: "https://dav/work",
    });
  });

  it("surfaces an inline error when the CalDAV connect fails", async () => {
    const connectCaldav = vi.fn(async () => { throw new Error("caldav_connect_failed"); });
    rnd(api({ listCalendars: vi.fn(async () => connected), connectCaldav }));
    await screen.findByText("Google Calendar");

    await userEvent.click(screen.getByRole("button", { name: /add caldav calendar/i }));
    await userEvent.type(screen.getByLabelText(/server url/i), "https://caldav.icloud.com");
    await userEvent.type(screen.getByLabelText(/username/i), "host@icloud.com");
    await userEvent.type(screen.getByLabelText(/app password/i), "wrong");
    await userEvent.click(screen.getByRole("button", { name: /^connect$/i }));

    expect(await screen.findByText(/could not connect/i)).toBeInTheDocument();
    // The form stays open so the host can fix the credentials.
    expect(screen.getByLabelText(/server url/i)).toBeInTheDocument();
  });
});
