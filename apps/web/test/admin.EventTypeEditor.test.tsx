import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EventTypeEditor } from "../src/pages/admin/EventTypeEditor.js";
import type { AdminApiClient, EventType } from "../src/api/admin.js";

function api(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return { me: vi.fn(async () => ({ id: "u1", email: "alice@example.com", name: "Alice", slug: "alice" })), listEventTypes: vi.fn(), listUsers: vi.fn(async () => []), createEventType: vi.fn(async (i) => ({ id: "new", ...i })), updateEventType: vi.fn(), getAvailability: vi.fn(), saveAvailability: vi.fn(), listPolls: vi.fn(), getPoll: vi.fn(), createPoll: vi.fn(), finalizePoll: vi.fn(), cancelPoll: vi.fn(), listRoutingForms: vi.fn(), getRoutingForm: vi.fn(), createRoutingForm: vi.fn(), updateRoutingForm: vi.fn(), listCalendars: vi.fn(async () => ({ calendars: [], googleConfigured: false, zoomConfigured: true })), disconnectCalendar: vi.fn(), setPrimaryCalendar: vi.fn(), connectCaldav: vi.fn(), googleConnectUrl: vi.fn(() => ""), getBranding: vi.fn(async () => ({ brandName: "Cadence", tagline: "", logoUrl: "", websiteUrl: "", supportEmail: "cadence@example.com", primaryColor: "#EDE947", accentColor: "#00C9DB", footerText: "", hasOverrides: false })), saveBranding: vi.fn(), resetBranding: vi.fn(), getAnalytics: vi.fn(), listPastBookings: vi.fn(), ...over };
}
function rnd(a: AdminApiClient, onSaved = vi.fn(), existing: EventType | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><EventTypeEditor api={a} existing={existing} onSaved={onSaved} /></QueryClientProvider>);
}

describe("EventTypeEditor", () => {
  it("creates a new event type, auto-filling the slug from the title", async () => {
    const a = api(); const onSaved = vi.fn();
    rnd(a, onSaved);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.clear(screen.getByLabelText(/duration/i));
    await userEvent.type(screen.getByLabelText(/duration/i), "30");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({ title: "Intro Call", slug: "intro-call", durationMinutes: 30, policy: "ONE_ON_ONE" }));
  });

  it("auto-fills the slug as the title is typed, slugifying punctuation and spaces", async () => {
    rnd(api());
    await userEvent.type(screen.getByLabelText(/title/i), "Quarterly Review!");
    expect(screen.getByLabelText(/slug/i)).toHaveValue("quarterly-review");
  });

  it("stops syncing the slug from the title once the slug is manually edited", async () => {
    rnd(api());
    await userEvent.type(screen.getByLabelText(/title/i), "Intro");
    expect(screen.getByLabelText(/slug/i)).toHaveValue("intro");
    await userEvent.clear(screen.getByLabelText(/slug/i));
    await userEvent.type(screen.getByLabelText(/slug/i), "custom-link");
    await userEvent.type(screen.getByLabelText(/title/i), " Call"); // must NOT clobber the custom slug
    expect(screen.getByLabelText(/slug/i)).toHaveValue("custom-link");
    expect(screen.getByLabelText(/title/i)).toHaveValue("Intro Call");
  });

  it("never auto-changes an existing event type's slug when its title is edited", async () => {
    const existing: EventType = {
      id: "et1", slug: "intro", title: "Intro Call", policy: "ONE_ON_ONE", durationMinutes: 30,
      bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30, maxPerDay: null, redirectUrl: null,
      capacity: null, location: { type: "phone" }, questions: [], workflows: [],
    };
    rnd(api(), vi.fn(), existing);
    await userEvent.type(screen.getByLabelText(/title/i), " Updated");
    expect(screen.getByLabelText(/title/i)).toHaveValue("Intro Call Updated");
    expect(screen.getByLabelText(/slug/i)).toHaveValue("intro"); // public URL stays put
  });

  it("shows a validation error for an empty title", async () => {
    rnd(api());
    await userEvent.type(screen.getByLabelText(/slug/i), "intro");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(screen.getByText(/title is required/i)).toBeInTheDocument();
  });

  it("adds an intake question and includes it in the payload", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/slug/i), "intro");
    await userEvent.click(screen.getByRole("button", { name: /add question/i }));
    await userEvent.type(screen.getByLabelText("Question 1"), "Company?");
    await userEvent.click(screen.getByLabelText("Question 1 required"));
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({
      questions: [{ id: expect.any(String), label: "Company?", type: "text", required: true }],
    }));
  });

  it("pre-populates questions when editing an existing event type", () => {
    const existing: EventType = {
      id: "et1", slug: "intro", title: "Intro Call", policy: "ONE_ON_ONE", durationMinutes: 30,
      bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30, maxPerDay: null, redirectUrl: null,
      capacity: null, location: { type: "phone" },
      questions: [{ id: "q1", label: "Company?", type: "select", required: true, options: ["Acme", "Globex"] }],
      workflows: [],
    };
    rnd(api(), vi.fn(), existing);
    expect(screen.getByLabelText("Question 1")).toHaveValue("Company?");
    expect(screen.getByLabelText("Question 1 type")).toHaveValue("select");
    expect(screen.getByLabelText("Question 1 options")).toHaveValue("Acme,Globex");
    expect(screen.getByLabelText("Question 1 required")).toBeChecked();
  });

  it("removes a question row", async () => {
    rnd(api());
    await userEvent.click(screen.getByRole("button", { name: /add question/i }));
    expect(screen.getByLabelText("Question 1")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /remove/i }));
    expect(screen.queryByLabelText("Question 1")).not.toBeInTheDocument();
  });

  it("shows the options input for select questions and parses comma-separated values", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/slug/i), "intro");
    await userEvent.click(screen.getByRole("button", { name: /add question/i }));
    await userEvent.type(screen.getByLabelText("Question 1"), "Color?");
    expect(screen.queryByLabelText("Question 1 options")).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Question 1 type"), "select");
    await userEvent.type(screen.getByLabelText("Question 1 options"), "Red, Blue , ,Green");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({
      questions: [{ id: expect.any(String), label: "Color?", type: "select", required: false, options: ["Red", "Blue", "Green"] }],
    }));
  });

  it("drops blank-label questions and select questions without options from the payload", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/slug/i), "intro");
    await userEvent.click(screen.getByRole("button", { name: /add question/i }));
    await userEvent.click(screen.getByRole("button", { name: /add question/i }));
    await userEvent.type(screen.getByLabelText("Question 2"), "Pick one");
    await userEvent.selectOptions(screen.getByLabelText("Question 2 type"), "select");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({ questions: [] }));
  });

  it("propagates scheduling limit and redirect values into the payload", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/^slug/i), "intro");
    await userEvent.clear(screen.getByLabelText("Buffer before (min)"));
    await userEvent.type(screen.getByLabelText("Buffer before (min)"), "10");
    await userEvent.clear(screen.getByLabelText("Buffer after (min)"));
    await userEvent.type(screen.getByLabelText("Buffer after (min)"), "15");
    await userEvent.clear(screen.getByLabelText("Minimum notice (min)"));
    await userEvent.type(screen.getByLabelText("Minimum notice (min)"), "120");
    await userEvent.clear(screen.getByLabelText("Slot increment (min)"));
    await userEvent.type(screen.getByLabelText("Slot increment (min)"), "15");
    await userEvent.type(screen.getByLabelText("Max bookings per day"), "4");
    await userEvent.type(screen.getByLabelText("Redirect after booking (URL)"), "https://example.com/thanks");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({
      bufferBefore: 10, bufferAfter: 15, minNotice: 120, granularity: 15,
      maxPerDay: 4, redirectUrl: "https://example.com/thanks",
    }));
  });

  it("sends null maxPerDay and redirectUrl when those fields are blank", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/^slug/i), "intro");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({
      bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30,
      maxPerDay: null, redirectUrl: null,
    }));
  });

  it("pre-populates scheduling limit and redirect fields from an existing event type", () => {
    const existing: EventType = {
      id: "et1", slug: "intro", title: "Intro Call", policy: "ONE_ON_ONE", durationMinutes: 30,
      bufferBefore: 5, bufferAfter: 10, minNotice: 60, granularity: 15, maxPerDay: 3,
      redirectUrl: "https://example.com/thanks", capacity: null, location: { type: "phone" }, questions: [], workflows: [],
    };
    rnd(api(), vi.fn(), existing);
    expect(screen.getByLabelText("Buffer before (min)")).toHaveValue(5);
    expect(screen.getByLabelText("Buffer after (min)")).toHaveValue(10);
    expect(screen.getByLabelText("Minimum notice (min)")).toHaveValue(60);
    expect(screen.getByLabelText("Slot increment (min)")).toHaveValue(15);
    expect(screen.getByLabelText("Max bookings per day")).toHaveValue(3);
    expect(screen.getByLabelText("Redirect after booking (URL)")).toHaveValue("https://example.com/thanks");
  });

  it("blocks submit with an error when the redirect URL is not https", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/^slug/i), "intro");
    await userEvent.type(screen.getByLabelText("Redirect after booking (URL)"), "http://example.com/thanks");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(screen.getByText(/redirect url must be https/i)).toBeInTheDocument();
    expect(a.createEventType).not.toHaveBeenCalled();
  });

  it("adds a workflow email and submits it with a positive offset for hours after start", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/^slug/i), "intro");
    await userEvent.click(screen.getByRole("button", { name: /add workflow email/i }));
    await userEvent.clear(screen.getByLabelText("Workflow 1 amount"));
    await userEvent.type(screen.getByLabelText("Workflow 1 amount"), "2");
    await userEvent.selectOptions(screen.getByLabelText("Workflow 1 unit"), "hours");
    await userEvent.selectOptions(screen.getByLabelText("Workflow 1 timing"), "after");
    await userEvent.selectOptions(screen.getByLabelText("Workflow 1 recipient"), "host");
    await userEvent.type(screen.getByLabelText("Workflow 1 subject"), "How did it go?");
    await userEvent.type(screen.getByLabelText("Workflow 1 body"), "Thanks for meeting!");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({
      workflows: [{ id: expect.any(String), offsetMin: 120, recipient: "host", subject: "How did it go?", body: "Thanks for meeting!" }],
    }));
  });

  it("converts days before start into a negative minute offset", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/^slug/i), "intro");
    await userEvent.click(screen.getByRole("button", { name: /add workflow email/i }));
    await userEvent.clear(screen.getByLabelText("Workflow 1 amount"));
    await userEvent.type(screen.getByLabelText("Workflow 1 amount"), "1");
    await userEvent.selectOptions(screen.getByLabelText("Workflow 1 unit"), "days");
    await userEvent.selectOptions(screen.getByLabelText("Workflow 1 timing"), "before");
    await userEvent.type(screen.getByLabelText("Workflow 1 subject"), "See you tomorrow");
    await userEvent.type(screen.getByLabelText("Workflow 1 body"), "Reminder for your meeting");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({
      workflows: [{ id: expect.any(String), offsetMin: -1440, recipient: "invitee", subject: "See you tomorrow", body: "Reminder for your meeting" }],
    }));
  });

  it("pre-populates an existing workflow step decomposed into the largest clean unit", () => {
    const existing: EventType = {
      id: "et1", slug: "intro", title: "Intro Call", policy: "ONE_ON_ONE", durationMinutes: 30,
      bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30, maxPerDay: null, redirectUrl: null,
      capacity: null, location: { type: "phone" }, questions: [],
      workflows: [{ id: "w1", offsetMin: -1440, recipient: "invitee", subject: "See you soon", body: "Hi {{inviteeName}}" }],
    };
    rnd(api(), vi.fn(), existing);
    expect(screen.getByLabelText("Workflow 1 amount")).toHaveValue(1);
    expect(screen.getByLabelText("Workflow 1 unit")).toHaveValue("days");
    expect(screen.getByLabelText("Workflow 1 timing")).toHaveValue("before");
    expect(screen.getByLabelText("Workflow 1 recipient")).toHaveValue("invitee");
    expect(screen.getByLabelText("Workflow 1 subject")).toHaveValue("See you soon");
    expect(screen.getByLabelText("Workflow 1 body")).toHaveValue("Hi {{inviteeName}}");
  });

  it("removes a workflow step row", async () => {
    rnd(api());
    await userEvent.click(screen.getByRole("button", { name: /add workflow email/i }));
    expect(screen.getByLabelText("Workflow 1 subject")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /remove/i }));
    expect(screen.queryByLabelText("Workflow 1 subject")).not.toBeInTheDocument();
  });

  it("filters workflow steps with a blank subject from the payload", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.type(screen.getByLabelText(/^slug/i), "intro");
    await userEvent.click(screen.getByRole("button", { name: /add workflow email/i }));
    await userEvent.type(screen.getByLabelText("Workflow 1 body"), "Body without subject");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({ workflows: [] }));
  });

  it("saves a Google Meet location", async () => {
    const a = api();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Meet Call");
    await userEvent.selectOptions(screen.getByLabelText(/location/i), "google_meet");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({ location: { type: "google_meet" } }));
  });

  it("shows a plain Zoom option (no hint) when zoom is configured server-side", async () => {
    rnd(api());
    await userEvent.selectOptions(screen.getByLabelText(/location/i), "zoom");
    expect(await screen.findByRole("option", { name: "Zoom" })).toBeInTheDocument();
    expect(screen.queryByText(/not configured/i)).not.toBeInTheDocument();
  });

  it("marks the Zoom option and explains when zoom is NOT configured server-side", async () => {
    const a = api({ listCalendars: vi.fn(async () => ({ calendars: [], googleConfigured: false, zoomConfigured: false })) });
    rnd(a);
    expect(await screen.findByRole("option", { name: /zoom \(not configured\)/i })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText(/location/i), "zoom");
    expect(screen.getByText(/bookings will confirm without a meeting link/i)).toBeInTheDocument();
  });
});

describe("EventTypeEditor hosts", () => {
  /** An api whose staff list has the owner (Alice) plus Bob. */
  function staffApi(over: Partial<AdminApiClient> = {}) {
    return api({
      me: vi.fn(async () => ({ id: "u1", email: "alice@example.com", name: "Alice", slug: "alice" })),
      listUsers: vi.fn(async () => [
        { id: "u1", slug: "alice", displayName: "Alice" },
        { id: "u2", slug: "bob", displayName: "Bob" },
      ]),
      ...over,
    });
  }
  const rrExisting: EventType = {
    id: "et1", slug: "demo", title: "Request a demo", policy: "ROUND_ROBIN", durationMinutes: 30,
    bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30, maxPerDay: null, redirectUrl: null,
    capacity: null, location: { type: "teams" }, questions: [], workflows: [], hostSlugs: ["alice", "bob"],
  };

  it("shows the Hosts section only for ROUND_ROBIN/COLLECTIVE, with the owner locked on", async () => {
    rnd(staffApi());
    expect(screen.queryByRole("heading", { name: /hosts/i })).not.toBeInTheDocument(); // ONE_ON_ONE
    await userEvent.selectOptions(screen.getByLabelText(/type/i), "ROUND_ROBIN");
    expect(screen.getByRole("heading", { name: /hosts/i })).toBeInTheDocument();
    expect(await screen.findByLabelText("Host Alice")).toBeChecked();
    expect(screen.getByLabelText("Host Alice")).toBeDisabled();
    expect(screen.getByLabelText("Host Bob")).not.toBeChecked();
  });

  it("includes checked hosts in the payload, excluding the owner", async () => {
    const a = staffApi();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Request a demo");
    await userEvent.selectOptions(screen.getByLabelText(/type/i), "ROUND_ROBIN");
    await userEvent.click(await screen.findByLabelText("Host Bob"));
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({
      policy: "ROUND_ROBIN", hostSlugs: ["bob"],
    }));
  });

  it("pre-populates hosts from an existing event type", async () => {
    rnd(staffApi(), vi.fn(), rrExisting);
    expect(await screen.findByLabelText("Host Bob")).toBeChecked();
    expect(screen.getByLabelText("Host Alice")).toBeChecked();
  });

  it("unchecking a host drops it from the payload", async () => {
    const a = staffApi({ updateEventType: vi.fn(async () => rrExisting) });
    rnd(a, vi.fn(), rrExisting);
    await userEvent.click(await screen.findByLabelText("Host Bob"));
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.updateEventType).toHaveBeenCalledWith("et1", expect.objectContaining({ hostSlugs: [] }));
  });

  it("sends empty hostSlugs for a ONE_ON_ONE event", async () => {
    const a = staffApi();
    rnd(a);
    await userEvent.type(screen.getByLabelText(/title/i), "Intro Call");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));
    expect(a.createEventType).toHaveBeenCalledWith(expect.objectContaining({ hostSlugs: [] }));
  });
});
