import { describe, it, expect, vi } from "vitest";
import { GraphProvider } from "../src/graph-provider.js";
import type { ProviderAccount } from "@cadence/shared";

const account: ProviderAccount = {
  hostId: "h1",
  externalId: "user@example.com",
  accessToken: "tok",
};

/** Minimal fake of the Graph fluent Client: client.api(path).post(body) / .get(). */
function fakeClient(handlers: {
  post?: (path: string, body: unknown) => unknown;
  get?: (path: string) => unknown;
}) {
  return {
    api(path: string) {
      return {
        post: async (body: unknown) => handlers.post?.(path, body),
        get: async () => handlers.get?.(path),
        delete: async () => handlers.post?.(path, { __delete: true }),
        patch: async (body: unknown) => handlers.post?.(path, { __patch: body }),
      };
    },
  };
}

describe("GraphProvider.getFreeBusy", () => {
  it("maps Graph getSchedule scheduleItems to BusyInterval[] in UTC", async () => {
    const post = vi.fn((path: string, _body: unknown) => {
      expect(path).toContain("/calendar/getSchedule");
      return {
        value: [
          {
            scheduleId: "user@example.com",
            scheduleItems: [
              {
                status: "busy",
                start: { dateTime: "2026-06-01T13:00:00.0000000", timeZone: "UTC" },
                end: { dateTime: "2026-06-01T14:00:00.0000000", timeZone: "UTC" },
              },
            ],
          },
        ],
      };
    });
    const provider = new GraphProvider(fakeClient({ post }) as never);
    const out = await provider.getFreeBusy({
      account,
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-02T00:00:00.000Z",
    });
    expect(out).toEqual([
      { start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T14:00:00.000Z" },
    ]);
  });

  it("returns [] when there are no busy items", async () => {
    const provider = new GraphProvider(
      fakeClient({ post: () => ({ value: [{ scheduleItems: [] }] }) }) as never,
    );
    const out = await provider.getFreeBusy({ account, start: "2026-06-01T00:00:00.000Z", end: "2026-06-02T00:00:00.000Z" });
    expect(out).toEqual([]);
  });
});

describe("GraphProvider.createEvent", () => {
  it("posts an event and returns an ExternalRef with the new id", async () => {
    const post = vi.fn((path: string, body: unknown) => {
      expect(path).toBe("/users/user@example.com/events");
      expect(body).toMatchObject({
        subject: "Intro call",
        start: { dateTime: "2026-06-01T13:00:00.000Z", timeZone: "UTC" },
        end: { dateTime: "2026-06-01T13:30:00.000Z", timeZone: "UTC" },
        attendees: [
          { emailAddress: { address: "guest@example.com", name: "Guest" }, type: "required" },
        ],
      });
      return { id: "evt-123" };
    });
    const provider = new GraphProvider(fakeClient({ post }) as never);
    const ref = await provider.createEvent({
      account,
      subject: "Intro call",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "guest@example.com",
      attendeeName: "Guest",
    });
    expect(ref).toEqual({ hostId: "h1", externalId: "user@example.com", provider: "m365", eventId: "evt-123" });
  });

  it("appends additionalAttendees after the primary attendee", async () => {
    const post = vi.fn((_path: string, body: any) => {
      expect(body.attendees).toEqual([
        { emailAddress: { address: "guest@example.com", name: "Guest" }, type: "required" },
        { emailAddress: { address: "ann@example.com", name: "Ann" }, type: "required" },
        { emailAddress: { address: "bob@example.com", name: "Bob" }, type: "required" },
      ]);
      return { id: "evt-200" };
    });
    const provider = new GraphProvider(fakeClient({ post }) as never);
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
    expect(post).toHaveBeenCalledOnce();
  });

  it("posts exactly the one primary attendee when additionalAttendees is omitted", async () => {
    const post = vi.fn((_path: string, body: any) => {
      expect(body.attendees).toEqual([
        { emailAddress: { address: "guest@example.com", name: "Guest" }, type: "required" },
      ]);
      return { id: "evt-201" };
    });
    const provider = new GraphProvider(fakeClient({ post }) as never);
    await provider.createEvent({
      account,
      subject: "Intro call",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "guest@example.com",
      attendeeName: "Guest",
    });
    expect(post).toHaveBeenCalledOnce();
  });
});

describe("GraphProvider.createEvent online meeting", () => {
  it("requests a Teams meeting and returns the joinUrl when onlineMeeting is set", async () => {
    const post = vi.fn((path: string, body: any) => {
      expect(path).toBe("/users/user@example.com/events");
      expect(body.isOnlineMeeting).toBe(true);
      expect(body.onlineMeetingProvider).toBe("teamsForBusiness");
      return { id: "evt-1", onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/xyz" } };
    });
    const provider = new GraphProvider(fakeClient({ post }) as never);
    const ref = await provider.createEvent({
      account, subject: "Intro", start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "g@x.com", attendeeName: "G", onlineMeeting: true,
    });
    expect(ref.joinUrl).toBe("https://teams.microsoft.com/l/meetup-join/xyz");
  });

  it("does not request a meeting and has no joinUrl when onlineMeeting is omitted", async () => {
    const post = vi.fn((_path: string, body: any) => {
      expect(body.isOnlineMeeting).toBeUndefined();
      return { id: "evt-2" };
    });
    const provider = new GraphProvider(fakeClient({ post }) as never);
    const ref = await provider.createEvent({
      account, subject: "Intro", start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "g@x.com", attendeeName: "G",
    });
    expect(ref.joinUrl).toBeUndefined();
  });
});

describe("GraphProvider.deleteEvent", () => {
  it("calls delete on the event path addressed by the mailbox externalId", async () => {
    const post = vi.fn((path: string, body: unknown) => {
      expect(path).toBe("/users/user@example.com/events/evt-123");
      expect(body).toEqual({ __delete: true });
      return undefined;
    });
    const provider = new GraphProvider(fakeClient({ post }) as never);
    await provider.deleteEvent({ hostId: "h1", externalId: "user@example.com", provider: "m365", eventId: "evt-123" });
    expect(post).toHaveBeenCalledOnce();
  });
});

describe("GraphProvider.updateEvent", () => {
  it("patches the event addressed by the mailbox externalId", async () => {
    const post = vi.fn((path: string, body: unknown) => {
      expect(path).toBe("/users/user@example.com/events/evt-123");
      expect(body).toEqual({ __patch: { start: { dateTime: "2026-06-01T15:00:00.000Z", timeZone: "UTC" } } });
      return undefined;
    });
    const provider = new GraphProvider(fakeClient({ post }) as never);
    await provider.updateEvent(
      { hostId: "h1", externalId: "user@example.com", provider: "m365", eventId: "evt-123" },
      { start: "2026-06-01T15:00:00.000Z" },
    );
    expect(post).toHaveBeenCalledOnce();
  });
});
