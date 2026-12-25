import { describe, it, expect, vi } from "vitest";
import { CalDavProvider, type DavClientLike } from "../src/caldav-provider.js";
import type { ProviderAccount } from "@cadence/shared";

const CALENDAR_URL = "https://caldav.example.com/calendars/host/work/";

const account: ProviderAccount = {
  hostId: "h1",
  externalId: CALENDAR_URL,
  accessToken: "unused-for-caldav",
};

/** A Response-like for the fake PUT/DELETE methods. */
function davResponse(init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 201,
  } as Response;
}

/** A CalDavProvider wired to an injected fake DAV client. */
function makeProvider(client: DavClientLike) {
  return new CalDavProvider({
    serverUrl: "https://caldav.example.com",
    username: "host@example.com",
    appPassword: "app-pw-secret",
    calendarUrl: CALENDAR_URL,
    davClient: client,
  });
}

describe("CalDavProvider.getFreeBusy", () => {
  it("queries the calendar over [start,end] and maps VEVENT DTSTART/DTEND to BusyInterval[]", async () => {
    const fetchCalendarObjects = vi.fn(async (params: { timeRange?: { start: string; end: string } }) => {
      expect(params.timeRange).toEqual({
        start: "2026-06-01T00:00:00.000Z",
        end: "2026-06-02T00:00:00.000Z",
      });
      return [
        {
          url: `${CALENDAR_URL}a.ics`,
          data: [
            "BEGIN:VCALENDAR",
            "BEGIN:VEVENT",
            "UID:a",
            "DTSTART:20260601T130000Z",
            "DTEND:20260601T140000Z",
            "END:VEVENT",
            "END:VCALENDAR",
          ].join("\r\n"),
        },
        {
          url: `${CALENDAR_URL}b.ics`,
          data: [
            "BEGIN:VCALENDAR",
            "BEGIN:VEVENT",
            "UID:b",
            "DTSTART:20260601T153000Z",
            "DTEND:20260601T160000Z",
            "END:VEVENT",
            "END:VCALENDAR",
          ].join("\r\n"),
        },
      ];
    });
    const provider = makeProvider({
      fetchCalendarObjects,
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);

    const out = await provider.getFreeBusy({
      account,
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-02T00:00:00.000Z",
    });
    expect(out).toEqual([
      { start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T14:00:00.000Z" },
      { start: "2026-06-01T15:30:00.000Z", end: "2026-06-01T16:00:00.000Z" },
    ]);
    expect(fetchCalendarObjects).toHaveBeenCalledOnce();
  });

  it("maps VFREEBUSY periods to BusyInterval[]", async () => {
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(async () => [
        {
          url: `${CALENDAR_URL}fb.ics`,
          data: [
            "BEGIN:VCALENDAR",
            "BEGIN:VFREEBUSY",
            "FREEBUSY;FBTYPE=BUSY:20260601T130000Z/20260601T140000Z,20260601T150000Z/20260601T153000Z",
            "END:VFREEBUSY",
            "END:VCALENDAR",
          ].join("\r\n"),
        },
      ]),
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);

    const out = await provider.getFreeBusy({
      account,
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-02T00:00:00.000Z",
    });
    expect(out).toEqual([
      { start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T14:00:00.000Z" },
      { start: "2026-06-01T15:00:00.000Z", end: "2026-06-01T15:30:00.000Z" },
    ]);
  });

  it("skips FREEBUSY periods marked FBTYPE=FREE (available, not busy)", async () => {
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(async () => [
        {
          url: `${CALENDAR_URL}fb.ics`,
          data: [
            "BEGIN:VCALENDAR",
            "BEGIN:VFREEBUSY",
            "FREEBUSY;FBTYPE=FREE:20260601T090000Z/20260601T120000Z",
            "FREEBUSY;FBTYPE=BUSY:20260601T130000Z/20260601T140000Z",
            "END:VFREEBUSY",
            "END:VCALENDAR",
          ].join("\r\n"),
        },
      ]),
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);

    const out = await provider.getFreeBusy({
      account,
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-02T00:00:00.000Z",
    });
    // Only the BUSY period is reported; the FREE one is dropped.
    expect(out).toEqual([{ start: "2026-06-01T13:00:00.000Z", end: "2026-06-01T14:00:00.000Z" }]);
  });

  it("returns [] when the calendar has no objects", async () => {
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(async () => []),
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);
    const out = await provider.getFreeBusy({
      account,
      start: "2026-06-01T00:00:00.000Z",
      end: "2026-06-02T00:00:00.000Z",
    });
    expect(out).toEqual([]);
  });
});

describe("CalDavProvider.createEvent", () => {
  it("PUTs a well-formed VEVENT with the invitee + additional attendees and returns an ExternalRef", async () => {
    let putArgs: { calendar: { url: string }; iCalString: string; filename: string } | undefined;
    const createCalendarObject = vi.fn(async (params: typeof putArgs) => {
      putArgs = params;
      return davResponse({ ok: true, status: 201 });
    });
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(),
      createCalendarObject,
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);

    const ref = await provider.createEvent({
      account,
      subject: "Intro call",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "guest@example.com",
      attendeeName: "Guest",
      additionalAttendees: [{ name: "Ann", email: "ann@example.com" }],
      body: "Looking forward",
    });

    expect(createCalendarObject).toHaveBeenCalledOnce();
    const ical = putArgs!.iCalString;
    expect(ical).toContain("BEGIN:VEVENT");
    expect(ical).toContain("SUMMARY:Intro call");
    expect(ical).toContain("DTSTART:20260601T130000Z");
    expect(ical).toContain("DTEND:20260601T133000Z");
    expect(ical).toContain("DESCRIPTION:Looking forward");
    expect(ical).toContain("ATTENDEE;ROLE=REQ-PARTICIPANT;CN=Guest:mailto:guest@example.com");
    expect(ical).toContain("ATTENDEE;ROLE=REQ-PARTICIPANT;CN=Ann:mailto:ann@example.com");
    // The PUT targets the calendar collection with a `<uid>.ics` filename.
    expect(putArgs!.calendar.url).toBe(CALENDAR_URL);
    expect(putArgs!.filename.endsWith(".ics")).toBe(true);

    expect(ref).toMatchObject({
      hostId: "h1",
      externalId: CALENDAR_URL,
      provider: "caldav",
    });
    expect(typeof ref.eventId).toBe("string");
    expect(ref.eventId.length).toBeGreaterThan(0);
  });

  it("ignores onlineMeeting — no conferencing, no joinUrl", async () => {
    let putArgs: { iCalString: string } | undefined;
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(),
      createCalendarObject: vi.fn(async (params: typeof putArgs) => {
        putArgs = params;
        return davResponse({ ok: true, status: 201 });
      }),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);

    const ref = await provider.createEvent({
      account,
      subject: "Intro",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "g@x.com",
      attendeeName: "G",
      onlineMeeting: true,
    });

    expect(ref.joinUrl).toBeUndefined();
    // No conferencing artifacts leak into the VEVENT.
    expect(putArgs!.iCalString).not.toMatch(/CONFERENCE|X-GOOGLE|TEAMS|MEET/i);
  });

  it("does not leak the app password into the PUT payload", async () => {
    let putArgs: { iCalString: string; filename: string } | undefined;
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(),
      createCalendarObject: vi.fn(async (params: typeof putArgs) => {
        putArgs = params;
        return davResponse({ ok: true, status: 201 });
      }),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);

    await provider.createEvent({
      account,
      subject: "Intro",
      start: "2026-06-01T13:00:00.000Z",
      end: "2026-06-01T13:30:00.000Z",
      attendeeEmail: "g@x.com",
      attendeeName: "G",
    });
    expect(JSON.stringify(putArgs)).not.toContain("app-pw-secret");
  });

  it("throws when the PUT is rejected", async () => {
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(),
      createCalendarObject: vi.fn(async () => davResponse({ ok: false, status: 500 })),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);
    await expect(
      provider.createEvent({
        account,
        subject: "Intro",
        start: "2026-06-01T13:00:00.000Z",
        end: "2026-06-01T13:30:00.000Z",
        attendeeEmail: "g@x.com",
        attendeeName: "G",
      }),
    ).rejects.toThrow("createEvent failed: 500");
  });
});

describe("CalDavProvider.deleteEvent", () => {
  it("DELETEs the object url addressed by the event id", async () => {
    let delArgs: { calendarObject: { url: string } } | undefined;
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(),
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(async (params: typeof delArgs) => {
        delArgs = params;
        return davResponse({ ok: true, status: 204 });
      }),
    } as unknown as DavClientLike);

    await provider.deleteEvent({
      hostId: "h1",
      externalId: CALENDAR_URL,
      provider: "caldav",
      eventId: "evt-123",
    });
    expect(delArgs!.calendarObject.url).toBe(`${CALENDAR_URL}evt-123.ics`);
  });

  it("tolerates a 404 as already-deleted", async () => {
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(),
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(async () => davResponse({ ok: false, status: 404 })),
    } as unknown as DavClientLike);
    await expect(
      provider.deleteEvent({
        hostId: "h1",
        externalId: CALENDAR_URL,
        provider: "caldav",
        eventId: "evt-gone",
      }),
    ).resolves.toBeUndefined();
  });

  it("throws on other non-OK delete statuses", async () => {
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(),
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(),
      deleteCalendarObject: vi.fn(async () => davResponse({ ok: false, status: 500 })),
    } as unknown as DavClientLike);
    await expect(
      provider.deleteEvent({
        hostId: "h1",
        externalId: CALENDAR_URL,
        provider: "caldav",
        eventId: "evt-boom",
      }),
    ).rejects.toThrow("deleteEvent failed: 500");
  });
});

describe("CalDavProvider.updateEvent", () => {
  it("re-PUTs the object with the patched fields", async () => {
    const existingIcal = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:evt-123",
      "DTSTAMP:20260601T120000Z",
      "DTSTART:20260601T130000Z",
      "DTEND:20260601T133000Z",
      "SUMMARY:Old title",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    let updateArgs: { calendarObject: { url: string; data: string } } | undefined;
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(async () => [{ url: `${CALENDAR_URL}evt-123.ics`, data: existingIcal }]),
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(async (params: typeof updateArgs) => {
        updateArgs = params;
        return davResponse({ ok: true, status: 204 });
      }),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);

    await provider.updateEvent(
      { hostId: "h1", externalId: CALENDAR_URL, provider: "caldav", eventId: "evt-123" },
      { subject: "New title", start: "2026-06-01T15:00:00.000Z" },
    );

    expect(updateArgs!.calendarObject.url).toBe(`${CALENDAR_URL}evt-123.ics`);
    const ical = updateArgs!.calendarObject.data;
    expect(ical).toContain("SUMMARY:New title");
    expect(ical).toContain("DTSTART:20260601T150000Z");
    // Untouched field is preserved.
    expect(ical).toContain("DTEND:20260601T133000Z");
    expect(ical).not.toContain("Old title");
  });

  it("throws when the re-PUT is rejected", async () => {
    const provider = makeProvider({
      fetchCalendarObjects: vi.fn(async () => []),
      createCalendarObject: vi.fn(),
      updateCalendarObject: vi.fn(async () => davResponse({ ok: false, status: 500 })),
      deleteCalendarObject: vi.fn(),
    } as unknown as DavClientLike);
    await expect(
      provider.updateEvent(
        { hostId: "h1", externalId: CALENDAR_URL, provider: "caldav", eventId: "evt-x" },
        { subject: "x" },
      ),
    ).rejects.toThrow("updateEvent failed: 500");
  });
});
