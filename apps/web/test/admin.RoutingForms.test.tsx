import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RoutingFormsPage } from "../src/pages/admin/RoutingFormsPage.js";
import { RoutingFormEditor } from "../src/pages/admin/RoutingFormEditor.js";
import type { AdminApiClient, RoutingForm } from "../src/api/admin.js";

const forms: RoutingForm[] = [
  { id: "f1", slug: "intake", title: "Sales intake", questions: [], rules: [], fallback: null },
  { id: "f2", slug: "support", title: "Support triage", questions: [], rules: [], fallback: { message: "Not a fit" } },
];

function api(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return {
    me: vi.fn(),
    listEventTypes: vi.fn(async () => [
      { id: "et1", slug: "intro", title: "Intro Call", policy: "ONE_ON_ONE" as const, durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30, maxPerDay: null, redirectUrl: null, capacity: null, location: { type: "phone" }, questions: [], workflows: [] },
    ]),
    listUsers: vi.fn(), createEventType: vi.fn(), updateEventType: vi.fn(), getAvailability: vi.fn(), saveAvailability: vi.fn(),
    listPolls: vi.fn(), getPoll: vi.fn(), createPoll: vi.fn(), finalizePoll: vi.fn(), cancelPoll: vi.fn(),
    listRoutingForms: vi.fn(async () => forms),
    getRoutingForm: vi.fn(),
    createRoutingForm: vi.fn(async (i) => ({ id: "f-new", ...i })),
    updateRoutingForm: vi.fn(async (id, i) => ({ id, ...i })),
    listCalendars: vi.fn(), disconnectCalendar: vi.fn(), setPrimaryCalendar: vi.fn(), connectCaldav: vi.fn(), googleConnectUrl: vi.fn(() => ""), getBranding: vi.fn(async () => ({ brandName: "Cadence", tagline: "", logoUrl: "", websiteUrl: "", supportEmail: "cadence@example.com", primaryColor: "#EDE947", accentColor: "#00C9DB", footerText: "", hasOverrides: false })), saveBranding: vi.fn(), resetBranding: vi.fn(),
    getAnalytics: vi.fn(), listPastBookings: vi.fn(),
    ...over,
  };
}

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("RoutingFormsPage", () => {
  it("lists routing forms with slug, question and rule counts", async () => {
    wrap(<RoutingFormsPage api={api()} onNew={vi.fn()} onOpen={vi.fn()} />);
    expect(await screen.findByText("Sales intake")).toBeInTheDocument();
    expect(screen.getByText("Support triage")).toBeInTheDocument();
    expect(screen.getByText("/intake")).toBeInTheDocument();
    expect(screen.getAllByText("0 questions").length).toBeGreaterThan(0);
    expect(screen.getAllByText("0 rules").length).toBeGreaterThan(0);
  });

  it("navigates to a form on row click and to the editor via New form", async () => {
    const onNew = vi.fn(); const onOpen = vi.fn();
    wrap(<RoutingFormsPage api={api()} onNew={onNew} onOpen={onOpen} />);
    await userEvent.click(await screen.findByText("Sales intake"));
    expect(onOpen).toHaveBeenCalledWith("f1");
    await userEvent.click(screen.getByRole("button", { name: /new form/i }));
    expect(onNew).toHaveBeenCalled();
  });

  it("shows an empty state when there are no forms", async () => {
    wrap(<RoutingFormsPage api={api({ listRoutingForms: vi.fn(async () => []) })} onNew={vi.fn()} onOpen={vi.fn()} />);
    expect(await screen.findByText(/no routing forms yet/i)).toBeInTheDocument();
  });
});

describe("RoutingFormEditor", () => {
  function rnd(a = api(), onSaved = vi.fn(), existing: RoutingForm | null = null) {
    wrap(<RoutingFormEditor api={a} existing={existing} onSaved={onSaved} />);
    return onSaved;
  }

  it("requires a title", async () => {
    const a = api();
    rnd(a);
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(screen.getByText(/title is required/i)).toBeInTheDocument();
    expect(a.createRoutingForm).not.toHaveBeenCalled();
  });

  it("builds a question, a rule (condition + event-type destination) and a message fallback, then submits the right payload", async () => {
    const a = api();
    const onSaved = rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Sales intake");
    await userEvent.type(screen.getByLabelText(/^slug/i), "intake");

    // Question: a dropdown with two options.
    await userEvent.click(screen.getByRole("button", { name: /add question/i }));
    await userEvent.type(screen.getByLabelText("Question 1"), "Budget?");
    await userEvent.selectOptions(screen.getByLabelText("Question 1 type"), "select");
    await userEvent.type(screen.getByLabelText("Question 1 options"), "High,Low");

    // Rule: one condition keyed off the select question + an event-type destination.
    await userEvent.click(screen.getByRole("button", { name: /add rule/i }));
    await userEvent.click(screen.getByRole("button", { name: /add condition/i }));
    // The condition's question select lists the form's questions by label.
    await userEvent.selectOptions(screen.getByLabelText("Rule 1 condition 1 question"), screen.getByRole("option", { name: "Budget?" }) as HTMLOptionElement);
    // Because the question is a select, the equals control is a dropdown of its options.
    await userEvent.selectOptions(screen.getByLabelText("Rule 1 condition 1 equals"), "High");
    // Destination defaults to event-type; pick the owner's event type.
    await userEvent.selectOptions(await screen.findByLabelText("Rule 1 destination event type"), "et1");

    // Fallback message.
    await userEvent.type(screen.getByLabelText("Fallback message"), "Sorry, not a fit");

    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() => expect(a.createRoutingForm).toHaveBeenCalled());
    const payload = (a.createRoutingForm as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(payload).toMatchObject({
      slug: "intake",
      title: "Sales intake",
      questions: [{ label: "Budget?", type: "select", required: false, options: ["High", "Low"] }],
      fallback: { message: "Sorry, not a fit" },
    });
    expect(payload.rules).toHaveLength(1);
    expect(payload.rules[0].conditions).toEqual([{ questionId: expect.any(String), equals: "High" }]);
    expect(payload.rules[0].destination).toEqual({ eventTypeId: "et1" });
    expect(payload.rules[0].conditions[0].questionId).toBe(payload.questions[0].id);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "f-new" })));
  });

  it("supports an external https url destination and a url fallback", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Routing");
    await userEvent.type(screen.getByLabelText(/^slug/i), "routing");
    await userEvent.click(screen.getByRole("button", { name: /add rule/i }));
    await userEvent.selectOptions(screen.getByLabelText("Rule 1 destination type"), "url");
    await userEvent.type(screen.getByLabelText("Rule 1 destination url"), "https://example.com/apply");
    await userEvent.selectOptions(screen.getByLabelText(/when nothing matches/i), "url");
    await userEvent.type(screen.getByLabelText("Fallback URL"), "https://example.com/bye");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(a.createRoutingForm).toHaveBeenCalled());
    const payload = (a.createRoutingForm as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(payload.rules[0].destination).toEqual({ url: "https://example.com/apply" });
    expect(payload.fallback).toEqual({ url: "https://example.com/bye" });
  });

  it("blocks submit when the fallback URL is not https", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Routing");
    await userEvent.type(screen.getByLabelText(/^slug/i), "routing");
    await userEvent.selectOptions(screen.getByLabelText(/when nothing matches/i), "url");
    await userEvent.type(screen.getByLabelText("Fallback URL"), "http://insecure.example");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(screen.getByText(/fallback url must be https/i)).toBeInTheDocument();
    expect(a.createRoutingForm).not.toHaveBeenCalled();
  });

  it("surfaces a slug conflict from the server", async () => {
    const a = api({ createRoutingForm: vi.fn(async () => { throw new Error("request failed: 409"); }) });
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Routing");
    await userEvent.type(screen.getByLabelText(/^slug/i), "intake");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(await screen.findByText(/slug is already in use/i)).toBeInTheDocument();
  });

  it("pre-populates fields, questions, rules and fallback when editing", () => {
    const existing: RoutingForm = {
      id: "f1", slug: "intake", title: "Sales intake",
      questions: [{ id: "q1", label: "Budget?", type: "select", required: true, options: ["High", "Low"] }],
      rules: [{ id: "r1", conditions: [{ questionId: "q1", equals: "High" }], destination: { eventTypeId: "et1" } }],
      fallback: { message: "Not a fit" },
    };
    rnd(api(), vi.fn(), existing);
    expect(screen.getByLabelText(/title/i)).toHaveValue("Sales intake");
    expect(screen.getByLabelText(/^slug/i)).toHaveValue("intake");
    expect(screen.getByLabelText("Question 1")).toHaveValue("Budget?");
    expect(screen.getByLabelText("Question 1 type")).toHaveValue("select");
    expect(screen.getByLabelText("Question 1 options")).toHaveValue("High,Low");
    expect(screen.getByLabelText("Rule 1 condition 1 question")).toHaveValue("q1");
    expect(screen.getByLabelText("Rule 1 condition 1 equals")).toHaveValue("High");
    expect(screen.getByLabelText("Rule 1 destination type")).toHaveValue("event-type");
    expect(screen.getByLabelText("Fallback message")).toHaveValue("Not a fit");
  });
});
