import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthGate } from "../src/components/AuthGate.js";
import type { AdminApiClient } from "../src/api/admin.js";

function fakeApi(over: Partial<AdminApiClient> = {}): AdminApiClient {
  return {
    me: vi.fn(async () => ({ id: "u1", email: "h@example.com", name: "H", slug: "h" })),
    listEventTypes: vi.fn(), listUsers: vi.fn(), createEventType: vi.fn(), updateEventType: vi.fn(),
    getAvailability: vi.fn(), saveAvailability: vi.fn(),
    listPolls: vi.fn(), getPoll: vi.fn(), createPoll: vi.fn(), finalizePoll: vi.fn(), cancelPoll: vi.fn(),
    listRoutingForms: vi.fn(), getRoutingForm: vi.fn(), createRoutingForm: vi.fn(), updateRoutingForm: vi.fn(), listCalendars: vi.fn(), disconnectCalendar: vi.fn(), setPrimaryCalendar: vi.fn(), connectCaldav: vi.fn(), googleConnectUrl: vi.fn(() => ""), getBranding: vi.fn(async () => ({ brandName: "Cadence", tagline: "", logoUrl: "", websiteUrl: "", supportEmail: "cadence@example.com", primaryColor: "#EDE947", accentColor: "#00C9DB", footerText: "", hasOverrides: false })), saveBranding: vi.fn(), resetBranding: vi.fn(), getAnalytics: vi.fn(), listPastBookings: vi.fn(), ...over,
  };
}
function renderGate(api: AdminApiClient, onUnauth = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AuthGate api={api} onUnauthenticated={onUnauth}><div>secret admin</div></AuthGate>
    </QueryClientProvider>,
  );
}

describe("AuthGate", () => {
  it("renders children when authenticated", async () => {
    renderGate(fakeApi());
    await waitFor(() => expect(screen.getByText("secret admin")).toBeInTheDocument());
  });
  it("calls onUnauthenticated when /me 401s", async () => {
    const { UnauthorizedError } = await import("../src/api/admin.js");
    const onUnauth = vi.fn();
    renderGate(fakeApi({ me: vi.fn(async () => { throw new UnauthorizedError(); }) }), onUnauth);
    await waitFor(() => expect(onUnauth).toHaveBeenCalled());
    expect(screen.queryByText("secret admin")).not.toBeInTheDocument();
  });
});
