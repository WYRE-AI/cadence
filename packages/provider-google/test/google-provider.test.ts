import { describe, it, expect, vi } from "vitest";
import { GoogleProvider } from "../src/google-provider.js";
import type { ProviderAccount } from "@cadence/shared";

const account: ProviderAccount = {
  hostId: "h1",
  externalId: "host@example.com",
  accessToken: "tok",
};

/** Build a Response-like object for a fake fetch to return. */
function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as Response;
}

/** A GoogleProvider wired to a fake fetch + a canned access token. */
function makeProvider(fetchImpl: typeof fetch) {
  return new GoogleProvider({ fetchImpl, getAccessToken: async () => "google-access-token" });
}

describe("GoogleProvider.getFreeBusy", () => {
  it("POSTs the freeBusy query and maps calendars[id].busy[] to BusyInterval[]", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://www.googleapis.com/calendar/v3/freeBusy");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe("Bearer google-access-token");
      expect(JSON.parse(init!.body as string)).toEqual({
        timeMin: "2026-06-01T00:00:00.000Z",
        timeMax: "2026-06-02T00:00:00.000Z",
        items: [{ id: "host@example.com" }],
      });
      return jsonResponse({
        calendars: {
          "host@example.com": {
            busy: [
              { start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T14:00:00.000Z" },
              { start: "2026-06-01T15:30:00.000Z", end: "2026-06-01T16:00:00.000Z" },
            ],
          },
        },
      });
    });
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    const out = await provider.getFreeBusy({
      account,
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-02T00:00:00.000Z",
    });
    expect(out).toEqual([
      { start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T14:00:00.000Z" },
      { start: "2026-06-01T15:30:00.000Z", end: "2026-06-01T16:00:00.000Z" },
    ]);
  });

  it("returns [] when the calendar has no busy blocks", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ calendars: { "host@example.com": { busy: [] } } }),
    );
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    const out = await provider.getFreeBusy({
      account,
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-02T00:00:00.000Z",
    });
    expect(out).toEqual([]);
  });
});

describe("GoogleProvider.createEvent", () => {
  it("POSTs an event to the calendar and returns an ExternalRef with the new id", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe(
        "https://www.googleapis.com/calendar/v3/calendars/host%40example.com/events",
      );
      expect(init?.method).toBe("POST");
      const body = JSON.parse(init!.body as string);
      expect(body).toMatchObject({
        summary: "Intro call",
        start: { dateTime: "2026-06-01T13:00:00.000Z", timeZone: "UTC" },
        end: { dateTime: "2026-06-01T13:30:00.000Z", timeZone: "UTC" },
        description: "Looking forward",
        attendees: [{ email: "guest@example.com", displayName: "Guest" }],
      });
      expect(body.conferenceData).toBeUndefined();
      return jsonResponse({ id: "evt-123" });
    });
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    const ref = await provider.createEvent({
      account,
      subject: "Intro call",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "guest@example.com",
      attendeeName: "Guest",
      body: "Looking forward",
    });
    expect(ref).toEqual({
      hostId: "h1",
      externalId: "host@example.com",
      provider: "google",
      eventId: "evt-123",
    });
  });

  it("appends additionalAttendees after the primary attendee", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(init!.body as string);
      expect(body.attendees).toEqual([
        { email: "guest@example.com", displayName: "Guest" },
        { email: "ann@example.com", displayName: "Ann" },
        { email: "bob@example.com", displayName: "Bob" },
      ]);
      return jsonResponse({ id: "evt-200" });
    });
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    await provider.createEvent({
      account,
      subject: "Poll meeting",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "guest@example.com",
      attendeeName: "Guest",
      additionalAttendees: [
        { name: "Ann", email: "ann@example.com" },
        { name: "Bob", email: "bob@example.com" },
      ],
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("requests a Meet conference and captures joinUrl when onlineMeeting is set", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      // conferenceDataVersion=1 must be set on the request.
      expect(String(url)).toBe(
        "https://www.googleapis.com/calendar/v3/calendars/host%40example.com/events?conferenceDataVersion=1",
      );
      const body = JSON.parse(init!.body as string);
      expect(body.conferenceData.createRequest.conferenceSolutionKey).toEqual({
        type: "hangoutsMeet",
      });
      expect(typeof body.conferenceData.createRequest.requestId).toBe("string");
      expect(body.conferenceData.createRequest.requestId.length).toBeGreaterThan(0);
      return jsonResponse({
        id: "evt-1",
        hangoutLink: "https://meet.google.com/abc-defg-hij",
      });
    });
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    const ref = await provider.createEvent({
      account,
      subject: "Intro",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "g@x.com",
      attendeeName: "G",
      onlineMeeting: true,
    });
    expect(ref.joinUrl).toBe("https://meet.google.com/abc-defg-hij");
  });

  it("reads joinUrl from conferenceData.entryPoints when hangoutLink is absent", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        id: "evt-2",
        conferenceData: {
          entryPoints: [
            { entryPointType: "more", uri: "https://meet.google.com/more" },
            { entryPointType: "video", uri: "https://meet.google.com/xyz-1234-abc" },
          ],
        },
      }),
    );
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    const ref = await provider.createEvent({
      account,
      subject: "Intro",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "g@x.com",
      attendeeName: "G",
      onlineMeeting: true,
    });
    expect(ref.joinUrl).toBe("https://meet.google.com/xyz-1234-abc");
  });

  it("omits conferenceData and has no joinUrl when onlineMeeting is not set", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      // No conferenceDataVersion query param.
      expect(String(url)).toBe(
        "https://www.googleapis.com/calendar/v3/calendars/host%40example.com/events",
      );
      const body = JSON.parse(init!.body as string);
      expect(body.conferenceData).toBeUndefined();
      return jsonResponse({ id: "evt-3" });
    });
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    const ref = await provider.createEvent({
      account,
      subject: "Intro",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "g@x.com",
      attendeeName: "G",
    });
    expect(ref.joinUrl).toBeUndefined();
  });
});

describe("GoogleProvider.deleteEvent", () => {
  it("issues a DELETE addressed by the calendar + event id", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe(
        "https://www.googleapis.com/calendar/v3/calendars/host%40example.com/events/evt-123",
      );
      expect(init?.method).toBe("DELETE");
      return jsonResponse(null, { ok: true, status: 204 });
    });
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    await provider.deleteEvent({
      hostId: "h1",
      externalId: "host@example.com",
      provider: "google",
      eventId: "evt-123",
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("tolerates a 410 Gone as already-deleted", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(null, { ok: false, status: 410 }));
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    await expect(
      provider.deleteEvent({
        hostId: "h1",
        externalId: "host@example.com",
        provider: "google",
        eventId: "evt-gone",
      }),
    ).resolves.toBeUndefined();
  });

  it("tolerates a 404 Not Found as already-deleted", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(null, { ok: false, status: 404 }));
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    await expect(
      provider.deleteEvent({
        hostId: "h1",
        externalId: "host@example.com",
        provider: "google",
        eventId: "evt-missing",
      }),
    ).resolves.toBeUndefined();
  });

  it("throws on other non-OK delete statuses", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(null, { ok: false, status: 500 }));
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    await expect(
      provider.deleteEvent({
        hostId: "h1",
        externalId: "host@example.com",
        provider: "google",
        eventId: "evt-boom",
      }),
    ).rejects.toThrow("deleteEvent failed: 500");
  });
});

describe("GoogleProvider.updateEvent", () => {
  it("PATCHes only the provided fields, mapping subject -> summary", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe(
        "https://www.googleapis.com/calendar/v3/calendars/host%40example.com/events/evt-123",
      );
      expect(init?.method).toBe("PATCH");
      expect(JSON.parse(init!.body as string)).toEqual({
        start: { dateTime: "2026-06-01T15:00:00.000Z", timeZone: "UTC" },
      });
      return jsonResponse(null, { ok: true, status: 200 });
    });
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    await provider.updateEvent(
      { hostId: "h1", externalId: "host@example.com", provider: "google", eventId: "evt-123" },
      { start: "2026-06-01T15:00:00.000Z" },
    );
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("maps a subject patch to the Google summary field", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(init!.body as string)).toEqual({ summary: "Renamed" });
      return jsonResponse(null, { ok: true, status: 200 });
    });
    const provider = makeProvider(fetchImpl as unknown as typeof fetch);
    await provider.updateEvent(
      { hostId: "h1", externalId: "host@example.com", provider: "google", eventId: "evt-123" },
      { subject: "Renamed" },
    );
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
