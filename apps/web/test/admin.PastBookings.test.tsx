import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PastBookings } from "../src/pages/admin/PastBookings.js";
import type { PastBooking, SetOutcomeFn } from "../src/api/outcomes.js";

const bookings: PastBooking[] = [
  { id: "b1", eventTypeTitle: "Intro Call", inviteeName: "Ana Stone", startUtc: "2026-06-10T13:00:00.000Z" },
  { id: "b2", eventTypeTitle: "Strategy", inviteeName: "Bo Lin", startUtc: "2026-06-11T15:30:00.000Z" },
];

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

/** A controlled host that drops a booking once its outcome is recorded — mirrors
 *  how the analytics page refetches and the row disappears. */
function Host({ setOutcomeFn }: { setOutcomeFn: SetOutcomeFn }) {
  const [rows, setRows] = useState(bookings);
  const wrapped: SetOutcomeFn = async (id, outcome) => {
    await setOutcomeFn(id, outcome);
    setRows((rs) => rs.filter((r) => r.id !== id));
  };
  return <PastBookings bookings={rows} timezone="UTC" setOutcomeFn={wrapped} />;
}

describe("PastBookings", () => {
  it("lists past bookings with invitee and start time", async () => {
    wrap(<PastBookings bookings={bookings} timezone="UTC" setOutcomeFn={vi.fn()} />);
    expect(screen.getByText("Intro Call")).toBeInTheDocument();
    expect(screen.getByText(/Ana Stone/)).toBeInTheDocument();
    expect(screen.getByText("Strategy")).toBeInTheDocument();
    expect(screen.getByText(/Bo Lin/)).toBeInTheDocument();
  });

  it("calls the client with the booking id and 'completed' on Completed", async () => {
    const fn = vi.fn(async () => undefined);
    wrap(<PastBookings bookings={bookings} timezone="UTC" setOutcomeFn={fn} />);
    const completed = screen.getAllByRole("button", { name: /completed/i });
    await userEvent.click(completed[0]!);
    expect(fn).toHaveBeenCalledWith("b1", "completed");
  });

  it("calls the client with the booking id and 'no_show' on No-show", async () => {
    const fn = vi.fn(async () => undefined);
    wrap(<PastBookings bookings={bookings} timezone="UTC" setOutcomeFn={fn} />);
    const noShow = screen.getAllByRole("button", { name: /no-show/i });
    await userEvent.click(noShow[1]!);
    expect(fn).toHaveBeenCalledWith("b2", "no_show");
  });

  it("removes a row once its outcome is recorded", async () => {
    const fn = vi.fn(async () => undefined);
    wrap(<Host setOutcomeFn={fn} />);
    expect(screen.getByText("Intro Call")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: /completed/i })[0]!);
    await waitFor(() => expect(screen.queryByText("Intro Call")).not.toBeInTheDocument());
    expect(screen.getByText("Strategy")).toBeInTheDocument();
  });

  it("shows an empty state when there are no past bookings", () => {
    wrap(<PastBookings bookings={[]} timezone="UTC" setOutcomeFn={vi.fn()} />);
    expect(screen.getByText(/no past bookings to review/i)).toBeInTheDocument();
  });
});
