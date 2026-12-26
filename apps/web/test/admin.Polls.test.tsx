import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PollsPage } from "../src/pages/admin/PollsPage.js";
import { PollEditor } from "../src/pages/admin/PollEditor.js";
import { PollDetail } from "../src/pages/admin/PollDetail.js";
import type { AdminApiClient, PollDetailData, PollListItem } from "../src/api/admin.js";
import type { ApiClient } from "../src/api/client.js";

const polls: PollListItem[] = [
  { id: "p1", eventTypeId: "et1", title: "Team sync", status: "open", winningOptionId: null, bookingId: null, createdAt: "2026-06-10T00:00:00.000Z", optionCount: 3, voterCount: 2 },
  { id: "p2", eventTypeId: "et1", title: "Retro", status: "finalized", winningOptionId: "o9", bookingId: "b1", createdAt: "2026-06-09T00:00:00.000Z", optionCount: 2, voterCount: 5 },
];

const openPoll: PollDetailData = {
  id: "p1", eventTypeId: "et1", title: "Team sync", status: "open",
  winningOptionId: null, bookingId: null, createdAt: "2026-06-10T00:00:00.000Z",
  options: [
    { id: "o1", start: "2026-06-17T13:00:00.000Z", end: "2026-06-17T13:30:00.000Z", votes: [
      { name: "Ana", email: "ana@example.com", response: "yes" },
      { name: "Bo", email: "bo@example.com", response: "maybe" },
    ] },
    { id: "o2", start: "2026-06-18T13:00:00.000Z", end: "2026-06-18T13:30:00.000Z", votes: [] },
  ],
};

function api(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return {
    me: vi.fn(), listEventTypes: vi.fn(async () => [
      { id: "et1", slug: "intro", title: "Intro Call", policy: "ONE_ON_ONE" as const, durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30, maxPerDay: null, redirectUrl: null, capacity: null, location: { type: "phone" }, questions: [], workflows: [] },
    ]),
    listUsers: vi.fn(), createEventType: vi.fn(), updateEventType: vi.fn(), getAvailability: vi.fn(), saveAvailability: vi.fn(),
    listPolls: vi.fn(async () => polls),
    getPoll: vi.fn(async () => openPoll),
    createPoll: vi.fn(async (i) => ({ id: "p-new", eventTypeId: i.eventTypeId, title: i.title, status: "open" as const, options: [] })),
    finalizePoll: vi.fn(async () => undefined),
    cancelPoll: vi.fn(async () => undefined),
    listRoutingForms: vi.fn(), getRoutingForm: vi.fn(), createRoutingForm: vi.fn(), updateRoutingForm: vi.fn(), listCalendars: vi.fn(), disconnectCalendar: vi.fn(), setPrimaryCalendar: vi.fn(), connectCaldav: vi.fn(), googleConnectUrl: vi.fn(() => ""), getBranding: vi.fn(async () => ({ brandName: "Cadence", tagline: "", logoUrl: "", websiteUrl: "", supportEmail: "cadence@example.com", primaryColor: "#EDE947", accentColor: "#00C9DB", footerText: "", hasOverrides: false })), saveBranding: vi.fn(), resetBranding: vi.fn(),
    getAnalytics: vi.fn(), listPastBookings: vi.fn(),
    ...over,
  };
}

// Cast keeps this fake stable while the public ApiClient interface grows (poll voting methods).
function publicApi(): ApiClient {
  return {
    getAvailability: vi.fn(async () => ({ slots: [
      { start: "2026-06-17T13:00:00.000Z", end: "2026-06-17T13:30:00.000Z", hostIds: [] },
      { start: "2026-06-17T14:00:00.000Z", end: "2026-06-17T14:30:00.000Z", hostIds: [] },
      { start: "2026-06-18T13:00:00.000Z", end: "2026-06-18T13:30:00.000Z", hostIds: [] },
    ] })),
  } as unknown as ApiClient;
}

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("PollsPage", () => {
  it("lists polls with status and counts", async () => {
    wrap(<PollsPage api={api()} onNew={vi.fn()} onOpen={vi.fn()} />);
    expect(await screen.findByText("Team sync")).toBeInTheDocument();
    expect(screen.getByText("Retro")).toBeInTheDocument();
    expect(screen.getByText("open")).toBeInTheDocument();
    expect(screen.getByText("finalized")).toBeInTheDocument();
    expect(screen.getByText("3 options")).toBeInTheDocument();
    expect(screen.getByText("5 voters")).toBeInTheDocument();
  });

  it("navigates to a poll on row click and to the editor via New poll", async () => {
    const onNew = vi.fn(); const onOpen = vi.fn();
    wrap(<PollsPage api={api()} onNew={onNew} onOpen={onOpen} />);
    await userEvent.click(await screen.findByText("Team sync"));
    expect(onOpen).toHaveBeenCalledWith("p1");
    await userEvent.click(screen.getByRole("button", { name: /new poll/i }));
    expect(onNew).toHaveBeenCalled();
  });

  it("shows an empty state when there are no polls", async () => {
    wrap(<PollsPage api={api({ listPolls: vi.fn(async () => []) })} onNew={vi.fn()} onOpen={vi.fn()} />);
    expect(await screen.findByText(/no polls yet/i)).toBeInTheDocument();
  });
});

describe("PollEditor", () => {
  function rndEditor(a = api(), onSaved = vi.fn()) {
    wrap(<PollEditor api={a} publicApi={publicApi()} timezone="UTC" onSaved={onSaved} />);
    return onSaved;
  }

  it("requires a title", async () => {
    const a = api();
    rndEditor(a);
    await userEvent.click(screen.getByRole("button", { name: /create poll/i }));
    expect(screen.getByText(/title is required/i)).toBeInTheDocument();
    expect(a.createPoll).not.toHaveBeenCalled();
  });

  it("requires at least 2 selected time options", async () => {
    const a = api();
    rndEditor(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Team sync");
    await userEvent.selectOptions(await screen.findByLabelText(/event type/i), "et1");
    const boxes = await screen.findAllByRole("checkbox");
    await userEvent.click(boxes[0]!);
    await userEvent.click(screen.getByRole("button", { name: /create poll/i }));
    expect(screen.getByText(/at least 2 time options/i)).toBeInTheDocument();
    expect(a.createPoll).not.toHaveBeenCalled();
  });

  it("submits the chosen slots as poll options and navigates to the detail", async () => {
    const a = api();
    const onSaved = rndEditor(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Team sync");
    await userEvent.selectOptions(await screen.findByLabelText(/event type/i), "et1");
    const boxes = await screen.findAllByRole("checkbox");
    await userEvent.click(boxes[0]!);
    await userEvent.click(boxes[2]!);
    await userEvent.click(screen.getByRole("button", { name: /create poll/i }));
    expect(a.createPoll).toHaveBeenCalledWith({
      eventTypeId: "et1",
      title: "Team sync",
      options: [
        { start: "2026-06-17T13:00:00.000Z", end: "2026-06-17T13:30:00.000Z" },
        { start: "2026-06-18T13:00:00.000Z", end: "2026-06-18T13:30:00.000Z" },
      ],
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "p-new" })));
  });
});

describe("PollDetail", () => {
  function rndDetail(a = api()) {
    wrap(<PollDetail api={a} pollId="p1" timezone="UTC" />);
    return a;
  }

  it("renders option tallies, voter names and the public voting link", async () => {
    rndDetail();
    expect(await screen.findByText("Team sync")).toBeInTheDocument();
    expect(screen.getByText("1 yes")).toBeInTheDocument();
    expect(screen.getByText("1 maybe")).toBeInTheDocument();
    expect(screen.getByText(/Ana — yes/)).toBeInTheDocument();
    expect(screen.getByText(/Bo — maybe/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp("/poll/p1$"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
  });

  it("finalizes a poll by booking an option", async () => {
    const a = rndDetail();
    const buttons = await screen.findAllByRole("button", { name: /book this slot/i });
    await userEvent.click(buttons[0]!);
    expect(a.finalizePoll).toHaveBeenCalledWith("p1", "o1");
  });

  it("surfaces slot_taken when the winning slot was booked in the meantime", async () => {
    const a = rndDetail(api({ finalizePoll: vi.fn(async () => { throw new Error("slot_taken"); }) }));
    const buttons = await screen.findAllByRole("button", { name: /book this slot/i });
    await userEvent.click(buttons[0]!);
    expect(await screen.findByText(/booked in the meantime/i)).toBeInTheDocument();
    expect(a.finalizePoll).toHaveBeenCalledWith("p1", "o1");
  });

  it("surfaces no_yes_votes as an inline error", async () => {
    rndDetail(api({ finalizePoll: vi.fn(async () => { throw new Error("no_yes_votes"); }) }));
    const buttons = await screen.findAllByRole("button", { name: /book this slot/i });
    await userEvent.click(buttons[1]!);
    expect(await screen.findByText(/nobody voted yes/i)).toBeInTheDocument();
  });

  it("cancels an open poll", async () => {
    const a = rndDetail();
    await userEvent.click(await screen.findByRole("button", { name: /cancel poll/i }));
    expect(a.cancelPoll).toHaveBeenCalledWith("p1");
  });

  it("highlights the winner and hides actions once finalized", async () => {
    rndDetail(api({ getPoll: vi.fn(async () => ({
      ...openPoll, status: "finalized" as const, winningOptionId: "o1", bookingId: "b1",
    })) }));
    expect(await screen.findByText("Winner")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /book this slot/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /cancel poll/i })).not.toBeInTheDocument();
  });
});
