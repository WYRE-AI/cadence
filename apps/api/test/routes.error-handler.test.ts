import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { AppDeps } from "../src/app.js";

/** App with stub deps whose getAvailability throws an internal error — the shape of
 *  failure the unauthenticated availability route must never serialize to callers. */
function appWithFailingDeps() {
  const deps: AppDeps = {
    getAvailability: async () => { throw new Error("no calendar account for host 4dfe0b1c-0000-0000-0000-000000000000"); },
    createBooking: async () => { throw new Error("unused"); },
    rescheduleBooking: async () => { throw new Error("unused"); },
    cancelBooking: async () => { throw new Error("unused"); },
    getBookingByToken: async () => null,
    getPublicEventType: async () => null,
    getPublicEventTypeBySlug: async () => null,
    recordPageView: async () => false,
    getPublicPoll: async () => null,
    castBallot: async () => { throw new Error("unused"); },
    getPublicRoutingForm: async () => null,
    evaluateRoutingForm: async () => null,
  };
  return buildApp({ config: loadConfig({}), deps });
}

const availabilityUrl =
  "/v1/availability?eventTypeId=4dfe0b1c-0000-4000-8000-000000000000" +
  "&rangeStart=2026-06-01T00:00:00.000Z&rangeEnd=2026-06-02T00:00:00.000Z";

describe("global error handler", () => {
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it("returns a generic internal_error 500 without leaking the internal message", async () => {
    const app = await appWithFailingDeps();
    const res = await app.inject({ method: "GET", url: availabilityUrl });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal_error" });
    expect(res.body).not.toContain("no calendar account");
    expect(console.error).toHaveBeenCalledOnce();
    await app.close();
  });

  it("preserves intentional client-error responses (zod 400 on a bad query)", async () => {
    const app = await appWithFailingDeps();
    const res = await app.inject({ method: "GET", url: "/v1/availability?eventTypeId=not-a-uuid" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBeTruthy();
    await app.close();
  });
});
