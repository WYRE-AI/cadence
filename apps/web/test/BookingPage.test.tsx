import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BookingPage } from "../src/pages/BookingPage.js";
import { httpApiClient } from "../src/api/client.js";
import type { ApiClient } from "../src/api/client.js";
import type { Slot } from "@cadence/shared";

// A slot in mid-June (viewer tz America/New_York is UTC-4 in June, so 13:00Z = 9:00 AM).
// The DateTimePicker fetches the visible month and auto-selects the first open day,
// so the slot must fall inside the month the picker opens on (June 2026, per `now`).
const slots: Slot[] = [
  { start: "2026-06-15T13:00:00.000Z", end: "2026-06-15T13:30:00.000Z", hostIds: ["h1"] },
];

function fakeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    getAvailability: vi.fn(async () => ({ slots })),
    getEventType: vi.fn(async () => ({
      id: "11111111-1111-1111-1111-111111111111", slug: "intro", title: "Intro Call",
      description: null, durationMinutes: 30, location: {}, questions: [], redirectUrl: null,
    })),
    getEventTypeBySlug: vi.fn(),
    getBooking: vi.fn(),
    createBooking: vi.fn(async () => ({ id: "b1", rescheduleToken: "r".repeat(32), cancelToken: "c".repeat(32), hostIds: ["h1"] })),
    reschedule: vi.fn(),
    cancel: vi.fn(),
    getPoll: vi.fn(),
    castBallot: vi.fn(),
    getRoutingForm: vi.fn(),
    evaluateRoutingForm: vi.fn(),
    recordView: vi.fn(async () => {}),
    ...overrides,
  };
}

function renderPage(api: ApiClient, props: { onRedirect?: (url: string) => void } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <BookingPage api={api} eventTypeId="11111111-1111-1111-1111-111111111111" timezone="America/New_York" now={() => new Date("2026-06-10T12:00:00.000Z")} {...props} />
    </QueryClientProvider>,
  );
}

describe("BookingPage", () => {
  it("computes the availability window once — no refetch loop when now() advances each render", async () => {
    // The real default now() is `() => new Date()`, which returns a different
    // instant on every render. If the query range is recomputed inline each
    // render, the react-query key changes every render → infinite refetch loop
    // (observed in prod as 600+ /v1/availability calls → 429s → stuck "Loading…").
    let t = Date.parse("2026-06-10T12:00:00.000Z");
    const advancingNow = () => new Date((t += 1000));
    const getAvailability = vi.fn(async () => ({ slots }));
    const api = fakeApi({ getAvailability });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <BookingPage api={api} eventTypeId="11111111-1111-1111-1111-111111111111" timezone="America/New_York" now={advancingNow} />
      </QueryClientProvider>,
    );
    await screen.findByText("Intro Call");
    await new Promise((r) => setTimeout(r, 250));
    // A stable query key means availability is fetched once, not on every render.
    expect(getAvailability.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("shows slots, then the form after selecting, then confirmation after booking", async () => {
    const api = fakeApi();
    renderPage(api);

    const slotBtn = await screen.findByRole("button", { name: "9:00 AM" });
    await userEvent.click(slotBtn);

    await userEvent.type(screen.getByLabelText(/name/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));

    await waitFor(() => expect(screen.getByText(/you're booked/i)).toBeInTheDocument());
    expect(api.createBooking).toHaveBeenCalledWith(expect.objectContaining({
      eventTypeId: "11111111-1111-1111-1111-111111111111",
      start: "2026-06-15T13:00:00.000Z",
      inviteeEmail: "dana@example.com",
      inviteeTimezone: "America/New_York",
    }));
  });

  it("renders intake questions after slot selection and sends answers when booking", async () => {
    const api = fakeApi({
      getEventType: vi.fn(async () => ({
        id: "11111111-1111-1111-1111-111111111111", slug: "intro", title: "Intro Call",
        description: null, durationMinutes: 30, location: {},
        questions: [{ id: "q1", label: "Company", type: "text" as const, required: true }],
        redirectUrl: null,
      })),
    });
    renderPage(api);

    await userEvent.click(await screen.findByRole("button", { name: "9:00 AM" }));
    await screen.findByLabelText("Company *");

    await userEvent.type(screen.getByLabelText(/^name$/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.type(screen.getByLabelText("Company *"), "Acme");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));

    await waitFor(() => expect(screen.getByText(/you're booked/i)).toBeInTheDocument());
    expect(api.createBooking).toHaveBeenCalledWith(expect.objectContaining({
      answers: [{ questionId: "q1", answer: "Acme" }],
    }));
  });

  it("omits answers from the booking request when there are none", async () => {
    const api = fakeApi();
    renderPage(api);
    await userEvent.click(await screen.findByRole("button", { name: "9:00 AM" }));
    await userEvent.type(screen.getByLabelText(/^name$/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
    await waitFor(() => expect(api.createBooking).toHaveBeenCalled());
    expect(api.createBooking).toHaveBeenCalledWith(expect.objectContaining({ answers: undefined }));
  });

  it("redirects after booking when the event type has a redirectUrl, without rendering confirmation", async () => {
    const onRedirect = vi.fn();
    const api = fakeApi({
      getEventType: vi.fn(async () => ({
        id: "11111111-1111-1111-1111-111111111111", slug: "intro", title: "Intro Call",
        description: null, durationMinutes: 30, location: {}, questions: [],
        redirectUrl: "https://example.com/thanks",
      })),
    });
    renderPage(api, { onRedirect });

    await userEvent.click(await screen.findByRole("button", { name: "9:00 AM" }));
    await userEvent.type(screen.getByLabelText(/name/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));

    await waitFor(() => expect(onRedirect).toHaveBeenCalledWith("https://example.com/thanks"));
    expect(screen.queryByText(/you're booked/i)).not.toBeInTheDocument();
  });

  it("shows a slot-taken message on 409", async () => {
    const { SlotTakenError } = await import("../src/api/client.js");
    const api = fakeApi({ createBooking: vi.fn(async () => { throw new SlotTakenError(); }) });
    renderPage(api);
    await userEvent.click(await screen.findByRole("button", { name: "9:00 AM" }));
    await userEvent.type(screen.getByLabelText(/name/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
    await waitFor(() => expect(screen.getByText(/no longer available/i)).toBeInTheDocument());
  });

  it("fires the page-view beacon once on mount (not per render)", async () => {
    const recordView = vi.fn(async () => {});
    const api = fakeApi({ recordView });
    renderPage(api);
    await screen.findByRole("button", { name: "9:00 AM" }); // page settled
    expect(recordView).toHaveBeenCalledTimes(1);
    expect(recordView).toHaveBeenCalledWith("11111111-1111-1111-1111-111111111111");
  });
});

describe("httpApiClient.getEventTypeBySlug", () => {
  it("fetches /v1/event-types/by-slug/:userSlug/:eventSlug", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: "11111111-1111-1111-1111-111111111111", slug: "intro", title: "Intro Call",
      description: null, durationMinutes: 30, location: {}, questions: [], redirectUrl: null,
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await httpApiClient().getEventTypeBySlug("a", "b");
      expect(fetchMock).toHaveBeenCalledWith("/v1/event-types/by-slug/a/b");
      expect(result.id).toBe("11111111-1111-1111-1111-111111111111");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
