import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PollPage } from "../src/pages/PollPage.js";
import { PollClosedError, httpApiClient } from "../src/api/client.js";
import type { ApiClient } from "../src/api/client.js";
import type { PublicPoll } from "../src/api/types.js";

const POLL_ID = "22222222-2222-2222-2222-222222222222";

function makePoll(overrides: Partial<PublicPoll> = {}): PublicPoll {
  return {
    id: POLL_ID,
    title: "Q3 Planning",
    status: "open",
    eventType: { title: "Team Sync", durationMinutes: 30, location: { type: "google_meet" } },
    options: [
      {
        id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        start: "2026-06-01T13:00:00.000Z",
        end: "2026-06-01T13:30:00.000Z",
        votes: [
          { name: "Alice", response: "yes" },
          { name: "Bob", response: "maybe" },
        ],
      },
      {
        id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        start: "2026-06-02T13:00:00.000Z",
        end: "2026-06-02T13:30:00.000Z",
        votes: [],
      },
    ],
    winningOptionId: null,
    ...overrides,
  };
}

function fakeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    getAvailability: vi.fn(async () => ({ slots: [] })),
    getEventType: vi.fn(),
    getEventTypeBySlug: vi.fn(),
    getBooking: vi.fn(),
    createBooking: vi.fn(),
    reschedule: vi.fn(),
    cancel: vi.fn(),
    getPoll: vi.fn(async () => makePoll()),
    castBallot: vi.fn(async () => undefined),
    getRoutingForm: vi.fn(),
    evaluateRoutingForm: vi.fn(),
    recordView: vi.fn(async () => {}),
    ...overrides,
  };
}

function renderPage(api: ApiClient) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PollPage api={api} pollId={POLL_ID} timezone="America/New_York" />
    </QueryClientProvider>,
  );
}

describe("PollPage", () => {
  it("renders the poll header, options in local time, and current tallies", async () => {
    renderPage(fakeApi());

    expect(await screen.findByText("Q3 Planning")).toBeInTheDocument();
    expect(screen.getByText(/team sync/i)).toBeInTheDocument();
    expect(screen.getByText(/30 min/i)).toBeInTheDocument();

    // 13:00 UTC → 9:00 AM in America/New_York
    const optionOne = screen.getByRole("group", { name: /monday, june 1.*9:00 am/i });
    expect(within(optionOne).getByText(/1 yes/)).toBeInTheDocument();
    expect(within(optionOne).getByText(/1 maybe/)).toBeInTheDocument();
    expect(within(optionOne).getByText(/alice \(yes\)/i)).toBeInTheDocument();
    expect(within(optionOne).getByText(/bob \(maybe\)/i)).toBeInTheDocument();

    const optionTwo = screen.getByRole("group", { name: /tuesday, june 2/i });
    expect(within(optionTwo).getByText(/no votes yet/i)).toBeInTheDocument();
  });

  it("submits a ballot with a response for every option and shows the thank-you state", async () => {
    const api = fakeApi();
    renderPage(api);

    const optionOne = await screen.findByRole("group", { name: /monday, june 1/i });
    const optionTwo = screen.getByRole("group", { name: /tuesday, june 2/i });
    await userEvent.click(within(optionOne).getByRole("radio", { name: /yes/i }));
    await userEvent.click(within(optionTwo).getByRole("radio", { name: /maybe/i }));

    await userEvent.type(screen.getByLabelText(/name/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.click(screen.getByRole("button", { name: /submit/i }));

    await waitFor(() => expect(screen.getByText(/your vote is in/i)).toBeInTheDocument());
    expect(api.castBallot).toHaveBeenCalledWith(POLL_ID, {
      voterName: "Dana",
      voterEmail: "dana@example.com",
      votes: [
        { optionId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", response: "yes" },
        { optionId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", response: "maybe" },
      ],
    });
  });

  it("blocks submission when name is missing or email is invalid", async () => {
    const api = fakeApi();
    renderPage(api);
    await screen.findByText("Q3 Planning");

    await userEvent.click(screen.getByRole("button", { name: /submit/i }));
    expect(screen.getByText(/enter your name/i)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/name/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "not-an-email");
    await userEvent.click(screen.getByRole("button", { name: /submit/i }));
    expect(screen.getByText(/valid email/i)).toBeInTheDocument();

    expect(api.castBallot).not.toHaveBeenCalled();
  });

  it("renders a finalized poll read-only with the winning option highlighted", async () => {
    const api = fakeApi({
      getPoll: vi.fn(async () => makePoll({ status: "finalized", winningOptionId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" })),
    });
    renderPage(api);

    const winner = await screen.findByRole("group", { name: /monday, june 1.*booked/i });
    expect(within(winner).getByText(/booked/i)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /submit/i })).not.toBeInTheDocument();
    // tallies stay visible
    expect(screen.getByText(/alice \(yes\)/i)).toBeInTheDocument();
  });

  it("renders a cancelled poll read-only with a cancelled notice", async () => {
    const api = fakeApi({ getPoll: vi.fn(async () => makePoll({ status: "cancelled" })) });
    renderPage(api);

    expect(await screen.findByText(/this poll was cancelled/i)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /submit/i })).not.toBeInTheDocument();
  });

  it("surfaces a closed-poll error when the ballot hits a 409", async () => {
    const api = fakeApi({ castBallot: vi.fn(async () => { throw new PollClosedError(); }) });
    renderPage(api);

    await screen.findByText("Q3 Planning");
    await userEvent.type(screen.getByLabelText(/name/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.click(screen.getByRole("button", { name: /submit/i }));

    await waitFor(() => expect(screen.getByText(/no longer accepting votes/i)).toBeInTheDocument());
    expect(screen.queryByText(/your vote is in/i)).not.toBeInTheDocument();
  });

  it("shows a friendly not-found with a link home for an unknown poll", async () => {
    const api = fakeApi({ getPoll: vi.fn(async () => { throw new Error("request failed: 404"); }) });
    renderPage(api);

    expect(await screen.findByText(/couldn't find that poll/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /home/i })).toHaveAttribute("href", "/");
  });
});

describe("httpApiClient polls", () => {
  it("getPoll fetches /v1/polls/:id", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(makePoll()), {
      status: 200, headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const poll = await httpApiClient().getPoll(POLL_ID);
      expect(fetchMock).toHaveBeenCalledWith(`/v1/polls/${POLL_ID}`);
      expect(poll.id).toBe(POLL_ID);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("castBallot posts JSON and maps 409 to PollClosedError", async () => {
    const ballot = {
      voterName: "Dana", voterEmail: "dana@example.com",
      votes: [{ optionId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", response: "yes" as const }],
    };
    const ok = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 201 }));
    vi.stubGlobal("fetch", ok);
    try {
      await httpApiClient().castBallot(POLL_ID, ballot);
      expect(ok).toHaveBeenCalledWith(`/v1/polls/${POLL_ID}/votes`, expect.objectContaining({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ballot),
      }));

      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "poll_closed" }), { status: 409 })));
      await expect(httpApiClient().castBallot(POLL_ID, ballot)).rejects.toBeInstanceOf(PollClosedError);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
