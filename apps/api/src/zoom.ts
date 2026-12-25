import type { MeetingLinkProvider } from "@cadence/shared";

const TOKEN_URL = "https://zoom.us/oauth/token";
const API_BASE = "https://api.zoom.us/v2";

/** Treat the cached token as expired ~60s early to avoid edge races (mirrors providers.ts). */
const SKEW_MS = 60_000;
/** Bound both Zoom calls — a hung Zoom API must degrade the booking, not stall it. */
const TIMEOUT_MS = 8_000;

export interface ZoomOptions {
  /** Zoom account id from the Server-to-Server OAuth app */
  accountId: string;
  clientId: string;
  clientSecret: string;
  /** injectable fetch for tests; defaults to the global fetch */
  fetchImpl?: typeof fetch;
}

/** The token-endpoint response fields we consume. */
interface ZoomTokenResponse {
  access_token: string;
  expires_in: number;
}

/** The create-meeting response fields we consume. */
interface ZoomMeetingResponse {
  id: number;
  join_url: string;
}

/**
 * Zoom meeting-link provider using Server-to-Server OAuth (account-level; no
 * per-user consent). Talks to the two REST endpoints we need (`POST /oauth/token`
 * with `grant_type=account_credentials` and `POST /v2/users/{email}/meetings`)
 * via raw `fetch` — no Zoom SDK. The account-level access token is cached
 * in-memory and reused until ~60s before its expiry.
 */
export class ZoomMeetingLinkProvider implements MeetingLinkProvider {
  private readonly doFetch: typeof fetch;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly opts: ZoomOptions) {
    this.doFetch = opts.fetchImpl ?? fetch;
  }

  /** A valid account access token — from cache, or freshly minted when missing/near expiry. */
  private async getToken(): Promise<string> {
    if (this.token && this.token.expiresAt - SKEW_MS > Date.now()) return this.token.value;
    const url = new URL(TOKEN_URL);
    url.searchParams.set("grant_type", "account_credentials");
    url.searchParams.set("account_id", this.opts.accountId);
    const basic = Buffer.from(`${this.opts.clientId}:${this.opts.clientSecret}`).toString("base64");
    const res = await this.doFetch(url.toString(), {
      method: "POST",
      headers: { authorization: `Basic ${basic}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`zoom token failed: ${res.status}`);
    const json = (await res.json()) as ZoomTokenResponse;
    this.token = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
    return this.token.value;
  }

  async createMeeting(input: {
    hostEmail: string;
    subject: string;
    startIso: string;
    durationMinutes: number;
  }): Promise<{ joinUrl: string; externalId: string }> {
    const token = await this.getToken();
    const res = await this.doFetch(`${API_BASE}/users/${encodeURIComponent(input.hostEmail)}/meetings`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        type: 2, // scheduled meeting
        topic: input.subject,
        // Zoom wants "yyyy-MM-ddTHH:mm:ssZ" — strip the milliseconds ISO carries.
        start_time: new Date(input.startIso).toISOString().replace(/\.\d{3}Z$/, "Z"),
        duration: input.durationMinutes,
        settings: { join_before_host: true, waiting_room: false },
      }),
    });
    if (!res.ok) throw new Error(`zoom createMeeting failed: ${res.status}`);
    const json = (await res.json()) as ZoomMeetingResponse;
    return { joinUrl: json.join_url, externalId: String(json.id) };
  }
}
