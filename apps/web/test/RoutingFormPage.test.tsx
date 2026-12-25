import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RoutingFormPage, redirectToHttps } from "../src/pages/RoutingFormPage.js";
import { httpApiClient } from "../src/api/client.js";
import type { ApiClient } from "../src/api/client.js";
import type { PublicRoutingForm, RoutingResult } from "../src/api/types.js";

const form: PublicRoutingForm = {
  id: "f1",
  slug: "intake",
  title: "Tell us about you",
  questions: [
    { id: "q1", label: "Company size", type: "select", required: true, options: ["SMB", "Enterprise"] },
    { id: "q2", label: "Notes", type: "text", required: false },
  ],
};

function fakeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    getAvailability: vi.fn(),
    getEventType: vi.fn(),
    getEventTypeBySlug: vi.fn(),
    getBooking: vi.fn(),
    createBooking: vi.fn(),
    reschedule: vi.fn(),
    cancel: vi.fn(),
    getPoll: vi.fn(),
    castBallot: vi.fn(),
    getRoutingForm: vi.fn(async () => form),
    evaluateRoutingForm: vi.fn(),
    recordView: vi.fn(async () => {}),
    ...overrides,
  };
}

function renderPage(api: ApiClient, props: { onNavigate?: (path: string) => void; onRedirect?: (url: string) => void } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <RoutingFormPage api={api} userSlug="dana" formSlug="intake" {...props} />
    </QueryClientProvider>,
  );
}

describe("RoutingFormPage", () => {
  it("renders the form's questions", async () => {
    renderPage(fakeApi());
    await screen.findByText("Tell us about you");
    expect(screen.getByLabelText("Company size *")).toBeInTheDocument();
    expect(screen.getByLabelText("Notes")).toBeInTheDocument();
  });

  it("submits the answers to evaluate", async () => {
    const evaluateRoutingForm = vi.fn<ApiClient["evaluateRoutingForm"]>(
      async () => ({ kind: "message", text: "Thanks!" }),
    );
    const api = fakeApi({ evaluateRoutingForm });
    renderPage(api);

    await userEvent.selectOptions(await screen.findByLabelText("Company size *"), "Enterprise");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(evaluateRoutingForm).toHaveBeenCalledWith("dana", "intake", [
      { questionId: "q1", answer: "Enterprise" },
    ]));
  });

  it("navigates to the booking page on an event-type result", async () => {
    const result: RoutingResult = { kind: "event-type", eventTypeId: "et1", slug: "intro" };
    const onNavigate = vi.fn();
    const api = fakeApi({ evaluateRoutingForm: vi.fn(async () => result) });
    renderPage(api, { onNavigate });

    await userEvent.selectOptions(await screen.findByLabelText("Company size *"), "Enterprise");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("/dana/intro"));
  });

  it("calls the redirect seam on a url result", async () => {
    const result: RoutingResult = { kind: "url", url: "https://example.com/elsewhere" };
    const onRedirect = vi.fn();
    const api = fakeApi({ evaluateRoutingForm: vi.fn(async () => result) });
    renderPage(api, { onRedirect });

    await userEvent.selectOptions(await screen.findByLabelText("Company size *"), "Enterprise");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(onRedirect).toHaveBeenCalledWith("https://example.com/elsewhere"));
  });

  describe("redirectToHttps (default redirect guard)", () => {
    it("assigns https URLs and refuses non-https schemes", () => {
      const assign = vi.fn();
      redirectToHttps("https://example.com/ok", assign);
      expect(assign).toHaveBeenCalledWith("https://example.com/ok");
      assign.mockClear();
      // eslint-disable-next-line no-script-url
      redirectToHttps("javascript:alert(1)", assign);
      redirectToHttps("http://insecure.example", assign);
      redirectToHttps("not a url", assign);
      expect(assign).not.toHaveBeenCalled();
    });
  });

  it("renders the message text on a message result", async () => {
    const result: RoutingResult = { kind: "message", text: "Sorry, we aren't a fit." };
    const api = fakeApi({ evaluateRoutingForm: vi.fn(async () => result) });
    renderPage(api);

    await userEvent.selectOptions(await screen.findByLabelText("Company size *"), "Enterprise");
    await userEvent.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(screen.getByText("Sorry, we aren't a fit.")).toBeInTheDocument());
  });

  it("blocks submission until required questions are answered", async () => {
    const evaluateRoutingForm = vi.fn();
    const api = fakeApi({ evaluateRoutingForm });
    renderPage(api);

    await userEvent.click(await screen.findByRole("button", { name: /continue/i }));

    await waitFor(() => expect(screen.getByText(/please answer: company size/i)).toBeInTheDocument());
    expect(evaluateRoutingForm).not.toHaveBeenCalled();
  });

  it("shows a not-found message when the form is unknown (404)", async () => {
    const api = fakeApi({ getRoutingForm: vi.fn(async () => { throw new Error("request failed: 404"); }) });
    renderPage(api);
    await waitFor(() => expect(screen.getByText(/form not found/i)).toBeInTheDocument());
  });
});

describe("httpApiClient routing forms", () => {
  it("getRoutingForm fetches /v1/routing-forms/by-slug/:userSlug/:formSlug", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(form), {
      status: 200, headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await httpApiClient().getRoutingForm("dana", "intake");
      expect(fetchMock).toHaveBeenCalledWith("/v1/routing-forms/by-slug/dana/intake");
      expect(result.id).toBe("f1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("evaluateRoutingForm posts answers to /…/evaluate", async () => {
    const result: RoutingResult = { kind: "url", url: "https://example.com/x" };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(result), {
      status: 200, headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const answers = [{ questionId: "q1", answer: "Enterprise" }];
      const got = await httpApiClient().evaluateRoutingForm("dana", "intake", answers);
      expect(fetchMock).toHaveBeenCalledWith("/v1/routing-forms/by-slug/dana/intake/evaluate", expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ answers }),
      }));
      expect(got).toEqual(result);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
