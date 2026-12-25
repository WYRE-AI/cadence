import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ManageBookingPage } from "../src/pages/ManageBookingPage.js";
import { SlotTakenError } from "../src/api/client.js";
import { defaultTimezone, formatSlotTime } from "../src/lib/time.js";
import type { Slot } from "@cadence/shared";
import type { ApiClient } from "../src/api/client.js";
import type { BookingForReschedule } from "../src/api/types.js";

// Pin the picker's clock so the visible month is deterministic, and anchor the
// booking + the open slot to that month so the slot button renders without
// paging. Labels are derived from the viewer's own tz (defaultTimezone) so the
// assertions hold on any machine, mirroring the DateTimePicker.
const NOW = () => new Date("2026-06-10T12:00:00.000Z");

const FUTURE_BOOKING: BookingForReschedule = {
  eventTypeId: "et-1",
  eventSlug: "intro",
  userSlug: "alice",
  title: "Intro call",
  durationMinutes: 30,
  start: "2026-06-15T15:00:00.000Z",
  end: "2026-06-15T15:30:00.000Z",
};

const NEW_SLOT: Slot = { start: "2026-06-20T16:00:00.000Z", end: "2026-06-20T16:30:00.000Z", hostIds: ["h1"] };
const NEW_SLOT_LABEL = formatSlotTime(NEW_SLOT.start, defaultTimezone());

function fakeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    getAvailability: vi.fn(async () => ({ slots: [] })),
    getEventType: vi.fn(),
    getEventTypeBySlug: vi.fn(),
    getBooking: vi.fn(),
    createBooking: vi.fn(),
    reschedule: vi.fn(),
    cancel: vi.fn(async () => undefined),
    getPoll: vi.fn(),
    castBallot: vi.fn(),
    getRoutingForm: vi.fn(),
    evaluateRoutingForm: vi.fn(),
    recordView: vi.fn(async () => {}),
    ...overrides,
  };
}

function renderPage(api: ApiClient, mode: "cancel" | "reschedule", token = "t".repeat(32)) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ManageBookingPage api={api} mode={mode} token={token} now={NOW} />
    </QueryClientProvider>,
  );
}

describe("ManageBookingPage cancel", () => {
  it("cancels on confirm and shows a cancelled message", async () => {
    const api = fakeApi();
    renderPage(api, "cancel");
    await userEvent.click(screen.getByRole("button", { name: /cancel my booking/i }));
    await waitFor(() => expect(screen.getByText(/booking cancelled/i)).toBeInTheDocument());
    expect(api.cancel).toHaveBeenCalledWith("t".repeat(32));
  });

  it("shows a not-found message when the token is unknown (404)", async () => {
    const api = fakeApi({ cancel: vi.fn(async () => { throw new Error("request failed: 404"); }) });
    renderPage(api, "cancel");
    await userEvent.click(screen.getByRole("button", { name: /cancel my booking/i }));
    await waitFor(() => expect(screen.getByText(/couldn't find that booking/i)).toBeInTheDocument());
  });
});

function rescheduleApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return fakeApi({
    getBooking: vi.fn(async () => FUTURE_BOOKING),
    getAvailability: vi.fn(async () => ({ slots: [NEW_SLOT] })),
    ...overrides,
  });
}

describe("ManageBookingPage reschedule", () => {
  it("shows the current booking time and the picker", async () => {
    const api = rescheduleApi();
    renderPage(api, "reschedule");
    await waitFor(() => expect(screen.getByText(/reschedule intro call/i)).toBeInTheDocument());
    // "Currently booked for …" reflects the booking's existing start time.
    expect(screen.getByText(/currently booked for/i)).toBeInTheDocument();
    // The DateTimePicker renders a slot button for the available new time.
    await waitFor(() => expect(screen.getByRole("button", { name: NEW_SLOT_LABEL })).toBeInTheDocument());
  });

  it("picking a new time and confirming calls reschedule with {token,start,end}", async () => {
    const api = rescheduleApi();
    renderPage(api, "reschedule");
    const slotBtn = await screen.findByRole("button", { name: NEW_SLOT_LABEL });
    await userEvent.click(slotBtn);
    await userEvent.click(await screen.findByRole("button", { name: /confirm new time/i }));
    await waitFor(() =>
      expect(api.reschedule).toHaveBeenCalledWith("t".repeat(32), { start: NEW_SLOT.start, end: NEW_SLOT.end }),
    );
  });

  it("shows the rescheduled success state on success", async () => {
    const api = rescheduleApi({ reschedule: vi.fn(async () => ({ id: "b1", rescheduleToken: "r", cancelToken: "c", hostIds: [] })) });
    renderPage(api, "reschedule");
    await userEvent.click(await screen.findByRole("button", { name: NEW_SLOT_LABEL }));
    await userEvent.click(await screen.findByRole("button", { name: /confirm new time/i }));
    await waitFor(() => expect(screen.getByText(/booking rescheduled/i)).toBeInTheDocument());
  });

  it("surfaces the slot-taken error on 409", async () => {
    const api = rescheduleApi({ reschedule: vi.fn(async () => { throw new SlotTakenError(); }) });
    renderPage(api, "reschedule");
    await userEvent.click(await screen.findByRole("button", { name: NEW_SLOT_LABEL }));
    await userEvent.click(await screen.findByRole("button", { name: /confirm new time/i }));
    await waitFor(() => expect(screen.getByText(/that time was just taken/i)).toBeInTheDocument());
  });

  it("shows the friendly not-found card when the booking can't be loaded", async () => {
    const api = rescheduleApi({ getBooking: vi.fn(async () => { throw new Error("request failed: 404"); }) });
    renderPage(api, "reschedule");
    await waitFor(() => expect(screen.getByText(/it may have been cancelled/i)).toBeInTheDocument());
  });
});
