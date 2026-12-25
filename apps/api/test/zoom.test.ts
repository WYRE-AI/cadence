import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ZoomMeetingLinkProvider } from "../src/zoom.js";

/** A fetch stub that answers the token endpoint and the create-meeting endpoint,
 *  recording every request it sees. */
function makeFetch(opts: { expiresIn?: number; tokenStatus?: number; meetingStatus?: number } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  let tokenCount = 0;
  const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    calls.push({ url: u, init: init ?? {} });
    if (u.startsWith("https://zoom.us/oauth/token")) {
      tokenCount += 1;
      if (opts.tokenStatus) return new Response("nope", { status: opts.tokenStatus });
      return Response.json({ access_token: `tok-${tokenCount}`, token_type: "bearer", expires_in: opts.expiresIn ?? 3600 });
    }
    if (opts.meetingStatus) return new Response("nope", { status: opts.meetingStatus });
    return Response.json({ id: 987654321, join_url: "https://zoom.example.com/j/987654321" });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls, tokenCalls: () => calls.filter((c) => c.url.startsWith("https://zoom.us/oauth/token")) };
}

function makeProvider(f: ReturnType<typeof makeFetch>) {
  return new ZoomMeetingLinkProvider({ accountId: "acc-1", clientId: "cid", clientSecret: "sec", fetchImpl: f.fetchImpl });
}

const input = {
  hostEmail: "alice@example.com",
  subject: "Request a demo",
  startIso: "2026-08-03T15:00:00.000Z",
  durationMinutes: 30,
};

describe("ZoomMeetingLinkProvider", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-08-01T00:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });

  it("mints an S2S token and creates a scheduled meeting for the host", async () => {
    const f = makeFetch();
    const res = await makeProvider(f).createMeeting(input);
    expect(res).toEqual({ joinUrl: "https://zoom.example.com/j/987654321", externalId: "987654321" });

    const [tokenReq, meetingReq] = f.calls;
    const tokenUrl = new URL(tokenReq!.url);
    expect(tokenUrl.origin + tokenUrl.pathname).toBe("https://zoom.us/oauth/token");
    expect(tokenUrl.searchParams.get("grant_type")).toBe("account_credentials");
    expect(tokenUrl.searchParams.get("account_id")).toBe("acc-1");
    expect((tokenReq!.init.headers as Record<string, string>).authorization)
      .toBe(`Basic ${Buffer.from("cid:sec").toString("base64")}`);

    expect(meetingReq!.url).toBe("https://api.zoom.us/v2/users/alice%40example.com/meetings");
    expect((meetingReq!.init.headers as Record<string, string>).authorization).toBe("Bearer tok-1");
    const body = JSON.parse(meetingReq!.init.body as string) as Record<string, unknown>;
    expect(body).toEqual({
      type: 2,
      topic: "Request a demo",
      start_time: "2026-08-03T15:00:00Z", // milliseconds stripped
      duration: 30,
      settings: { join_before_host: true, waiting_room: false },
    });
  });

  it("caches the token across meetings until near expiry", async () => {
    const f = makeFetch({ expiresIn: 3600 });
    const provider = makeProvider(f);
    await provider.createMeeting(input);
    await provider.createMeeting(input);
    expect(f.tokenCalls()).toHaveLength(1);

    // Two minutes before expiry it's still inside the 60s-skew window → reused.
    vi.advanceTimersByTime(58 * 60 * 1000);
    await provider.createMeeting(input);
    expect(f.tokenCalls()).toHaveLength(1);

    // Inside the last 60s → treated as expired, a fresh token is minted.
    vi.advanceTimersByTime(90 * 1000);
    await provider.createMeeting(input);
    expect(f.tokenCalls()).toHaveLength(2);
    const last = f.calls.at(-1)!;
    expect((last.init.headers as Record<string, string>).authorization).toBe("Bearer tok-2");
  });

  it("throws on a token-endpoint failure", async () => {
    const f = makeFetch({ tokenStatus: 401 });
    await expect(makeProvider(f).createMeeting(input)).rejects.toThrow(/zoom token failed: 401/);
  });

  it("throws on a create-meeting failure (and does not cache-poison the token)", async () => {
    const f = makeFetch({ meetingStatus: 404 });
    const provider = makeProvider(f);
    await expect(provider.createMeeting(input)).rejects.toThrow(/zoom createMeeting failed: 404/);
    // Token stays cached — the failure was the meeting call, not auth.
    await expect(provider.createMeeting(input)).rejects.toThrow(/404/);
    expect(f.tokenCalls()).toHaveLength(1);
  });
});
