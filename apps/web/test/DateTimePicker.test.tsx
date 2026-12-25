import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Slot } from "@cadence/shared";
import type { ApiClient } from "../src/api/client.js";
import { DateTimePicker } from "../src/components/DateTimePicker.js";

// All slots live in June 2026 (viewer tz America/New_York). Each ISO instant is
// UTC; in New_York (UTC-4 in June) 13:00Z = 9:00 AM, 17:00Z = 1:00 PM.
const slots: Slot[] = [
  { start: "2026-06-03T13:00:00.000Z", end: "2026-06-03T13:30:00.000Z", hostIds: ["h1"] },
  { start: "2026-06-03T17:00:00.000Z", end: "2026-06-03T17:30:00.000Z", hostIds: ["h1"] },
  { start: "2026-06-10T13:00:00.000Z", end: "2026-06-10T13:30:00.000Z", hostIds: ["h1"] },
];

function fakeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    getAvailability: vi.fn(async () => ({ slots })),
    getEventType: vi.fn(),
    getEventTypeBySlug: vi.fn(),
    getBooking: vi.fn(),
    createBooking: vi.fn(),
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

function renderPicker(api: ApiClient, props: Partial<React.ComponentProps<typeof DateTimePicker>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <DateTimePicker
        api={api}
        eventTypeId="11111111-1111-1111-1111-111111111111"
        timezone="America/New_York"
        selected={null}
        onSelect={() => {}}
        now={() => new Date("2026-06-01T12:00:00.000Z")}
        {...props}
      />
    </QueryClientProvider>,
  );
}

describe("DateTimePicker", () => {
  it("derives available days and auto-selects the first open day, showing its times", async () => {
    renderPicker(fakeApi());
    // June 3 has openings → enabled; June 4 does not.
    await waitFor(() => expect(within3rd()).toBeEnabled());
    expect(getDayButton("June 4,")).toBeDisabled();
    // Auto-selected the first open day (June 3) → its two times render.
    expect(await screen.findByRole("button", { name: "9:00 AM" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1:00 PM" })).toBeInTheDocument();
  });

  it("swaps the times column when another day is clicked", async () => {
    renderPicker(fakeApi());
    await screen.findByRole("button", { name: "9:00 AM" });
    await userEvent.click(within10th());
    // June 10 has only the 9:00 AM slot; the 1:00 PM slot is gone.
    await waitFor(() => expect(screen.queryByRole("button", { name: "1:00 PM" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "9:00 AM" })).toBeInTheDocument();
  });

  it("calls onSelect with the slot when a time is clicked", async () => {
    const onSelect = vi.fn();
    renderPicker(fakeApi(), { onSelect });
    await userEvent.click(await screen.findByRole("button", { name: "1:00 PM" }));
    expect(onSelect).toHaveBeenCalledWith(slots[1]);
  });

  it("advances to the next month and refetches with a new range", async () => {
    const getAvailability = vi.fn(async () => ({ slots: [] as Slot[] }));
    const api = fakeApi({ getAvailability });
    // Seed June with the real slots, July with none.
    (getAvailability as any).mockImplementation(async (params: { rangeStart: string }) =>
      params.rangeStart.startsWith("2026-06") ? { slots } : { slots: [] },
    );
    renderPicker(api);
    await screen.findByText("June 2026");
    await userEvent.click(screen.getByRole("button", { name: /next month/i }));
    await screen.findByText("July 2026");
    await waitFor(() => expect(getAvailability).toHaveBeenCalledTimes(2));
  });

  it("auto-advances to the first month that has openings when the current month is empty", async () => {
    // June fully booked, July open — the picker should hop to July on its own.
    const julySlots: Slot[] = [
      { start: "2026-07-06T13:00:00.000Z", end: "2026-07-06T13:30:00.000Z", hostIds: ["h1"] },
    ];
    const getAvailability = vi.fn(async (params: { rangeStart: string }) =>
      params.rangeStart.startsWith("2026-06") ? { slots: [] as Slot[] } : { slots: julySlots },
    );
    renderPicker(fakeApi({ getAvailability }));
    // No user interaction: lands on July and shows its 9:00 AM opening.
    expect(await screen.findByText("July 2026")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "9:00 AM" })).toBeInTheDocument();
  });

  it("settles on the current month with an empty state when nothing is open within the scan window", async () => {
    // Every month empty → auto-advance scans a few months, gives up, and returns to June.
    const api = fakeApi({ getAvailability: vi.fn(async () => ({ slots: [] })) });
    renderPicker(api);
    expect(await screen.findByText(/no openings in june/i)).toBeInTheDocument();
  });

  it("does not loop-refetch when now() advances on every render (loop guard)", async () => {
    let t = Date.parse("2026-06-01T12:00:00.000Z");
    const advancingNow = () => new Date((t += 1000));
    const getAvailability = vi.fn(async () => ({ slots }));
    const api = fakeApi({ getAvailability });
    renderPicker(api, { now: advancingNow });
    await screen.findByText("June 2026");
    await new Promise((r) => setTimeout(r, 250));
    // The range is derived from STABLE visibleMonth state, not from now() each
    // render → a stable query key → a bounded number of fetches.
    expect(getAvailability.mock.calls.length).toBeLessThanOrEqual(3);
  });
});

function within3rd() {
  return getDayButton("June 3,");
}
function within10th() {
  return getDayButton("June 10,");
}
function getDayButton(name: string) {
  const cell = screen.getByRole("gridcell", { name: new RegExp(name) });
  return cell.querySelector("button")!;
}
