/**
 * Google OAuth helpers for the *connected calendar* flow. Login stays Microsoft
 * Entra (see auth/entra.ts) — these helpers attach a Google calendar to a host
 * via a separate, authenticated connect flow. Mirrors auth/entra.ts: raw fetch
 * to Google's token endpoint with an injectable `fetchImpl` so the path is
 * fully contract-testable with zero live Google access.
 */

export interface GoogleAuthorizeUrlOptions {
  clientId: string;
  redirectUri: string;
  state: string;
}

/**
 * Scopes for the connect flow: calendar.events + calendar.readonly cover the
 * free/busy reads and event writes the GoogleProvider needs; openid + email
 * identify the connecting account on the consent screen.
 */
const SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
  "openid",
  "email",
];

export function buildGoogleAuthorizeUrl(o: GoogleAuthorizeUrlOptions): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", o.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", o.redirectUri);
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("state", o.state);
  // offline_access + a forced consent prompt are required to receive a
  // refresh_token (Google only returns one on the first consent unless
  // prompt=consent is set explicitly).
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

export interface GoogleTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
}

/** Port: exchange an auth code for tokens. Real impl calls Google; tests pass a fake. */
export type GoogleTokenExchanger = (code: string) => Promise<GoogleTokenSet>;

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

export interface GoogleExchangerOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** injectable fetch for tests */
  fetchImpl?: typeof fetch;
}

export function makeGoogleTokenExchanger(o: GoogleExchangerOptions): GoogleTokenExchanger {
  const doFetch = o.fetchImpl ?? fetch;
  return async (code: string): Promise<GoogleTokenSet> => {
    const body = new URLSearchParams({
      client_id: o.clientId,
      client_secret: o.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: o.redirectUri,
    });
    const res = await doFetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
    const json = (await res.json()) as GoogleTokenResponse;
    return { accessToken: json.access_token, refreshToken: json.refresh_token, expiresIn: json.expires_in };
  };
}

export interface GoogleRefresherOptions {
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}

/** Exchange a refresh_token for a fresh Google access token. */
export function makeGoogleRefresher(o: GoogleRefresherOptions): (refreshToken: string) => Promise<GoogleTokenSet> {
  const doFetch = o.fetchImpl ?? fetch;
  return async (refreshToken: string): Promise<GoogleTokenSet> => {
    const body = new URLSearchParams({
      client_id: o.clientId,
      client_secret: o.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    const res = await doFetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw new Error(`token refresh failed: ${res.status}`);
    const json = (await res.json()) as GoogleTokenResponse;
    // Google omits refresh_token on refresh grants — keep the one we already have.
    return { accessToken: json.access_token, refreshToken: json.refresh_token ?? refreshToken, expiresIn: json.expires_in };
  };
}
